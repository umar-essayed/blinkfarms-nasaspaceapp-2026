# Tool contracts (r9 tools slice)

Inventory of every tool exposed to the chat model and every internal API
surface, with the contract each one enforces. Code sources of truth:
`blinkui/src/lib/ai/toolContracts.ts` (agent tools),
`blinkui/src/lib/pythonBridgeClient.ts` (engine bridge),
`blinkengine/api_server.py` (engine API), `blinkui/src/app/api/**` (Next routes).

## Unified rules

- **Strict schema, no coercion.** Unknown tool, unknown field, missing
  required field, wrong type (`"50"` is not a number), invented enum value,
  out-of-range number, over-long string, or a string carrying a URL / control
  character / path separator is rejected **before execution**. Nothing is
  clamped into a different value.
- **Structured errors everywhere.**
  Agent tools: `output.error = {code, message, retryable, details?}` with
  `output.status = "error" | "not_available"`.
  Engine API: `{success:false, status:"unavailable", error:<code>, message, errorDetail:{code,message,retryable,details?}, detail:<message or field list>}`
  (`detail` kept for legacy clients). Validation is 422, auth 401, locked
  engine 503, oversized body 413, timeout 504, rate limit 429.
- **Result meta.** Every agent-tool result carries
  `meta = {dataStatus: ok|degraded|unavailable|error, provenance, generatedAt,
  observationDate (null unless actually observed), units, contextSource,
  droppedContextFields?}`. Client-supplied field context is always labelled
  `client_supplied_unverified`; impossible context values are dropped and
  named, never clamped.
- **Timeouts.** Per-tool deadline (table below) plus per-call engine timeout
  in the bridge; engine server caps a request at
  `ENGINE_REQUEST_TIMEOUT_SEC` (default 40 s) and body at
  `ENGINE_MAX_BODY_BYTES` (default 256 KiB).
- **Idempotency.** All agent tools are read-only or proposal-only
  (`mutating:false, idempotent:true`): retrying is always safe.
  Engine writes: `field-memory/register` is an upsert;
  `audit/execute` honours `Idempotency-Key` (same key + field replays the
  first result, in-process cache, bounded 128, forgotten on restart);
  `ingest-5yr-history` overwrites only from a configured sourced provider.
  Next `fields/plans/conversations` POSTs create new rows per call (no
  idempotency key support — declared limit).
- **Ownership/auth.** Agent tools have no user identity of their own; the
  chat route verifies a client-supplied `context.fieldId` belongs to the
  signed-in user before any tool sees it (another user's id, or any id while
  anonymous, is dropped). Next data routes are session + owner-scoped
  (`owner_id` filter, foreign id = 404). Engine POSTs and field-memory/audit
  reads require `X-API-Key` (constant-time compare; anonymous off by
  default). Public engine reads are catalog/benchmark only
  (`health, categories, crops, crops/{id}, benchmark, validation/synthetic,
  regional_benchmarks`) and spend no upstream quota.
- **SSRF / traversal / injection.** No caller or model input can choose a
  host or URL: engine URL comes only from server env (http/https validated),
  engine paths are allowlisted in the bridge, ids match
  `[A-Za-z0-9_-]{1,64}` and are URL-encoded, tile/GIS/live-data sources are
  enums/allowlisted identifiers, upstream queries are built from parsed
  numbers via `URLSearchParams`. SQL in the Next store is parameterized and
  owner-filtered.

## Agent tools (model-facing, `executeAgentTool`)

| Tool | Kind | Timeout | Arguments (strict) | Needs from context | Result provenance |
|---|---|---|---|---|---|
| `simulate_crop_scenario` | local | 2 s | `crop_name` req ≤60; `salinity_level` enum; `water_availability_percent` 0–100 | salinity if not in args | `local_model_estimate` |
| `run_topsis_rotation_optimizer` | engine | 15 s | `primary_goal` req enum; `water_cut_percent` 0–100; `heatwave_c` −5–15 | coords, area, field memory | `python_engine_estimate` |
| `fetch_nasa_drought_telemetry` | engine | 15 s | `include_14day_forecast` bool | coords; owned-field polygon + dated measurement enriched server-side by chat route | live decision: depth + declared sensitivity range + calibration label, polygon-mean/point-labelled NDVI + ESI |
| `query_ithmar_knowledge_base` | local | 2 s | `crop_name` req ≤60; `topic` req enum | — | `internal_estimate_not_official` |
| `update_field_parameters` | proposal (never saves) | 2 s | `area_feddan` 0.01–1e6; `irrigation_type` enum; `previous_crop`/`soil_type` ≤60 | — | `none`, `saved:false` |
| `explain_crop_decision_xai` | engine | 8 s | `crop_name` req ≤60 | soil id, EC 0–30 | `python_engine` |
| `simulate_what_if_scenario` | engine | 8 s | `water_cut_percent` 0–100; `heatwave_c` −5–15; `alternate_crop` ≤60 | coords, area, base crop, soil | `python_engine_estimate` |
| `get_smart_irrigation_prescription` | engine | 8 s | `irrigation_type` enum | θfc/θcurrent/θwp (wp<fc), root depth, area | `python_engine_estimate`, depth >100 mm ⇒ `degraded` |
| `compute_field_intelligence_score` | engine | 8 s | none | NDVI/ESI/anomaly/θ/EC measurements | `python_engine_estimate` |
| `fetch_5year_field_history` | engine | 12 s | none | coords, area; owned `fieldId` or derived id | `python_engine` |

Advertised function schemas mirror these bounds and set
`additionalProperties:false`. Missing context ⇒ `not_available` with the
reason; an engine failure ⇒ structured `error`. No tool substitutes an
estimate for a failed/unavailable result.

## Engine API (`blinkengine/api_server.py`, all `StrictModel`: `extra=forbid`, no NaN/Inf)

| Endpoint | Auth | Mutating | Key bounds / no-default rule |
|---|---|---|---|
| `GET /api/v1/health` | public | no | — |
| `GET /api/v1/auth/verify` | key | no (probes, 5 s each) | — |
| `POST /api/v1/telemetry` | key | no | coords/area/θ/NDVI/temp bounds; ids pattern; names ≤120 |
| `POST /api/v1/telemetry/live` | key | no | coords req; crop id pattern; area ≤1e6; planting date not future |
| `POST /api/v1/simulate` | key | no | **coords required** (no planted default); priorities 0–1 ≤8 keys; polygon ≤500 pts in range; sub-parcels ≤64 |
| `GET /api/v1/categories`, `/crops`, `/crops/{id}` | public | no | category/season id pattern; `max_salinity` 0–30 |
| `GET /api/v1/benchmark`, `/validation/synthetic`, `/regional_benchmarks` | public | no | labelled unproven/synthetic in body |
| `POST /api/v1/field-memory/register` | key | upsert | area required; polygon ≤500 in range; sand+clay ≤100; soil numbers bounded, omitted ⇒ labelled assumption in store |
| `GET /api/v1/field-memory/{field_id}` | key | no | id sanitized (traversal ⇒ 400) |
| `POST /api/v1/field-memory/ingest-5yr-history` | key | write w/ sourced provider only | **lat/lon/area required** (422 if missing, no default field) |
| `POST /api/v1/simulate/what-if` | key | no | **base crop required**; cut 0–100; heat −5–15; area absent ⇒ per-feddan only, total delta `null`, `area_basis` declared |
| `POST /api/v1/irrigation/optimize` | key | no | θwp<θfc; root ≤3 m; **system or efficiency required** (no drip default) |
| `POST /api/v1/field-intelligence` | key | no | every supplied input range-checked; missing ⇒ `unavailable`, no score |
| `GET /api/v1/xai/rationale/{crop_id}` | key | no | soil id pattern, absent ⇒ `soil_source:not_supplied`; EC 0–30 |
| `POST /api/v1/field-memory/analogues` | key | no | vector exactly 16 finite bounded; `k` 1–50 |
| `POST /api/v1/audit/execute` | key | write | `Idempotency-Key` replay; farm name ≤120; candidates ≤50 ids; polygon bounded |
| `GET /api/v1/audit/latest`, `/runs`, `/runs/{run_id}` | key | no | `limit` 1–100; run id traversal-safe |
| `GET /api/v1/live-data/sources`, `/live-data`, `/live-data/{source}` | key | no | lat/lon query bounds; source allowlist pattern; ≤16 sources |

## Next API routes (`blinkui/src/app/api/**`)

| Route | Auth | Contract |
|---|---|---|
| `POST /api/chat` | session+CSRF, or optional bearer (required if `BLINKFARMS_REQUIRE_AUTH=1`) | 64 KiB body, 4000-char message, 20/min/IP, context whitelist, **fieldId ownership verified**, tool contracts above |
| `GET/POST /api/fields`, `GET/PATCH/DELETE /api/fields/[id]` | session+CSRF (mutations) | owner-scoped, foreign id 404; polygon ≤500 pts, area derived from polygon not trusted |
| `GET/POST /api/plans`, `DELETE /api/plans/[id]` | session+CSRF | owner-scoped; plan ≤512 KiB; field must be owned |
| `GET/POST /api/conversations`, `GET/DELETE /api/conversations/[id]` | session+CSRF | owner-scoped; field must be owned |
| `POST /api/decision` | public, 60/min/IP | strict coords/area/crop-id/planting-date; 18 s engine timeout; declared cache meta |
| `POST /api/simulate` | public, 60/min/IP | strict coords/priorities/what-if bounds; 15 s timeout |
| `GET/POST /api/telemetry` | public, 120/min/IP | strict coords/ids/names; 10 s timeout |
| `GET /api/live-data` | public, 60/min/IP | coords range-checked; source allowlist; 25 s timeout ⇒ 504 vs 502 |
| `GET /api/weather` | public, 60/min/IP | coords required+validated; upstream 4.5 s timeout; provenance in payload |
| `GET /api/gis/layers` | public | layer enum; **missing coords are 400, never 0,0**; upstream timeouts; declared cache |
| `GET /api/tiles/[source]/[z]/[x]/[y]` | public | source enum, bounded z/x/y, scene-id regex; 8 s timeout, image-type allowlist, 2 MiB cap — not an open proxy |
| `POST /api/voice/transcribe` | session/bearer per route | audio size/type bounds in route; Whisper timeout |
| `GET /api/engine-health`, `GET /api/db-status` | public | status only, no credentials/connection strings |
| `POST /api/auth/*` | per route | owned by auth slice; not changed here |

Public compute proxies (`decision/simulate/telemetry/live-data/weather/gis/tiles`)
are intentionally anonymous for the pre-login map/dashboard, bounded by
per-IP rate limits and timeouts; they expose no user data and accept no
field ids. Tightening them to session-only is a product decision, not done
here.

## Declared limits (not proven / not done)

- Rate limits and the audit idempotency cache are per-process in-memory;
  multi-instance deployments need edge/shared enforcement.
- Engine request timeout returns 504 but a sync worker thread may finish in
  the background; the response is honest, the compute is not cancelled.
- Chat context numbers remain client-supplied claims (labelled unverified);
  only `fieldId` ownership is server-verified.
- No idempotency keys on Next create endpoints; double-submit can duplicate
  a field/plan/conversation row.
