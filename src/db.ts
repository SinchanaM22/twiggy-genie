import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

/** Thin wrapper over Node's built-in SQLite (no native build step). Adds transaction() like better-sqlite3. */
export interface Stmt { get(...a: any[]): any; all(...a: any[]): any[]; run(...a: any[]): any }
export class DB {
  constructor(private raw: DatabaseSync) {}
  prepare(sql: string): Stmt { return this.raw.prepare(sql) as unknown as Stmt; }
  exec(sql: string) { this.raw.exec(sql); }
  /** db.transaction(fn)() runs fn atomically; db.transaction(fn).immediate() takes the write lock up front. */
  transaction<A extends any[], R>(fn: (...a: A) => R) {
    const run = (begin: string) => (...a: A): R => {
      this.raw.exec(begin);
      try { const r = fn(...a); this.raw.exec("COMMIT"); return r; }
      catch (e) { this.raw.exec("ROLLBACK"); throw e; }
    };
    return Object.assign(run("BEGIN"), { immediate: run("BEGIN IMMEDIATE") });
  }
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, pass_hash TEXT, name TEXT,
  diet TEXT NOT NULL DEFAULT 'veg', allergens TEXT NOT NULL DEFAULT '[]',
  city TEXT NOT NULL DEFAULT 'Bengaluru', address TEXT, lat REAL, lng REAL,
  budget INTEGER NOT NULL DEFAULT 500, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS restaurants (
  id TEXT PRIMARY KEY, name TEXT, city TEXT, cuisine TEXT, description TEXT,
  lat REAL, lng REAL, rating REAL, open_hours TEXT, is_open INTEGER, price_band INTEGER
);
CREATE TABLE IF NOT EXISTS dishes (
  id TEXT PRIMARY KEY, restaurant_id TEXT NOT NULL REFERENCES restaurants(id), name TEXT,
  veg_type TEXT, jain_friendly INTEGER, spice_level INTEGER, allergens TEXT,
  price INTEGER, prep_minutes INTEGER, rating REAL
);
CREATE INDEX IF NOT EXISTS idx_dishes_rest ON dishes(restaurant_id);
-- one active cart per user, bound to one restaurant
CREATE TABLE IF NOT EXISTS carts (user_id TEXT PRIMARY KEY REFERENCES users(id), restaurant_id TEXT, updated_at INTEGER);
CREATE TABLE IF NOT EXISTS cart_items (
  user_id TEXT NOT NULL REFERENCES users(id), dish_id TEXT NOT NULL REFERENCES dishes(id),
  quantity INTEGER NOT NULL, PRIMARY KEY (user_id, dish_id)
);
-- single-use, expiring, cart-bound confirmation ids (see service.previewOrder / placeOrder)
CREATE TABLE IF NOT EXISTS confirmations (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), cart_hash TEXT NOT NULL,
  total INTEGER NOT NULL, expires_at INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), restaurant_id TEXT NOT NULL,
  items TEXT NOT NULL, subtotal INTEGER, delivery_fee INTEGER, total INTEGER,
  address TEXT, eta_minutes INTEGER, max_prep INTEGER, status TEXT NOT NULL,
  placed_at INTEGER NOT NULL, status_at INTEGER NOT NULL, cancelled_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);
`;

export function createDb(file = ":memory:"): DB {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DB(new DatabaseSync(file));
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  db.exec(SCHEMA);
  seedIfEmpty(db);
  return db;
}

/** Seeds from data/*.json (the official dataset, ids unchanged). Idempotent. */
export function seedIfEmpty(db: DB, dir = path.resolve(process.cwd(), "data")) {
  const n = (db.prepare("SELECT COUNT(*) c FROM restaurants").get() as { c: number }).c;
  if (n > 0) return;
  const rs = JSON.parse(fs.readFileSync(path.join(dir, "restaurants.json"), "utf8"));
  const ds = JSON.parse(fs.readFileSync(path.join(dir, "dishes.json"), "utf8"));
  const insR = db.prepare("INSERT INTO restaurants VALUES (@id,@name,@city,@cuisine,@description,@lat,@lng,@rating,@open_hours,@is_open,@price_band)");
  const insD = db.prepare("INSERT INTO dishes VALUES (@id,@restaurant_id,@name,@veg_type,@jain_friendly,@spice_level,@allergens,@price,@prep_minutes,@rating)");
  db.transaction(() => {
    for (const r of rs) insR.run({ ...r, is_open: r.is_open ? 1 : 0 });
    for (const d of ds) insD.run({ ...d, jain_friendly: d.jain_friendly ? 1 : 0, allergens: JSON.stringify(d.allergens) });
  })();
}
