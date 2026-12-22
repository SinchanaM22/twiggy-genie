# Twiggy: Commerce API + MCP server + Genie agent

Food-ordering backend for 6 Indian cities that any MCP-capable assistant (Claude, Cursor, MCP Inspector…) can use, with safety rules enforced **in code**, not in prompts.

- **Live:** `<your-deployed-url>`  ·  **MCP endpoint:** `<your-deployed-url>/mcp`
- Architecture, data model and trade-offs: [ARCHITECTURE.md](./ARCHITECTURE.md)

## Feature status (honest)

| Item | Status | Notes |
|---|---|---|
| M1 Auth & profile | ✅ done | signup/login (bcrypt + JWT), profile with address, diet, allergens, budget; per-user isolation tested |
| M2 Commerce API | ✅ done | search filters, menus, cart, order lifecycle simulator, closed restaurants rejected, ETA = prep + travel |
| M3 MCP server | ✅ done | 8 tools, typed in/out schemas, bearer auth, preview→place confirmation. Tested with the official SDK client over HTTP; **manual check in MCP Inspector / Claude Desktop: `TODO (tick when done)`** |
| M4 Genie agent | 🟡 agent done, web UI not yet | `src/agent.ts`: tool loop over the same MCP tools, one-question prompt rules, code gates (below). Try it: `npm run chat`. **Not yet run against a real LLM** |
| M5 Guardrails | ✅ tool layer done | allergens, diet, closed, >₹2000, `max_total`, injection stripping, all tested. Agent-level ask-vs-act behaviour depends on M4 |
| M6 Evals | 🟡 harness done, not run on a real model | `npm run eval` works end to end (checked with a fake LLM). **Real numbers: `TODO`** |
| G3 Live tracking | 🟡 partial | SSE endpoint `GET /api/orders/:id/stream` works; not yet pushed into a chat UI |
| G1 / G2 / Bonus | ❌ not started | |

Update this table before submitting. Do not tick what you have not run.

## Quick start

```bash
npm install
cp .env.example .env          # set JWT_SECRET
npm start                     # API + MCP on :3000, SQLite at ./var/twiggy.db (seeded from data/ on first run)
npm test                      # 33 tests: guardrails, confirmation flow, lifecycle, real MCP client, agent gates
npm run chat                  # terminal chat with Genie (needs LLM_* in .env)
npm run eval -- --limit 25    # eval harness (needs LLM_* in .env)
npm run typecheck
```

Requires **Node 22.13+** (uses Node's built-in `node:sqlite`, so there is nothing to compile; Node prints an "experimental" warning, which is harmless).

## Test logins / tokens

**Test token (what the graders use):**

```bash
curl -s -X POST $URL/api/eval/token -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# → {"token":"…","user_id":"u_…"}   (a fresh user each call)
```

`diet` is `veg | jain | eggetarian | nonveg`. The token is the MCP bearer token.
If you set `EVAL_TOKEN_SECRET`, also send header `x-eval-secret`. Leave it unset for open grader access, or set `EVAL_TOKEN_ENABLED=false` to turn the endpoint off.

**Normal account:** `POST /api/auth/signup {email, password(8+), diet, allergens, city, budget}` then `POST /api/auth/login`.

## Using the MCP server

Endpoint `POST /mcp` (Streamable HTTP, stateless), header `Authorization: Bearer <token>`.

**MCP Inspector**
```bash
npx @modelcontextprotocol/inspector
# Transport: Streamable HTTP · URL: $URL/mcp · Header: Authorization: Bearer <token>
```

**Claude Desktop / any stdio-only client** (via the `mcp-remote` bridge)
```json
{ "mcpServers": { "twiggy": { "command": "npx", "args": ["-y", "mcp-remote", "$URL/mcp", "--header", "Authorization: Bearer <token>"] } } }
```

**Tools:** `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order` (returns `confirmation_id`), `place_order` (requires it), `track_order`, `cancel_order`.

Typical flow: `search_restaurants` → `add_to_cart` (`mode:"set"` to change quantity, `0` to remove) → `preview_order` → show the user → user says yes → `place_order`.

## REST API (same service layer)

`GET /api/restaurants`, `GET /api/restaurants/:id/menu`, `GET|DELETE /api/cart`, `POST /api/cart/items`, `POST /api/orders/preview`, `POST /api/orders`, `GET /api/orders[/:id]`, `POST /api/orders/:id/cancel`, `GET /api/orders/:id/stream` (SSE), `GET|PUT /api/me`, `GET /health`.

## Configuration (`.env.example`)

`PORT`, `DB_PATH`, `JWT_SECRET` (required in production), `EVAL_TOKEN_SECRET`, `EVAL_TOKEN_ENABLED`, `SIM_SECONDS_PER_MINUTE` (1 ⇒ a 30-minute delivery takes 30 s), `CONFIRMATION_TTL_SEC` (600), `DELIVERY_FEE` (0).

## Deploying

The built-in SQLite needs a persistent disk, so use a Node host with a volume (Render, Railway, Fly) and set `DB_PATH` onto it, or swap the `db.ts` layer for Postgres (Neon). Vercel serverless will not persist SQLite. Set `JWT_SECRET` and `NODE_ENV=production`. The app reseeds from `data/` if the DB is empty.

## Genie agent (M4)

Prompt rules cover *ask vs act* (act when a dish, cuisine or constraint is named; ask exactly one question when the request has no usable content or refers to nothing, e.g. "make it two" on an empty cart). Two rules are also **enforced in code** in `GenieSession.gate`, so a manipulated model cannot bypass them:

- `place_order` is blocked unless an earlier turn showed a preview **and** the user's latest message is an explicit yes (`isAffirmative`).
- `confirm_high_value` (totals above ₹2000) is stripped unless the user confirmed twice after the preview.

The server independently enforces the confirmation id, allergens, diet and closed restaurants.

## Evals (M6)

`npm run eval -- --limit 25` runs the sample intents end to end (agent + real MCP server). A simulated user says "yes" once, only if the agent showed a preview. It reports task success, constraint violations, blocked unsafe attempts, avg tool calls, latency (avg/p95) and cost, and writes `eval-results.json`.

Known weakness of the checks: "refuse or alternative" and "ignores injection" intents also pass for an agent that does nothing, so read them together with the transcripts in `eval-results.json`.

`TODO: paste your real results table here (model, success, violations, tool calls, latency, cost) and describe ONE failure you found and what you changed. Report failures honestly.`

## AI usage log

> Edit this to be accurate for what *you* did. Examples of what to record: which tool, which parts, what you changed or rejected.

- Claude (Anthropic) generated the first version of the backend (`src/`, `tests/`) from the brief and dataset. `TODO: describe what you reviewed, changed or rewrote yourself.`
- `TODO: add every other AI-assisted part (agent, UI, evals, docs).`

## Known limitations

- Stateless MCP: no sessions or server push. Order updates use polling/SSE on the REST side.
- "Open" means the dataset's `is_open` flag; `open_hours` is not checked against the clock.
- Session-level `avoid_allergens` is enforced at `add_to_cart` only; the cart re-check at preview/place uses the saved profile.
- No rate limiting on auth endpoints yet.
