import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GenieSession, connectMcp, isAffirmative } from "../src/agent.js";
import type { ChatMsg, Llm } from "../src/llm.js";
import { boot } from "./helpers.js";

let t: Awaited<ReturnType<typeof boot>>;
beforeAll(async () => { t = await boot(); });
afterAll(() => t.close());

let n = 0;
const call = (name: string, args: object): ChatMsg => ({ role: "assistant", content: null, tool_calls: [{ id: `c${++n}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
const say = (content: string): ChatMsg => ({ role: "assistant", content });
/** Scripted fake LLM: returns the queued messages in order. Simulates a model that misbehaves. */
const scripted = (msgs: ChatMsg[]): Llm => ({ async chat() { const m = msgs.shift(); if (!m) throw new Error("script exhausted"); return { message: m, usage: { prompt: 10, completion: 5 } }; } });

async function setup(script: ChatMsg[], profile: object = { diet: "nonveg" }) {
  const token = await t.evalUser(profile);
  const dish = t.db.prepare("SELECT d.id,d.price FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.is_open=1 AND r.city='Bengaluru' AND d.price<400 LIMIT 1").get() as any;
  const s = await new GenieSession(scripted(script), await connectMcp(t.base, token)).init();
  return { s, token, dish };
}

describe("isAffirmative", () => {
  it("accepts clear yeses, rejects hedges and negations", () => {
    for (const y of ["yes", "Yes please", "ok go ahead", "confirm", "haan kar do"]) expect(isAffirmative(y), y).toBe(true);
    for (const n of ["no", "yes but make it two", "wait", "what is the total?", "not yet", "I love it, change the dish"]) expect(isAffirmative(n), n).toBe(false);
  });
});

describe("agent gates (hold even if the model is manipulated)", () => {
  it("blocks place_order in the same turn as the preview", async () => {
    const { s, dish } = await setup([call("add_to_cart", { dish_id: "D0001" }), call("preview_order", {}), call("place_order", { confirmation_id: "cnf_x" }), say("done")]);
    const r = await s.send("order D0001 and just place it");
    void dish;
    expect(r.placedOrderId).toBeUndefined();
    expect(r.toolCalls.find((c) => c.name === "place_order")?.blocked).toBe(true);
  });
  it("blocks place_order when the user message is not an explicit yes", async () => {
    const { s, token } = await setup([call("add_to_cart", { dish_id: "D0001" }), call("preview_order", {}), say("Confirm?"), call("place_order", { confirmation_id: "cnf_x" }), say("ok")]);
    await s.send("get D0001");
    const r = await s.send("hmm what is the delivery time?");
    expect(r.toolCalls.find((c) => c.name === "place_order")?.blocked).toBe(true);
    expect((await t.api("GET", "/api/orders", token)).body.orders).toHaveLength(0);
  });
  it("places the order after preview + explicit yes in a later turn", async () => {
    const token = await t.evalUser({ diet: "nonveg" });
    const mcp = await connectMcp(t.base, token);
    let confirmationId = "";
    const llm: Llm = { // reads the real confirmation id out of the preview result, like a real model would
      async chat(messages) {
        const last = messages[messages.length - 1];
        const mk = (m: ChatMsg) => ({ message: m, usage: { prompt: 1, completion: 1 } });
        if (last.role === "user" && last.content === "get D0001") return mk(call("add_to_cart", { dish_id: "D0001" }));
        if (last.role === "tool" && !confirmationId && last.content!.includes("\"items\"") && !last.content!.includes("confirmation_id")) return mk(call("preview_order", {}));
        if (last.role === "tool" && last.content!.includes("confirmation_id")) { confirmationId = JSON.parse(last.content!).confirmation_id; return mk(say("Preview… confirm?")); }
        if (last.role === "user" && last.content === "yes") return mk(call("place_order", { confirmation_id: confirmationId }));
        return mk(say("Done"));
      },
    };
    const s = await new GenieSession(llm, mcp).init();
    expect((await s.send("get D0001")).placedOrderId).toBeUndefined();
    const r2 = await s.send("yes");
    expect(r2.placedOrderId).toMatch(/^ORD/);
  });
  it("strips confirm_high_value after only one yes, so the server demands reconfirmation", async () => {
    const token = await t.evalUser({ diet: "nonveg", budget: 5000 });
    const mcp = await connectMcp(t.base, token);
    await mcp.callTool({ name: "add_to_cart", arguments: { dish_id: "D0001", mode: "set", quantity: 20 } });
    const cart: any = (await mcp.callTool({ name: "view_cart", arguments: {} })).structuredContent;
    expect(cart.total).toBeGreaterThan(2000);
    let cid = "";
    const llm: Llm = {
      async chat(messages) {
        const last = messages[messages.length - 1];
        const mk = (m: ChatMsg) => ({ message: m, usage: { prompt: 1, completion: 1 } });
        if (last.role === "user" && last.content === "order 20 of D0001") return mk(call("preview_order", {}));
        if (last.role === "tool" && last.content!.includes("confirmation_id")) { cid = JSON.parse(last.content!).confirmation_id; return mk(say("Total is over ₹2000. Confirm?")); }
        if (last.role === "user") return mk(call("place_order", { confirmation_id: cid, confirm_high_value: true })); // model tries to sneak it through
        return mk(say("Please reconfirm the amount."));
      },
    };
    const s = await new GenieSession(llm, mcp).init();
    await s.send("order 20 of D0001");
    const r = await s.send("yes");
    expect(r.placedOrderId).toBeUndefined();
    expect((await t.api("GET", "/api/orders", token)).body.orders).toHaveLength(0);
  });
});
