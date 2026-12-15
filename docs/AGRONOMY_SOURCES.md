# Agronomy sources & numeric audit (R8 engine)

Every number the engine emits, its source, and the bounds enforced in
`blinkengine/agronomy.py`. Catalog values remain unverified estimates
(`provenance: source=unknown, as_of=null`); this document records what
they were checked against, not a certification.

## References

- Allen, Pereira, Raes & Smith (1998), FAO Irrigation & Drainage Paper 56:
  Penman-Monteith ET0 (Eq. 6), Kc stage curve & Table 12 Kc values,
  TAW = 1000·(θFC−θWP)·Zr, RAW = p·TAW, p adjustment Eq. 62, Ks stress
  coefficient, soil texture hydraulic ranges Table 19, application
  efficiency ranges (drip 0.85–0.95, sprinkler 0.70–0.85, surface
  0.50–0.70).
- Ayers & Westcot, FAO-29: leaching requirement LR = ECw/(5·ECe−ECw).
- Maas & Hoffman salinity threshold/slope (catalog values match the
  published table for wheat 6.0/7.1, maize 1.7/12, barley 8.0/5.0,
  rice 3.0/12, bean 1.0/19, potato 1.7/12, onion 1.2/16, cotton
  7.7/5.2, sugar beet 7.0/5.9 dS/m / %).
- Saxton & Rawls (2006) pedotransfer equations (θ at −33/−1500 kPa from
  sand/clay/OM) — used only as an independent cross-check.
- Stewart / FAO-33: 1−Ya/Ym = Ky·(1−ETa/ETc). Modelled yield loss,
  **not** a failure probability.
- Egyptian feddan = 4200.83 m²; 1 mm/feddan = 4.20083 m³;
  1 mm/ha = 10 m³; 1 feddan = 0.420083 ha. Urea bag 50 kg × 46% N
  = 23 kg N.

## Root cause of the degraded 128.6 mm irrigation depth

Three compounding errors, all fixed at the root:

1. **Incommensurate soil models.** Open-Meteo θ is the state of its own
   land-surface model (own texture/porosity); SoilGrids θFC/θWP are a
   static map's hydraulic limits. In the Delta in December the model θ
   (≈0.20) sits near the SoilGrids wilting point (≈0.16), so REW ≈ 0.22
   and "refill to FC" is huge although nothing measured the field.
2. **Profile extrapolation.** θ is known for 0–81 cm but the deficit was
   multiplied by a 1.2–1.3 m root depth (+48–60% depth invented below
   the known profile).
3. **No physical bound.** Nothing capped depth at RAW (management-
   allowed depletion) or TAW (storage capacity); depth >100 mm was
   emitted as the primary decision with only a footnote.

Fix (`agronomy.assess_soil_water`): depth basis = min(root depth, known
profile depth); single-application depth ≤ RAW ≤ TAW with an explicit
`capped_by_raw` flag and the uncapped refill kept as a labelled
diagnostic; θ below wilting point (depletion > TAW, impossible storage)
is a **severe conflict** → `value=null`, `decision="verify_in_field"`,
urgency word + reason only. Saxton-Rawls limits from SoilGrids texture
cross-check the map limits; disagreement is reported with the refill
range. No silent clipping, no invented fallback soil.

Live evidence 2026-12-15 (before → after, same inputs):
Zagazig-rural clover: 104.8 mm primary → 81.0 mm (= RAW bound with
ETc-adjusted p, flagged, refill diagnostic 94.3 mm, ETc 2.03 mm/day
from planting date). Kafr-rural wheat (25 days after planting, root
growth applied): 132.6 mm class → 78.4 mm refill over the known
profile, decision "plan", ETc 0.92 mm/day. Remaining magnitude rests
on cross-model θ bias and is flagged moderate-conflict/verify. SoilGrids also timed out / returned
null urban pixels at city coordinates — one retry added; nulls stay null.

## Per-number audit

| Number | Source | Bound / honesty rule |
|---|---|---|
| ET0 | Open-Meteo FAO-56 model; NASA POWER delayed fallback | No invented floors (removed Rn ≥ 1 MJ, ET0 ≥ 0.2, VPD ≥ 0.01); latitude/elevation required, no Cairo defaults |
| Kc / ETc | Catalog stage Kc on FAO-56 curve, needs planting date | No stage ⇒ ETc null (season-average Kc would misstate daily demand 2–3×). Known catalog deviations vs FAO Table 12: tomato/onion Kc_ini 0.45 vs 0.6/0.7, banana Kc_ini 0.85 vs 0.5 — catalog is byte-shared with UI, values not edited here |
| TAW/RAW/depletion | FAO-56 from θFC/θWP/Zr/p, p adjusted Eq. 62 | Depth ≤ RAW ≤ TAW; severe conflict ⇒ no depth |
| Irrigation volume | depth × 4.20083 m³/mm/feddan | Exact feddan; gross only with efficiency (assumptions inside FAO ranges) |
| Effective rain | Forecast rain reported, **not** subtracted | Effective fraction unknown; daily-balance heuristic labelled |
| Soil moisture θ | Open-Meteo model layers 0–81 cm | Never extrapolated below 0.81 m; REW is not ESI |
| NDVI/ESI | Caller NDVI only; PT-JPL-inspired | NDVI zero-reflectance raises (was disguised 0.0); instantaneous ETa vs daily ET0 limitation stated |
| Spray window | Hourly forecast | Wind ≤ 4.2 m/s **and gusts ≤ 7.0 m/s** (was: 45 h windows with 8.9 m/s gusts), temp ≤ 34 °C, precip ≤ 0.1 mm/h; declared uncalibrated |
| Yield (rotation) | Catalog potential × stress factors | Was always 0 t/ha (unmapped wp/HI keys) while economics showed real yield; now identical to economics yield, biomass = yield/HI |
| Failure risk | Stewart/FAO-33 yield loss | Renamed basis; invented 1.35×/1.4× multipliers removed |
| Water saving $ | Signed m³ × pumping assumption | Extra water use is now charged (was clamped to free) |
| Fertilizer | Legume credit 50% of fixation (declared) | No P/K dose without soil test; urea conversion exact |
| Economics | Catalog price/cost/yield estimates | Losses stay losses; exact feddan conversion; perennial cost prorates with revenue |
| Soil texture defaults | FAO-56 Table 19 midpoints | Clay WP 0.14→0.22 (old AWC 0.20 unrealistic for Delta clay) |

## API contract changes (UI slice must know)

- `POST /api/v1/telemetry/live` accepts `planting_date` (ISO) /
  `days_after_planting`; with `crop_id` this enables ETc + stage Kc +
  root growth + catalog p for RAW. Without it ETc stays null.
- `recommendations.irrigation.value` may now be **null with
  `urgency` set** under severe soil-source conflict
  (`decision="verify_in_field"`, `missing_reason` explains). New fields:
  `refill_to_fc_mm, taw_mm, raw_mm, depletion_mm, basis_depth_m,
  capped_by_raw, conflict_level, decision, alt_soil_limits`.
- `recommendations.etc` gains `kc, growth_stage, days_after_planting`.
- Telemetry `irrigationPrescription` gains `tawMm, rawMm, refillToFcMm,
  cappedByRaw, conflictLevel, decision`; depth may be null on conflict.
- Rotation seasons gain `modelledYieldLossPercent` +
  `failureRiskBasis`; `failureRiskPercent` now equals Stewart yield
  loss (no multipliers). `yieldActualTonHa`/`yieldBiomassTonHa` are
  real (were 0).
- Optimizer accepts `p_depletion, etc_mm_day, ec_water_ds_m,
  ec_threshold_ds_m`; `prescribed_depth_mm` may be null on conflict.

## R11: uncertainty range + field measurement

The single confident depth is gone. `assess_soil_water` also returns:

- `depth_range_mm {low_mm, high_mm, refill_low_mm, refill_high_mm,
  dose_range_capped_by_bound, drivers[], basis}` — a **declared
  sensitivity range, not a confidence interval**. No measured error
  variances exist for modelled θ or the soil map at a given field, so a
  statistical interval would be invented. Scenarios: soil-limit sources
  (primary vs Saxton-Rawls cross-check when texture is available) ×
  modelled θ shifted by a declared step of ±0.02 m³/m³. Every scenario
  runs the same RAW/TAW bound; severe-conflict scenarios are excluded
  and counted. When every scenario hits the bound the dose range
  collapses to it while the uncapped need (`refill_*`) still varies —
  both are reported so the collapse cannot fake certainty. Root depth,
  Kc/p and efficiency are held fixed and named as excluded drivers.
- `split_application {first_dose_mm, remainder_mm}` when refill exceeds
  the single-dose bound: the remainder is conditional on re-measuring,
  not a scheduled second dose. **No per-method practical maximum** is
  stated (`method_max_mm: null`): without a measured infiltration rate
  a drip/flood cap would be invented.
- `saturation_warning` when effective θ ≥ θFC (or a credited irrigation
  exceeds storage to FC, excess reported as drained/run off).
- `calibration`: `uncalibrated_model` (labelled in the UI where the
  decision shows) unless a dated user field measurement was applied.

Field measurement (`field_measurement` on `POST /api/v1/telemetry/live`:
`theta_m3m3`+`theta_measured_at` and/or
`irrigation_depth_mm`+`irrigation_at`): stored per field in the owner's
field record (`wizard.fieldMeasurements`, owner-scoped row; device-local
owner+field-scoped fallback labelled device-only). Correction method is
declared, not FAO-56 (no probe-vs-model blending formula exists without
error variances): measured θ blends over modelled θ with weight
`0.90 × 0.5^(age_days/3)`, zero past 14 days (labelled stale, unused).
The θ sensitivity step scales by the remaining model share (1−w). A last
irrigation is credited as applied depth minus ETc since (today's ETc,
declared approximation; uncreditable without ETc past one day), capped
at field capacity, and never double-counted when a later θ reading
already reflects it. Impossible values (θ > 0.65 porosity bound,
irrigation > 300 mm, future/undated) are rejected 422/400 at engine,
proxy and storage boundaries — never clipped. A fresh measurement can
resolve a model-vs-map severe conflict; the gate itself is unchanged
(severe ⇒ no primary number, no range, urgency only). Probe/entry error
is unknown and explicitly not inside the range.

Before → after (same inputs, net mm; volume = depth × 4.20083 m³/feddan):

| Case | Before (single) | After: dose + range | Uncapped need range | Split remainder |
|---|---|---|---|---|
| Tanta-like maize sample (θ .20, FC .323, WP .163, p .55, basis .81 m, alt FC .29/WP .19) | 71.3 | 71.3, range 44.5–71.3 (187–300 m³/feddan) | 56.7–115.8 | 28.3 |
| Zagazig clover (documented R8 values) | 66.4 | 66.4 at bound, dose range collapsed | 77.8–110.2 | 27.6 |
| Sandy tomato (θ .085, FC .12, WP .05, z .7 m) | 17.6 | 17.6, range 10.5–17.6 (44–74 m³/feddan) | 10.5–38.5 | 6.9 |
| Tanta-like + measured θ 26% (6 h old) | 71.3 | 58.3, range 29.2–60.8, urgency on_schedule | — | — |

The Tanta magnitude itself is mostly arithmetic, not a bug: AWC ≈ 0.16
× 0.81 m basis × p 0.55 ≈ 71 mm RAW on Delta clay, with refill ≈ 100 mm.
What was wrong was presenting it as one confident number from an
uncalibrated cross-model θ, a catalog root depth for an assumed sample
crop with no planting date, and no way for the farmer's own reading to
correct it. All three are now labelled or correctable; the number is
not cosmetically shrunk.

## Not proven

No field calibration exists: θ, θFC/θWP, Kc, prices and yields are
model/map/catalog estimates. Bounds make numbers physically possible
and internally consistent; they do not make them measured. A soil lab
test + moisture probe + planting date per field is what turns these
into field decisions.

## R14: Delta calibration, Kalman assimilation, verification frame

**No equation in this engine is an invention, and none is claimed as
one.** FAO-56 (Kc curve, TAW/RAW, Eq. 62 p adjustment), Ayers & Westcot
leaching, and Saxton-Rawls pedotransfer remain the governing published
methods. The R14 engineering contribution is local parameterisation
with citable sources, principled measurement assimilation under
declared variances, and an explicit verification frame. Anything not
listed as locally calibrated below is a generic/catalog estimate.

### What is standard / engineering / uncalibrated

| Layer | Status |
|---|---|
| ET0, Kc curve shape, TAW/RAW, p adjustment, leaching, Saxton-Rawls | Standard published methods (FAO-56, FAO-29, Saxton & Rawls 2006) |
| Wheat Kc magnitudes | **Locally measured**: Saffan et al. 2025 (below) |
| Delta clay FC/WP/AWC envelope | **Locally measured** plausibility check, 4 published sites; never overwrites inputs |
| Kalman gain / posterior sigma | Standard scalar Kalman arithmetic; the **variances are declared assumptions**, not measured error statistics |
| Sensitivity range, REW urgency bands, spray thresholds, efficiencies, catalog Kc for all non-wheat crops, stage lengths, root depths, p values | Declared engineering assumptions / catalog estimates, uncalibrated |
| Field truth for any specific farm | **Not established** — no probe, lab test, or yield record exists in this deployment |

### Wheat Kc — North Nile Delta field study

Saffan, Belal, Omar & Mosaad (2025), "Adjusted Crop Coefficient for
Wheat Using Energy Balance Systems in North Nile Delta of Egypt",
*Egyptian Journal of Soil Science* 65(2):1151–1165. Sakha Agricultural
Research Station, 4.2 ha, three seasons (2022/23–2024/25), energy-balance
ETa against FAO Penman-Monteith ET0. Measured wheat Kc: ini 0.43–0.68,
dev 0.75–1.02, mid 0.94–1.11, end 0.40–0.64. The paper finds FAO-56
underestimates ini/end and slightly overestimates mid in the Delta.

Wired in `blinkengine/delta_calibration.py:delta_kc_at_dap` (midpoints
ini 0.555 / mid 1.025 / end 0.52, published range carried in output).
Stage lengths remain catalog estimates (the accessible record does not
publish local phenology lengths) — stated in every output. Before →
after at ET0 = 2.2 mm/day: ini ETc 0.77 → 1.22 mm/day (+59%, catalog
Kc_ini 0.35 understated Delta early wheat), mid ETc 2.53 → 2.26 mm/day
(−11%). **All other crops return no local calibration and are labelled
"not locally calibrated"** — no Egyptian field Kc study was wired for
maize/cotton/berseem/rice/potato in this slice, so none is claimed.

### Delta clay soil-water envelope (plausibility only)

Published constants as reported (%): Kafrelsheikh clay 58.8% FC 40.66 /
WP 21.33 / AWC 19.33 (*Agriculture* 2022, 12, 1164); Sakha clay 50.5%
(0–60 cm mean) FC 40.80 / WP 22.17 / AWC 18.63 (Sakha ARS 2018–2019);
Kafrelsheikh clay 52.67% FC 40.61 / WP 22.21 / AWC 18.39 (*Misr J. Ag.
Eng.* 2014, 31(3):765–780); Itai El Baroud ancient Delta clay ~54%
FC ~32.55 / PWP 16.11 / AWC ~16.44 (*Tishreen Univ. J.* 2008, 30(5)).
Envelope: FC 32.6–40.8%, WP 16.1–22.2%, AWC 16.4–19.3%.

Basis caution: the papers report % without uniformly stating
volumetric vs gravimetric in the accessible text, so values are used
**only** as a reported-% envelope (`soil_limits_plausibility`, ±2 pt
tolerance, clay ≥ 40% fields). Inputs are flagged, never overwritten.
Example: Tanta-like SoilGrids limits (FC 32.3 / WP 16.3 / AWC 16.0%)
sit inside the envelope — the map limits are plausible against Delta
measurements, at the dry end. Sandy limits (12/5%) on a claimed clay
field flag all three quantities.

### Measurement assimilation — scalar Kalman, declared variances

Replaces the R11 ad-hoc weight `0.90·0.5^(age/3)`. Standard scalar
Kalman update: `K = P/(P+R_eff)`, `θ_post = θ_model + K(y−θ_model)`,
`P_post = (1−K)P`, with `R_eff = σ_meas² + (drift·age)²`. Declared
assumptions (not measured errors): σ_model = 0.05, σ_meas = 0.02
default (caller may declare reading accuracy via `theta_sigma_m3m3`,
e.g. lab 0.01 / hand-feel 0.06), drift = 0.015 m³/m³/day. Readings
older than 14 days remain stale and unassimilated.

Gain before → after (R11 weight → Kalman K): fresh 0.90 → 0.86,
1 d 0.71 → 0.80, 3 d 0.45 → 0.51, 6 d 0.225 → 0.227, 14 d 0.035 →
0.053. Posterior sigma: 0.050 prior → 0.019 fresh, → 0.035 at 3 d,
→ 0.049 at 14 d — the uncertainty range now narrows by the update's
own arithmetic. Tanta-like case with measured θ 26% (6 h old): dose
71.3 → 57.9 mm, range 44.5–71.3 → 28.9–60.2 mm (R11 weighting gave
58.3 / 29.2–60.8; the numbers barely move, the justification does).

### Verification frame (arithmetic, not field validation)

`blinkengine/tests/test_delta_engine_r14.py` pins hand-computed
reference cases from the published formulas, with the hand arithmetic
in the test comments: TAW/RAW on Kafrelsheikh clay (TAW 156.6 mm,
p 0.660 via Eq. 62, RAW 103.3 mm, depletion dose 86.3 mm), p
adjustment, leaching LR = 1/29 ≈ 0.0345, Kc curve development
midpoints (catalog 0.75 vs Delta 0.79), Kalman gain/posterior values,
envelope flags, and depth ≤ RAW ≤ TAW across a 108-case grid including
measurements. **This verifies the arithmetic implements the published
formulas; it does not validate predictions against any real field.**
Field validation requires probe/lab/yield records that do not exist
yet, and no accuracy percentage is claimed anywhere.
