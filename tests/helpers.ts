import type { AddressInfo } from "node:net";
import { buildApp } from "../src/app.js";
import { createDb } from "../src/db.js";
import { Service } from "../src/service.js";

export async function boot() {
  const db = createDb(":memory:");
  const svc = new Service(db);
  const server = buildApp(svc).listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const api = async (method: string, path: string, token?: string, body?: unknown) => {
    const r = await fetch(base + path, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: (await r.json().catch(() => null)) as any };
  };
  const evalUser = async (p: object = {}) => (await api("POST", "/api/eval/token", undefined, { diet: "veg", allergens: [], city: "Bengaluru", budget: 500, ...p })).body.token as string;
  return { db, svc, base, api, evalUser, close: () => server.close() };
}
