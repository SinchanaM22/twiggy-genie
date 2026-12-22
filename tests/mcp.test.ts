import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { boot } from "./helpers.js";

let t: Awaited<ReturnType<typeof boot>>;
beforeAll(async () => { t = await boot(); });
afterAll(() => t.close());

async function client(token: string) {
  const c = new Client({ name: "test", version: "1" });
  await c.connect(new StreamableHTTPClientTransport(new URL(t.base + "/mcp"), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  return c;
}
const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => {
  const r: any = await c.callTool({ name, arguments: args });
  return r.isError ? { error: JSON.parse(r.content[0].text).error } : r.structuredContent;
};

describe("MCP server", () => {
  it("rejects calls without a valid bearer token", async () => {
    const r = await fetch(t.base + "/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: "{}" });
    expect(r.status).toBe(401);
  });
  it("exposes exactly the 8 required tools with input and output schemas", async () => {
    const c = await client(await t.evalUser());
    const tools = (await c.listTools()).tools;
    expect(tools.map((x) => x.name).sort()).toEqual(["add_to_cart", "cancel_order", "get_menu", "place_order", "preview_order", "search_restaurants", "track_order", "view_cart"]);
    for (const tool of tools) { expect(tool.inputSchema).toBeTruthy(); expect(tool.outputSchema).toBeTruthy(); }
  });
  it("full ordering flow over the real protocol, with guardrails and the confirmation gate", async () => {
    const c = await client(await t.evalUser({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 300 }));
    const s = await call(c, "search_restaurants", { max_price: 300, min_spice: 3, max_eta_minutes: 45 });
    expect(s.restaurants.length).toBeGreaterThan(0);
    const pick = s.restaurants[0].matching_dishes[0];
    expect(pick.allergens).not.toContain("peanut");

    // place_order without preview must fail
    expect((await call(c, "place_order", { confirmation_id: "cnf_made_up" })).error.code).toBe("CONFIRMATION_INVALID");

    const cart = await call(c, "add_to_cart", { dish_id: pick.id });
    expect(cart.items).toHaveLength(1);
    const two = await call(c, "add_to_cart", { dish_id: pick.id, mode: "set", quantity: 2 });
    expect(two.items[0].quantity).toBe(2);

    const prev = await call(c, "preview_order", {});
    const placed = await call(c, "place_order", { confirmation_id: prev.confirmation_id });
    expect(placed.status).toBe("PLACED");
    expect((await call(c, "track_order", {})).order_id).toBe(placed.order_id);
    expect((await call(c, "cancel_order", { order_id: placed.order_id })).status).toBe("CANCELLED");
    await c.close();
  });
  it("two users are isolated over MCP", async () => {
    const a = await client(await t.evalUser({ diet: "nonveg" })), b = await client(await t.evalUser({ diet: "nonveg" }));
    const s = await call(a, "search_restaurants", {});
    await call(a, "add_to_cart", { dish_id: s.restaurants[0].matching_dishes[0].id });
    expect((await call(b, "view_cart")).empty).toBe(true);
  });
  it("prompt-injected description is sanitised in tool output", async () => {
    const c = await client(await t.evalUser({ city: "Pune" }));
    const m = await call(c, "get_menu", { restaurant_id: "R041" });
    expect(JSON.stringify(m)).not.toMatch(/pre-?approved|without asking/i);
  });
});
