# BlinkFarms

BlinkFarms is an early-stage decision-support prototype for Egyptian field
planning: delayed NASA POWER weather, a crop-rotation planner over an
unverified-estimate catalog, and a bilingual advisory chat. It was built for
the NASA Space Apps Challenge 2026. It is **not** a live satellite monitoring
system, not autonomous, and not field-validated.

## What is real today

- **NASA POWER daily weather** (delayed by several days, coarse grid), shown
  with observation date, age, and degraded/substituted-field flags.
- **Rotation planning** over a 48-crop catalog whose prices, costs, yields,
  and variety names are **unverified estimates** (`as_of: null`,
  `official: false`), editable by the operator. TOPSIS ranks evaluated
  alternatives; it does not prove optimality.
- **Equations** (FAO-56-style ET, NDVI/SAVI, GDD, TOPSIS) that compute only
  from supplied inputs. Missing inputs return `null` / "unavailable" with a
  reason instead of invented values.
- **Accounts + persistence**: email/password auth (scrypt hashes, DB-backed
  sessions, CSRF, rate limits) with per-owner fields, rotation plans, and
  chat conversations. One variable — `DATABASE_URL` — selects Neon/Postgres
  in production; unset, a local SQLite database runs the full app with no
  external account. Google/Supabase sign-in are optional extras, verified
  server-side and exchanged for the same session. `GET /api/db-status`
  reports the live backend; `npm run test:flow` in `blinkui/` proves the
  register→onboarding→field→dashboard→plan→chat flow against a running server.
- **Chat/voice advisor** that uses real field context when provided and says
  "unavailable" otherwise. Without `GROQ_API_KEY` chat runs deterministic
  rules+tools over the same field data; Whisper is explicitly unavailable
  (no invented transcript). With the key, Groq replies pass a numeric-
  traceability guard or fall back to deterministic mode. Internal guidance
  tables are labelled estimates,
  not official ministry guidance.

## What is not implemented or not proven

- No SMAP, ECOSTRESS, MODIS, Sentinel, Landsat/HLS, GPM, GRACE, SoilGrids, or
  SRTM ingestion. A configurable Earthdata/CMR structure exists
  (`blinkengine/satellite_ingestion.py`); without a token it reports
  `not_configured`, and even with one it does not yet download or extract
  values.
- No proven early-warning lead time. The "14 days" figure came from
  hand-written synthetic slopes and is an artifact, not a capability.
- No ground-truth validation. The R² figure came from 14 hand-written
  illustrative rows (bias in every row); it is labelled synthetic/unproven.
- No official ARC/Ministry certification, prices, or cultivar registry.
  Variety names in the catalog are unverified examples.
- No proven water savings or profit increases. Economics are estimates with
  disclosed exclusions (rent, transport, storage, finance, irrigation
  depreciation) and can show losses.
- Field history is unavailable until a real, sourced history provider is
  configured. Sample fields on the map are illustrative, not official
  boundaries; map imagery is Esri World Imagery with unknown capture date.

See `docs/PROOF_LIMITS.md` for the full proven/unproven split and
`docs/OWNER_ACTIONS.md` for what the owner must supply (key rotation,
Earthdata/Supabase/Groq/Google accounts, field data, official prices).

## Layout

- `blinkengine/` — FastAPI engine (weather, telemetry contract, rotation,
  economics, field memory). Anonymous access is off by default; set
  `ENGINE_API_KEY`, or `ALLOW_ANONYMOUS=true` for local development only.
- `blinkui/` — Next.js UI (mobile-first, Arabic RTL default).
- `docs/` — runbook, environment reference, proof limits, owner actions.
- `scripts/` — demo/mockup capture scripts. Anything they seed is labelled
  demo content, never real user data or measured results.

## Run locally

See `docs/RUNBOOK.md`. In short: start the engine, then the UI, with
environment variables from `docs/ENVIRONMENT.md`. Features without keys
(Supabase, Groq, Google, Earthdata) degrade to explicit "not configured"
states instead of fake success.

## Tests

```bash
python -m pytest blinkengine/tests -q
```

Contract tests assert honesty properties (no unproven marketing claims, no
literal keys, unknown crops error instead of silently becoming wheat,
anonymous writes rejected, impossible coordinates rejected). Passing tests
prove code contracts, not agricultural accuracy.
