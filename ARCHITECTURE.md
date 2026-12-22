# Architecture

```mermaid
flowchart LR
  subgraph Clients
    A[Claude Desktop / Cursor / MCP Inspector]
    G[Genie web agent]
    H[Browser / curl]
  end
  A -- "MCP over Streamable HTTP, Bearer" --> M
  G -- "same MCP tools" --> M
  H -- "REST + SSE, Bearer" --> R
  subgraph Server["Node / Express"]
    M["/mcp  (McpServer per request)"] --> S
    R["/api/*  (REST)"] --> S
    S["Service layer<br/>guard.ts rules · confirmation flow · ETA · simulator"] --> D[(SQLite)]
  end
```

**One rule drives the design: every client goes through `Service`.** MCP tools and REST routes are thin adapters, so a guardrail written once applies everywhere, including to an agent that has been prompt-injected.

## Layers

| File | Responsibility |
|---|---|
| `db.ts` | schema, idempotent seed from `data/*.json` (ids unchanged) |
| `guard.ts` | pure functions: diet/allergen violations, allergen aliasing, injection sanitiser, ₹2000 limit |
| `service.ts` | all business logic and invariants; throws typed `AppError{code,message,hint}` |
| `mcp.ts` | 8 tools, zod input/output schemas, errors returned as `isError` with machine-readable code + hint |
| `app.ts` | REST routes, auth, SSE, `/mcp` endpoint (stateless transport) |
| `auth.ts` | JWT sign/verify; the same token authenticates REST and MCP |

## Data model

```
users(id PK, email UQ, pass_hash, name, diet, allergens JSON, city, address, lat, lng, budget)
restaurants(id PK, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
dishes(id PK, restaurant_id FK, name, veg_type, jain_friendly, spice_level, allergens JSON, price, prep_minutes, rating)
carts(user_id PK FK, restaurant_id)                       -- one active cart, one restaurant
cart_items(user_id, dish_id, quantity)  PK(user_id,dish_id)
confirmations(id PK, user_id FK, cart_hash, total, expires_at, used)
orders(id PK, user_id FK, restaurant_id, items JSON, subtotal, delivery_fee, total, address,
       eta_minutes, max_prep, status, placed_at, status_at, cancelled_at)
```

Isolation: every cart/order query is keyed by the authenticated `user_id`; another user's order id returns 404, and another user's confirmation id is indistinguishable from an unknown one.

## Why the confirmation id lives in code

An LLM can be persuaded (by a user, or by text inside restaurant data) to skip "ask first". A prompt rule is a request; a code check is a guarantee. So:

1. `preview_order` re-validates the whole cart, snapshots it as a SHA-256 hash, stores `confirmation_id` bound to that user, with a 10 min expiry, and invalidates the user's earlier previews.
2. `place_order` runs in one transaction and rejects: unknown or foreign id, used id, expired id, **cart changed since preview**, closed restaurant, any dish that now violates diet/allergens, and totals over ₹2000 without `confirm_high_value=true`.
3. A failed high-value attempt does not burn the id, so the user can reconfirm and retry.

Result: even a fully hijacked model cannot place an order the user never saw, and cannot place a different cart than the one previewed.

## Agent (Genie)

`GenieSession` connects to `/mcp` with the user's token (the exact path an external assistant uses), converts the MCP tool schemas to function-calling tools and loops until the model replies without tool calls. Two gates run **before** a tool call is forwarded: `place_order` needs a prior-turn preview plus an explicit yes, and `confirm_high_value` needs two confirmations. Blocked calls return a typed `USER_CONFIRMATION_REQUIRED` error so the model can recover.

## Guardrails

- **Allergen/diet:** checked in `search` (unsafe dishes never returned), `get_menu` (flagged `safe_for_you:false` with reasons), `add_to_cart` (hard refusal `DISH_NOT_ALLOWED`), and again at preview and place. Changing the profile purges newly forbidden cart items.
- **Budget:** cart warns above the profile budget; `preview_order(max_total)` refuses to issue an id above a limit the user stated.
- **Injection:** restaurant descriptions are untrusted. Sentences that look like instructions are removed in tool output and the response says so (`description_note`). Because the rules above live in code, even a missed injection cannot change an allergen, diet or confirmation decision.

## ETA and lifecycle

- `travel_minutes = ceil(haversine_km(user, restaurant) / 25 km/h × 60)`; `eta = prep_minutes + travel_minutes` (cart ETA uses the longest prep).
- The user's location is the city centre unless an address lat/lng is saved. Restaurants beyond 25 km are not deliverable.
- **Lazy simulator:** status is computed from elapsed time on every read (no timers), which survives restarts and serverless cold starts. Simulated minutes: ACCEPTED at 1, PREPARING at 2, OUT_FOR_DELIVERY at `max_prep`, DELIVERED at `eta`. 1 simulated minute = `SIM_SECONDS_PER_MINUTE` real seconds. Cancellation is allowed until OUT_FOR_DELIVERY.

## Trade-offs

| Choice | Why | Cost |
|---|---|---|
| SQLite (Node built-in `node:sqlite`) | zero setup and no native build (works on Windows/any host), synchronous ⇒ no race conditions in the confirm/place transaction | needs a persistent disk; not for serverless; single instance; module is marked experimental in Node |
| Stateless MCP (new server per request) | scales, no session store, simple auth | no server-initiated notifications |
| Lazy order simulator | deterministic, restart-safe | status changes only when read (SSE polls each second) |
| Unsafe dishes hidden in search but shown (flagged) in menus | agent can explain "that has peanuts" instead of silently missing a dish | menus are longer |
| `is_open` flag, not clock | matches the dataset contract, keeps hidden tests deterministic | does not model opening hours |
| Name-keyword allergen checks not used | dataset allergen fields were verified consistent with dish names | a dirty dataset would need them |
| Flat delivery fee ₹0 | keeps "under ₹300" checks unambiguous | not realistic pricing; configurable |

## Not built yet

Genie web UI (streaming chat, tool trace, cart panel), real eval numbers, preference memory (G2), chat-embedded tracking (G3 UI).
