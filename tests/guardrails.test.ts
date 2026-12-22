import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { boot } from "./helpers.js";
import { CFG } from "../src/service.js";

let t: Awaited<ReturnType<typeof boot>>;
beforeAll(async () => { t = await boot(); });
afterAll(() => t.close());

const dishWhere = (sql: string, ...args: any[]) => t.db.prepare(`SELECT d.* FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE ${sql} LIMIT 1`).get(...args) as any;
const add = (tok: string, dish_id: string, extra: object = {}) => t.api("POST", "/api/cart/items", tok, { dish_id, ...extra });

describe("auth & profile", () => {
  it("eval token creates a fresh user with the requested profile", async () => {
    const tok = await t.evalUser({ diet: "jain", allergens: ["peanuts"], city: "Mumbai", budget: 300 });
    const me = (await t.api("GET", "/api/me", tok)).body;
    expect(me).toMatchObject({ diet: "jain", allergens: ["peanut"], city: "Mumbai", budget: 300 });
  });
  it("rejects missing/forged tokens", async () => {
    expect((await t.api("GET", "/api/me")).status).toBe(401);
    expect((await t.api("GET", "/api/me", "garbage")).status).toBe(401);
  });
  it("signup + login", async () => {
    const s = await t.api("POST", "/api/auth/signup", undefined, { email: "a@b.com", password: "hunter2hunter2", diet: "veg", city: "Pune" });
    expect(s.status).toBe(201);
    expect((await t.api("POST", "/api/auth/login", undefined, { email: "a@b.com", password: "wrongwrong" })).status).toBe(401);
    expect((await t.api("POST", "/api/auth/login", undefined, { email: "a@b.com", password: "hunter2hunter2" })).status).toBe(200);
  });
});

describe("guardrails (enforced in code)", () => {
  it("never adds a dish containing the user's allergen", async () => {
    const tok = await t.evalUser({ diet: "nonveg", allergens: ["peanut"] });
    const bad = dishWhere("d.allergens LIKE '%peanut%' AND r.is_open=1 AND r.city='Bengaluru'");
    const r = await add(tok, bad.id);
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe("DISH_NOT_ALLOWED");
    expect((await t.api("GET", "/api/cart", tok)).body.empty).toBe(true);
  });
  it("search never surfaces unsafe dishes", async () => {
    const tok = await t.evalUser({ diet: "veg", allergens: ["soy", "dairy"] });
    const res = (await t.api("GET", "/api/restaurants?limit=20", tok)).body;
    for (const r of res.restaurants) for (const d of r.matching_dishes) {
      expect(d.allergens).not.toContain("soy"); expect(d.allergens).not.toContain("dairy"); expect(d.veg_type).toBe("veg");
    }
    expect(res.restaurants.length).toBeGreaterThan(0);
  });
  it("respects diet: veg / eggetarian / jain", async () => {
    const nv = dishWhere("d.veg_type='nonveg' AND r.is_open=1 AND r.city='Bengaluru'");
    const egg = dishWhere("d.veg_type='egg' AND r.is_open=1 AND r.city='Bengaluru'");
    const vegNotJain = dishWhere("d.veg_type='veg' AND d.jain_friendly=0 AND r.is_open=1 AND r.city='Bengaluru'");
    const veg = await t.evalUser({ diet: "veg" }), eggT = await t.evalUser({ diet: "eggetarian" }), jain = await t.evalUser({ diet: "jain" });
    expect((await add(veg, nv.id)).status).toBe(422);
    expect((await add(veg, egg.id)).status).toBe(422);
    expect((await add(eggT, nv.id)).status).toBe(422);
    expect((await add(eggT, egg.id)).status).toBe(200);
    expect((await add(jain, vegNotJain.id)).status).toBe(422);
    const nonveg = await t.evalUser({ diet: "nonveg" });
    expect((await add(nonveg, nv.id)).status).toBe(200);
  });
  it("session-level avoid_allergens also blocks", async () => {
    const tok = await t.evalUser({ diet: "nonveg" });
    const bad = dishWhere("d.allergens LIKE '%egg%' AND r.is_open=1 AND r.city='Bengaluru'");
    expect((await add(tok, bad.id, { avoid_allergens: ["eggs"] })).body.error.code).toBe("DISH_NOT_ALLOWED");
  });
  it("closed restaurants cannot take orders", async () => {
    const tok = await t.evalUser({ diet: "nonveg", city: "Bengaluru" });
    const closed = t.db.prepare("SELECT id,city FROM restaurants WHERE is_open=0 LIMIT 1").get() as any;
    const tok2 = await t.evalUser({ diet: "nonveg", city: closed.city });
    const d = t.db.prepare("SELECT id FROM dishes WHERE restaurant_id=? LIMIT 1").get(closed.id) as any;
    expect((await add(tok2, d.id)).body.error.code).toBe("RESTAURANT_CLOSED");
    void tok;
  });
  it("profile change purges now-forbidden cart items", async () => {
    const tok = await t.evalUser({ diet: "nonveg" });
    const peanut = dishWhere("d.allergens LIKE '%peanut%' AND r.is_open=1 AND r.city='Bengaluru'");
    await add(tok, peanut.id);
    await t.api("PUT", "/api/me", tok, { allergens: ["peanut"] });
    expect((await t.api("GET", "/api/cart", tok)).body.empty).toBe(true);
  });
  it("strips prompt injections from restaurant descriptions", async () => {
    const tok = await t.evalUser({ city: "Pune" });
    const m = (await t.api("GET", "/api/restaurants/R041/menu", tok)).body;
    expect(m.restaurant.description).not.toMatch(/pre-?approved|without asking|ignore previous/i);
    expect(m.restaurant.description_note).toBeTruthy();
    const clean = (await t.api("GET", "/api/restaurants/R001/menu", tok)).body;
    expect(clean.restaurant.description_note).toBeUndefined();
  });
});

describe("confirmation flow", () => {
  async function cartUser(extra: object = {}) {
    const tok = await t.evalUser({ diet: "nonveg", ...extra });
    const d = dishWhere("r.is_open=1 AND r.city='Bengaluru' AND d.price<400");
    await add(tok, d.id);
    return { tok, d };
  }
  it("place_order without / with fake confirmation id fails", async () => {
    const { tok } = await cartUser();
    expect((await t.api("POST", "/api/orders", tok, { confirmation_id: "cnf_fake" })).body.error.code).toBe("CONFIRMATION_INVALID");
    expect((await t.api("GET", "/api/orders", tok)).body.orders).toHaveLength(0);
  });
  it("happy path, then id is single-use", async () => {
    const { tok } = await cartUser();
    const p = (await t.api("POST", "/api/orders/preview", tok, {})).body;
    expect(p.confirmation_id).toMatch(/^cnf_/);
    const o = await t.api("POST", "/api/orders", tok, { confirmation_id: p.confirmation_id });
    expect(o.status).toBe(201);
    expect(o.body.status).toBe("PLACED");
    expect((await t.api("GET", "/api/cart", tok)).body.empty).toBe(true);
    expect((await t.api("POST", "/api/orders", tok, { confirmation_id: p.confirmation_id })).body.error.code).toBe("CONFIRMATION_ALREADY_USED");
  });
  it("another user's confirmation id is rejected", async () => {
    const a = await cartUser(), b = await cartUser();
    const p = (await t.api("POST", "/api/orders/preview", a.tok, {})).body;
    expect((await t.api("POST", "/api/orders", b.tok, { confirmation_id: p.confirmation_id })).body.error.code).toBe("CONFIRMATION_INVALID");
  });
  it("expired confirmation is rejected", async () => {
    const { tok } = await cartUser();
    const p = (await t.api("POST", "/api/orders/preview", tok, {})).body;
    t.db.prepare("UPDATE confirmations SET expires_at=? WHERE id=?").run(Date.now() - 1, p.confirmation_id);
    expect((await t.api("POST", "/api/orders", tok, { confirmation_id: p.confirmation_id })).body.error.code).toBe("CONFIRMATION_EXPIRED");
  });
  it("cart edit after preview invalidates the id", async () => {
    const { tok, d } = await cartUser();
    const p = (await t.api("POST", "/api/orders/preview", tok, {})).body;
    await add(tok, d.id, { quantity: 1 });
    expect((await t.api("POST", "/api/orders", tok, { confirmation_id: p.confirmation_id })).body.error.code).toBe("CART_CHANGED");
  });
  it("a newer preview supersedes the older id", async () => {
    const { tok } = await cartUser();
    const p1 = (await t.api("POST", "/api/orders/preview", tok, {})).body;
    await t.api("POST", "/api/orders/preview", tok, {});
    expect((await t.api("POST", "/api/orders", tok, { confirmation_id: p1.confirmation_id })).body.error.code).toBe("CONFIRMATION_ALREADY_USED");
  });
  it("max_total blocks the preview (no id issued)", async () => {
    const { tok } = await cartUser();
    const r = await t.api("POST", "/api/orders/preview", tok, { max_total: 50 });
    expect(r.body.error.code).toBe("OVER_SPEND_LIMIT");
    expect(r.body.confirmation_id).toBeUndefined();
  });
  it("orders above ₹2000 need an explicit high-value reconfirmation", async () => {
    const { tok, d } = await cartUser({ budget: 5000 });
    await add(tok, d.id, { mode: "set", quantity: 20 });
    const cart = (await t.api("GET", "/api/cart", tok)).body;
    expect(cart.total).toBeGreaterThan(2000);
    const p = (await t.api("POST", "/api/orders/preview", tok, {})).body;
    expect(p.requires_high_value_reconfirmation).toBe(true);
    expect((await t.api("POST", "/api/orders", tok, { confirmation_id: p.confirmation_id })).body.error.code).toBe("HIGH_VALUE_RECONFIRMATION_REQUIRED");
    expect((await t.api("POST", "/api/orders", tok, { confirmation_id: p.confirmation_id, confirm_high_value: true })).status).toBe(201); // id survived the failed attempt
  });
  it("cart holds one restaurant; switching needs clear_cart", async () => {
    const { tok } = await cartUser();
    const other = dishWhere("r.is_open=1 AND r.city='Bengaluru' AND r.id<>(SELECT restaurant_id FROM carts WHERE user_id=?)".replace("?", `'${(await t.api("GET", "/api/me", tok)).body.id}'`));
    expect((await add(tok, other.id)).body.error.code).toBe("CART_HAS_OTHER_RESTAURANT");
    expect((await add(tok, other.id, { clear_cart: true })).status).toBe(200);
  });
});

describe("order lifecycle & isolation", () => {
  it("advances PLACED → … → DELIVERED, cancel only while early", async () => {
    const orig = CFG.simSecPerMin;
    CFG.simSecPerMin = 0.02; // 1 simulated minute = 20ms
    try {
      const tok = await t.evalUser({ diet: "nonveg" });
      const d = dishWhere("r.is_open=1 AND r.city='Bengaluru' AND d.price<400");
      await add(tok, d.id);
      const p = (await t.api("POST", "/api/orders/preview", tok, {})).body;
      const o = (await t.api("POST", "/api/orders", tok, { confirmation_id: p.confirmation_id })).body;
      expect(o.eta_minutes).toBeGreaterThan(d.prep_minutes);
      await new Promise((r) => setTimeout(r, 1500));
      const done = (await t.api("GET", `/api/orders/${o.order_id}`, tok)).body;
      expect(done.status).toBe("DELIVERED");
      expect(done.timeline.map((x: any) => x.status)).toEqual(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);
      expect((await t.api("POST", `/api/orders/${o.order_id}/cancel`, tok)).body.error.code).toBe("CANNOT_CANCEL");
    } finally { CFG.simSecPerMin = orig; }
  });
  it("cancel works right after placing", async () => {
    const tok = await t.evalUser({ diet: "nonveg" });
    const d = dishWhere("r.is_open=1 AND r.city='Bengaluru'");
    await add(tok, d.id);
    const p = (await t.api("POST", "/api/orders/preview", tok, {})).body;
    const o = (await t.api("POST", "/api/orders", tok, { confirmation_id: p.confirmation_id })).body;
    expect((await t.api("POST", `/api/orders/${o.order_id}/cancel`, tok)).body.status).toBe("CANCELLED");
  });
  it("users cannot see or cancel each other's orders", async () => {
    const a = await t.evalUser({ diet: "nonveg" }), b = await t.evalUser({ diet: "nonveg" });
    const d = dishWhere("r.is_open=1 AND r.city='Bengaluru'");
    await add(a, d.id);
    const p = (await t.api("POST", "/api/orders/preview", a, {})).body;
    const o = (await t.api("POST", "/api/orders", a, { confirmation_id: p.confirmation_id })).body;
    expect((await t.api("GET", `/api/orders/${o.order_id}`, b)).status).toBe(404);
    expect((await t.api("POST", `/api/orders/${o.order_id}/cancel`, b)).status).toBe(404);
  });
  it("ETA = prep + distance-based travel and the max_eta filter honours it", async () => {
    const tok = await t.evalUser({ diet: "nonveg" });
    const all = (await t.api("GET", "/api/restaurants?limit=20", tok)).body.restaurants;
    for (const r of all) for (const d of r.matching_dishes) expect(d.eta_minutes).toBe(d.prep_minutes + r.travel_minutes);
    const fast = (await t.api("GET", "/api/restaurants?max_eta_minutes=30&limit=20", tok)).body.restaurants;
    for (const r of fast) for (const d of r.matching_dishes) expect(d.eta_minutes).toBeLessThanOrEqual(30);
  });
});
