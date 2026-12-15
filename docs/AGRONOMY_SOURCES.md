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

## Not proven

No field calibration exists: θ, θFC/θWP, Kc, prices and yields are
model/map/catalog estimates. Bounds make numbers physically possible
and internally consistent; they do not make them measured. A soil lab
test + moisture probe + planting date per field is what turns these
into field decisions.
