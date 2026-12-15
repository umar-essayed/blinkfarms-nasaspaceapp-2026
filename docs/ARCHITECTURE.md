# BlinkFarms — Architecture & Boundaries

Written in round 9 (boundaries slice) from the code as it stands at `ee38f59`
plus that slice's fixes. This is the contract map: who owns what, which
direction dependencies may flow, what the API/error/timeout contracts are,
and which overlaps are known but deliberately not yet merged. If code and
this document disagree, the code is the bug or the document is stale — fix
one of them in the same change.

## Layers and ownership

| Layer | Lives in | Owns | Must never |
|---|---|---|---|
| Pages/components (browser) | `blinkui/src/app/**` (non-api), `blinkui/src/components/**` | Rendering, local journey state (`lib/flow.ts` localStorage), map interaction | Hold secrets, call the engine or Supabase auth verification directly for trust decisions, invent data when a fetch fails |
| First-party API routes | `blinkui/src/app/api/**` | Auth/session enforcement, input validation, rate limiting, proxying to the engine with the server-side key, tile/GIS proxying | Fabricate fallback agronomy/weather, leak upstream bodies or secrets in errors |
| Server persistence | `blinkui/src/lib/server/{db,auth,store}.ts` | Users, sessions, fields, plans, conversations (Postgres via `DATABASE_URL`, else local SQLite). Owner-scoped: another account's id behaves as 404 | Be imported by client code (guarded by `tests/boundaries.test.mjs`) |
| Engine bridge | `blinkui/src/lib/pythonBridgeClient.ts` + `engineContract.ts` | The single UI→engine contract: address resolution, `X-API-Key`, timeouts, failure taxonomy, decision cache | Retry silently, default a crop/coordinate, swallow an engine error into plausible numbers |
| Agent/chat/tools | `blinkui/src/lib/ai/**`, `app/api/chat`, `app/api/voice` | Orchestration, deterministic replies, tool execution over bridge + catalog, voice transcription | Bypass the bridge to reach the engine, present model text as measured data |
| Python engine | `blinkengine/*.py` (FastAPI `api_server.py`) | Agronomy equations, rotation/economics, live-data fetching + provenance, field-memory store | Import UI code (guarded by `test_boundaries_r9.py`), write telemetry into field memory, claim unconfigured sources |
| Tile proxy | `app/api/tiles/[source]/[z]/[x]/[y]` + `lib/gis.ts` | Allowlisted tile sources, 8 s upstream timeout, content-type/size caps, in-memory cache | Proxy arbitrary URLs (source/z/x/y are parsed against the allowlist) |
| Desktop visualizer | `blinkui/desktop_visualizer/` (Python) | Optional local pipeline visualization; talks to the engine over HTTP like any client | Be a runtime dependency of the web app (it is not imported by it) |
| Scripts | `scripts/`, `blinkui/scripts/` | Demo capture, proofs, flow/E2E checks against a running server | Seed anything presented as real user data |

Dependency direction is one-way: browser → API routes → (server persistence |
bridge → engine). The engine never calls back. `lib/server/store.ts` imports
pure geometry from `lib/fieldPresets.ts`, and `/api/decision` imports the pure
`parsePlantingDate` from the otherwise client-side `lib/flow.ts`; both are
pure-function imports, tolerated and noted here rather than restructured.

## Engine contract (UI → blinkengine)

- **Address**: one rule, `resolveEngineBaseUrl` in `lib/engineContract.ts`.
  Server: `ENGINE_API_URL` → `PYTHON_ENGINE_URL` → `NEXT_PUBLIC_PYTHON_ENGINE_URL`
  → `http://127.0.0.1:8000`. Browser: `NEXT_PUBLIC_PYTHON_ENGINE_URL` only
  (in practice browser calls go through the `/api/*` proxies). No other file
  may read those env vars (test-guarded).
- **Auth**: engine is locked by default. Server-side bridge calls send
  `X-API-Key: $ENGINE_API_KEY`; `ALLOW_ANONYMOUS=true` is local-dev only.
  Every bridge function — including the secondary tool paths (what-if,
  irrigation, field-intelligence, rationale, history ingest) — goes through
  `engineFetchJson`, which enforces key + timeout. Before r9 those five
  sent neither and always failed against a locked engine.
- **Endpoints used by the UI**: `GET /api/v1/health`,
  `POST /api/v1/telemetry`, `POST /api/v1/telemetry/live` (decision),
  `POST /api/v1/simulate`, `POST /api/v1/simulate/what-if`,
  `POST /api/v1/irrigation/optimize`, `POST /api/v1/field-intelligence`,
  `GET /api/v1/xai/rationale/{crop}`, `POST /api/v1/field-memory/ingest-5yr-history`,
  `GET /api/v1/live-data[/{source}]`. Engine-only surfaces (crops/categories,
  benchmarks, audit, field-memory register/read/analogues) have no UI caller
  today; they stay behind the same auth.
- **No invented defaults**: missing crop/coordinate/area stays missing and
  the answer says unavailable. Validation rejects impossible values (400)
  instead of clipping them to a different place.

## Error taxonomy

One taxonomy on both sides (r9 integration): `{ success: false,
error: <snake_case code>, message: <human text> }` from first-party Next
routes (`apiErrorBody` in `lib/server/proxyGuards.ts`); the engine returns
the superset `{ success: false, status: "unavailable", error: <code>,
message, detail: <message or validation field list>,
errorDetail: { code, message, retryable, details? } }`. `error` is always
the machine-readable code string; `detail` keeps its historical shape.
Validation details never echo caller input. Unhandled engine errors return
`internal_error` with no internals.

Stable codes in use: `invalid_*` (400, per-field), `invalid_params`,
`invalid_coordinates`, `invalid_json`, `invalid_body`, `payload_too_large`
(413), `authentication_required` / `invalid_credentials` /
`invalid_supabase_token` (401), `cross_origin_rejected` /
`csrf_token_invalid` (403), `*_not_found` (404), `email_already_registered` / `idempotency_conflict` / `idempotency_gone`
(409), `invalid_idempotency_key` (400), `rate_limited` (429), `engine_unavailable` / `engine_unreachable` /
`engine_error` / `tile_upstream_*` (502), `engine_timeout` (504),
`*_not_configured` (503), `weather_unavailable` (500). Engine-side codes by
status: `invalid_request`, `unauthorized`, `forbidden`, `not_found`,
`conflict`, `validation_failed`, `rate_limited`, `service_unavailable`,
`internal_error`. Bridge failures are typed `EngineCallError`/`EngineBridgeError` with stable
codes (`tool_timeout`, `engine_unreachable`, `engine_unauthorized`, …).

Known exception: `/api/chat` still returns some free-text `error` strings
(chat slice owns that route; not changed in r9 to avoid cross-slice churn).

## Timeouts, retries, rate limits

Every outbound call is bounded; nothing waits forever.

| Call | Bound |
|---|---|
| Bridge: health / telemetry / simulate / live decision (defaults) | 2 s / 5 s / 6 s / 20 s |
| Bridge secondary tools (`engineFetchJson`) | 10 s (history ingest 20 s) |
| Proxy routes: decision / simulate / telemetry / live-data | 18 s / 15 s / 10 s / 25 s (504 on timeout for live-data, 502 elsewhere) |
| Tile proxy upstream | 8 s |
| Google JWKS, Supabase token verify | 5 s |
| Groq chat / Whisper | 25 s / 30 s |
| NASA POWER adapter (TS, `/api/weather`) | 4.5 s |
| Engine live inputs (parallel): Open-Meteo / SoilGrids / NASA POWER | 8 s / 12 s / 8 s |
| Engine live-data bundle sources | 15 s default per source |

Retries: the bridge and proxy routes **never retry automatically** — several
engine POSTs are not idempotent, so retry is an explicit caller/user action
(the dashboard retry also bypasses the decision cache). Inside the engine,
live-data fetching retries bounded (network/429/5xx only, inside the
declared per-source timeout). Rate limits: auth routes are DB-backed
(`auth_attempts`, shared across instances); everything else is in-memory
per-process (see the in-process inventory below) — an abuse brake for one
instance, not a distributed quota.

## Idempotent creation (round 11)

`POST /api/fields`, `POST /api/conversations`, `POST /api/plans` and the
chat route's implicit first-turn conversation creation accept an
`Idempotency-Key` header (`[A-Za-z0-9_-]{8,128}`, same shape as the engine
audit endpoint). The client mints one key per attempt — attempt = scope +
exact payload (`lib/accountClient.ts`; chat page mints per local session +
first message) — and reuses it on double-click/retry.

- Claims are **DB-backed** (migration 2, `idempotency_keys`), PRIMARY KEY
  `(owner_id, scope, sha256(scope+key))`: another account or another scope
  reusing the same key is a different claim — no collision, no leak. The
  row and its claim commit in one transaction, so a concurrent retry either
  replays the committed claim or loses the PK race and rolls back whole.
  This is the one creation guard that holds across instances/restarts.
- Replay returns `200` + `Idempotent-Replay: true` + `idempotentReplay`
  with the row's **current** state (no stored response copy). First success
  is `201`. Same key + different payload (payload hash mismatch) is
  `409 idempotency_conflict`; same key after the row was deleted is
  `409 idempotency_gone` (mint a fresh key for a genuinely new attempt).
- Claims expire after **24 h** (opportunistic cleanup of the owner's
  expired claims on each keyed create; no cron). After expiry the same key
  may create again.
- No header = legacy behaviour (each call creates), declared. Malformed
  header = `400 invalid_idempotency_key`, never silently ignored.
- Chat scope is `chat.conversation.create`, separate from
  `conversation.create`. It dedupes conversation creation; the turn itself
  is claimed by the client's `x-chat-turn-key` in two scopes —
  `chat.turn.user` (question, payload pins conversation + text) and
  `chat.turn.assistant` (reply, payload pins the conversation only, so a
  recomputed text can never conflict). A retry after a lost response
  therefore stores exactly one question and one reply, and returns the
  stored reply verbatim instead of recomputing (r13; proof:
  `blinkui/scripts/e2e-chat-lost-response.mjs`). Tool badges and memory
  harvests from the lost response are not replayed — the reply text is
  the turn. Without a turn key, chat appends legacy-style, declared.
- Account registration needs no key: the unique email already makes a
  double-submit fail safe. The engine audit endpoint's idempotency cache
  stays in-process (below) — a replay landing on another engine instance
  re-runs the audit.

## Proxy auth decisions (round 11)

Every app page that calls a data proxy already redirects signed-out
visitors to `/login` (dashboard gate + `useAppGate`); landing/login call no
proxy. So the data proxies now require the first-party session cookie
(`requireProxySession` in `lib/server/auth.ts`) — anonymous quota burn is
closed without changing the guest experience. POST proxies also get the
same-origin check; no CSRF token (they mutate nothing, responses are
unreadable cross-origin — declared defence in depth, not a CSRF claim).

| Proxy | Decision | Why |
|---|---|---|
| `POST /api/decision` | session required | engine compute + upstream quota; only dashboard (gated) calls it |
| `GET/POST /api/telemetry` | session required | engine compute; gated callers only |
| `POST /api/simulate` | session required | engine compute; gated callers only |
| `GET /api/live-data` | session required | engine live-data bundle quota; dashboard only |
| `GET /api/weather` | session required | no client caller today; NASA POWER proxy, nothing guest-facing to break |
| `GET /api/gis/layers` | session required + 60/min/IP | STAC/TiTiler/Open-Meteo upstream cost; map pages are gated |
| `GET /api/tiles/*` | **public** + miss rate limit 300/min/IP | public basemap/NDVI imagery, HTTP-cacheable; gating would grey the map mid-session on cookie expiry. Abuse cost is upstream fetches, so only cache misses count |
| `POST /api/chat`, `POST /api/voice/transcribe` | unchanged (optional session/bearer, `BLINKFARMS_REQUIRE_AUTH=1` to force) | pre-existing product contract; tightening is a product decision, not smuggled into this slice |

Consequences, declared: a browser holding only a stale/forged
localStorage profile (no real session) now gets honest `401
authentication_required` from data proxies instead of data — re-login is
the fix, and every real login path (password/Google/Supabase exchange)
creates the session cookie. Operator opt-out for a public demo:
`BLINKFARMS_ALLOW_PUBLIC_PROXIES=1` (off by default, never set by the app).
Whether guests should ever get a live demo without an account is a product
decision for Omar; the default now is no.

## In-process state: honest inventory (round 11)

Everything below lives in one process's memory. **None of it is correct
under multi-instance deployment**: rate limits multiply by instance count,
caches are cold per instance and can disagree, and a restart resets all of
it. There is no Redis/edge limiter and this document does not claim one;
before scaling past one UI + one engine instance, move rate limiting to a
shared store (edge/Redis) and accept per-instance caches or share them.
What round 11 fixed is memory safety and eviction fairness: every map is
count-bounded (tiles also byte-bounded), and eviction is expired-then-oldest
— never `clear()`-all, which reset every attacker's bucket at once.

| State | Where | Bound |
|---|---|---|
| Proxy rate limiters (fixed window/IP) | `lib/server/proxyGuards.ts` `createRateLimiter` | 5,000 buckets/route |
| Chat 20/min, voice 10/min (sliding window/IP) | `createSlidingWindowLimiter` | 5,000 buckets |
| Tile cache + miss limiter | `app/api/tiles/...` | 600 entries **and** 64 MiB; 300 misses/min/IP |
| GIS layers cache | `app/api/gis/layers` | 200 entries; NDVI 6 h / moisture 30 min TTL |
| Decision TTL cache + in-flight dedupe | `lib/decisionCache.ts` (server process **and** each browser tab) | 512 entries; 600 s / 60 s TTL declared in body+headers |
| Engine rate limit (per IP+path) | `blinkengine/api_server.py` middleware | 5,000 keys; `RATE_LIMIT_PER_MINUTE` default 120 |
| Engine audit idempotency | `blinkengine/api_server.py` | 256 entries, 24 h TTL — **not** DB-backed (see above) |
| Engine live-data / live-inputs / failure caches | `blinkengine/live_data.py`, `live_inputs.py` | 512 entries each, per-source TTL/stale caps declared in payloads |
| Engine NASA POWER cache | `blinkengine/nasa_client.py` | 512 entries, no TTL (key includes date window) |

DB-backed and therefore multi-instance-safe: sessions, auth rate limits
(`auth_attempts`), and creation idempotency claims. Everything else above
is a single-instance abuse brake / latency cache, labelled as such.

## Persistence boundaries

- **UI database** (Postgres/SQLite) is the system of record for accounts,
  fields, plans, conversations. `DATABASE_URL` selects it; unset means a
  local SQLite file. `/api/db-status` reports kind + applied migrations.
- **Engine field memory** is a separate JSON-file store
  (`BLINKFARMS_FIELD_MEMORY_CACHE`, atomic replace) holding caller-supplied
  field profiles/history. It is not the user database, has no owner model,
  and must not be treated as account data; telemetry never writes to it.
- **Browser localStorage** (`lib/flow.ts`) is journey/display state only —
  never proof of a session.
- **Caches** are declared, not silent: decision TTL cache carries age/TTL in
  the body and headers; GIS layers cache NDVI 6 h / moisture 30 min; tiles
  carry per-source cache ages. Failures are not cached as successes.
- `blinkengine/database/` (Supabase schema/seed/client) is **not** wired
  into the engine runtime; it is operator tooling. The engine reports
  persistence honestly instead of faking it.

## Observability (no PII, no secrets)

Server logs today are `console.warn/error` with a route label and the error
message only (decision/telemetry/simulate/chat/voice/weather/db-status).
Rules: never log tokens, keys, passwords, message bodies, coordinates tied
to an account, or upstream response bodies; error responses follow the same
rule. There is no metrics/tracing pipeline and no request-id propagation
between UI and engine — that is a known gap, not a hidden one. Health
surfaces: `GET /api/engine-health`, `GET /api/db-status`,
`GET /api/v1/health` (source connected/not-ingested lists must stay
truthful; duplicate-key drift is test-guarded).

## Known overlaps (documented, not merged in r9)

1. **Crop catalog duplicated**: `blinkengine/fao_categorized_crops.json` is
   canonical; `blinkui/src/lib/fao_categorized_crops.json` is a generated
   copy, now hash-guarded byte-identical by test. TS also layers
   `cropDatabase.ts`/`egyptianCropProfiles.ts` over it.
2. **NASA POWER fetched twice**: TS `nasaPowerAdapter.ts` (`/api/weather`,
   weather card path) and Python `nasa_client.py`/`live_inputs.py`. Same
   source, two implementations with separate provenance shaping.
3. **GIS layers re-implement engine live-data in TS**:
   `app/api/gis/layers` fetches Sentinel-2 NDVI + Open-Meteo moisture
   server-side in TypeScript, duplicating `blinkengine/live_data.py` logic
   for the map. One of them should eventually own it.
4. **Client rotation vs engine simulation**: `lib/fieldShiftEngine.ts`
   computes rotation strategies in the browser while `/api/simulate`
   proxies the engine's TOPSIS simulation (economics slice owns this call).
5. **Supabase token verification copied** in `api/auth/supabase`,
   `api/chat`, and `api/voice/transcribe` (5 s timeout each). Extracting a
   shared verifier touches chat/voice routes owned by other slices.
6. **Circular component import**: `FarmerMorningVitals` ↔
   `NasaScienceLabModal` import each other's helpers. Works, but the shared
   helpers belong in a lib module.
7. **Design-system primitives not yet adopted**: `components/ui.tsx` and
   `components/ProvenanceBadge.tsx` are named by `docs/DESIGN_SYSTEM.md` as
   the standard wrappers but no page imports them yet. They are allowlisted
   in the dead-module test for exactly that reason; adopt or delete them
   deliberately, don't let them rot silently.

## Removed in r9 (proven dead: zero references in src/tests/scripts/docs)

`components/{DroughtThreatGauge,EquationsSheet,NasaWeatherCard,
OnboardingModal,SplitComparisonSlider,StartScreenModal,
TelemetryPipelineHUD}.tsx`, `lib/chatbotEngine.ts`,
`lib/veloceRootEngine.ts`. The dead-module guard in
`blinkui/tests/boundaries.test.mjs` fails if another lib/component becomes
unreferenced without an allowlist entry here.

## Contract tests

- `blinkui/tests/boundaries.test.mjs` (`npm run test:boundaries`): engine
  address rule, failure taxonomy, error-body shape, rate-limiter isolation,
  dead-module guard, single env-read site, bridge timeout presence,
  server-only import guard.
- `blinkengine/tests/test_boundaries_r9.py`: error shapes for
  401/503/422/404, no input echo, health source lists, no duplicate dict
  keys, engine→UI dependency direction, catalog copy byte-identity.
