# عقد البيانات الحية — BlinkFarms (محرك × live-data)

هذا هو عقد الدمج بين شريحة المحرك وشريحة live-data. أي شريحة تعرض أو
تستهلك هذه البيانات تلتزم به حرفيًا؛ تغيير شكل أي حقل تغييرٌ كاسر.

## المصادر (بلا مفاتيح)

| المصدر | ماذا يعطي | data_state | ملحوظة صدق |
|---|---|---|---|
| Open-Meteo forecast API | حرارة/رطوبة/رياح/إشعاع حالية (nowcast نموذج)، رطوبة تربة نموذجية 0–81cm بطبقات، ET0 FAO-56 يومي، توقعات ساعية/يومية، ماضي 7 أيام | `FORECAST` (الماضي `HISTORICAL`) | مخرجات نموذج شبكي، ليست محطة طقس ولا حساس حقل. لا تُوسم `LIVE` أبدًا |
| ISRIC SoilGrids 2.0 | قوام/كربون عضوي/pH/كثافة + wv0033≈سعة حقلية وwv1500≈نقطة ذبول (0–60cm مرجّح بالعمق) | `ESTIMATED`، `observation_time=null` | خريطة تربة ثابتة 250m، ليست تحليل معمل للحقل |
| NASA POWER daily | طقس يومي + ET0/إشعاع صافٍ محسوب FAO-56 | `DELAYED` أو `DEGRADED` عند استبدال قيم | متأخر أيامًا؛ يُعرض عمر الرصد دائمًا |

NDVI قمري حقيقي (جولة 11): `live_data.fetch_stac_scene(..., polygon=)` —
مع مضلع حقل `[lat, lon]` متوسط عينات شبكية ≤25 داخل المضلع محجوبة SCL مع
`samples_valid/requested` و`coverage_pct` وmean/median/std وتاريخ المشهد
وغيومه في `data.ndvi_detail{basis, point_ndvi, polygon{...}}`؛
`basis ∈ polygon_mean | point | point_fallback | none` والـfallback موسوم
دائمًا لا يُسمى متوسط حقل. لا كانوبي/SMAP/ECOSTRESS/HLS.

## وحدة العقد: سجل المدخل (input record)

كل مدخل في `inputs{}` له الحقول التالية دائمًا (انظر `live_inputs.make_input`):

```json
{
  "name": "et0_today_mm_day", "value": 1.97, "unit": "mm/day",
  "source_name": "Open-Meteo", "source_product": "...", "source_url": "...",
  "data_state": "FORECAST", "quality_status": "modeled_derived",
  "observation_time": "2026-12-14", "retrieved_at": "2026-12-14T21:45:00+00:00",
  "is_degraded": false, "degraded_reasons": [], "missing_reason": null,
  "spatial_resolution": "...", "temporal_resolution": "...",
  "processing_method": "...", "limitations": "..."
}
```

قواعد:
- `value=null` ⇒ `data_state=UNAVAILABLE` و`missing_reason` غير فارغ. لا بديل صامت.
- قيمة مستبدلة/ناقصة جزئيًا ⇒ `is_degraded=true` وسبب مكتوب.
- قيم مستحيلة/خارج نطاق معقول ⇒ null، لا قصّ (clamp) صامت.
- أسماء المداخل ثابتة: `t_air_c, rh_pct, wind_speed_10m_ms, precip_current_mm,
  shortwave_radiation_wm2, theta_{0_1,1_3,3_9,9_27,27_81}cm_m3m3,
  theta_root_0_81_m3m3, theta_root_7d_ago_m3m3, precip_forecast_next_24h_mm,
  et0_today_mm_day, et0_tomorrow_mm_day, t_max_today_c, t_min_today_c,
  soil_{clay,sand,silt}_pct, soil_soc_g_kg, soil_ph, soil_bulk_density_kg_dm3,
  theta_fc_soilgrids_m3m3, theta_wp_soilgrids_m3m3,
  nasa_{t_air_c,rh_pct,wind_speed_2m_ms,precip_mm,et0_mm_day,r_net_wm2}`.

## الحزمة (bundle) — `live_inputs.collect_live_inputs(lat, lon, ...)`

`{coordinates, retrieved_at, inputs{}, hourly[], daily[], grid,
soil_profile, nasa_observation{observation_date, observation_age_days,
substituted_fields}, source_status{open_meteo|soilgrids|nasa_power:
{status: ok|degraded|unavailable|not_requested, from_cache, error}}}`

كل مصدر يفشل مستقلًا إلى nulls+سبب؛ لا يرفع استثناء إلا لإحداثيات مستحيلة.
`hourly[]`: `{time, t_air_c, rh_pct, wind_speed_10m_ms, wind_gusts_10m_ms,
precip_mm, shortwave_radiation_wm2, theta_root_0_81_m3m3}` (ماضٍ 7 أيام +
توقع 3 أيام، UTC). `daily[]`: `{date, t_max_c, t_min_c, precip_sum_mm,
et0_mm_day, wind_max_ms}`.
الحقن للاختبار: `fetch_json(url, timeout)->dict` و`nasa_fetcher(lat, lon)`.

## التوصيات — `live_engine.compute_live_recommendations(bundle, params)`

`POST /api/v1/telemetry/live` (مصادقة المحرك نفسها) يلفّ الاثنين.
params اختيارية: `ndvi, ndvi_meta{basis, scene_datetime, age_days,
coverage_pct, samples_valid, source}, ndvi_unavailable_reason, kc, z_r_m,
irrigation_efficiency, area_feddan, esi_prior_7d, gdd_accum, gdd_maturity,
t_opt_c, field_measurement` (+ `crop_id` لعمق جذر افتراضي معلن). `POST /api/v1/telemetry/live`
يقبل `polygon_boundary` ويجلب NDVI القمري بنفسه بالتوازي (مهلة 14 ثانية)
ما لم يرسل المستدعي `ndvi`؛ الرد يحمل `ndvi_source`. كل توصية: `{value|null, unit, status: ok|degraded|unavailable,
inputs_used[], assumptions[], limitations[], missing_reason, ...}`

| التوصية | المعادلة/المصدر | متى null |
|---|---|---|
| `et0` | Open-Meteo FAO-56 اليوم؛ بديل NASA المتأخر موسوم في `alternative_delayed` | غياب المصدرين |
| `etc` | `kc × et0` | بلا Kc مرحلة حالية من المستدعي |
| `soil_water_status_rew` | `(θ−θwp)/(θfc−θwp)` — θ نموذجية وحدود SoilGrids؛ **ليس ESI** | غياب أيٍّ منها |
| `irrigation` | عمق صافٍ لملء الجذور للسعة الحقلية؛ إجمالي فقط بكفاءة مُدخلة؛ مطر التوقع يُعرض ولا يُخصم | بلا θ/θfc/عمق جذر |
| `esi` | PT-JPL بـ NDVI قمري (مضلع/نقطة موسومة) أو مستدعي + مداخل حية؛ Rnet≈(1−albedo)·SW معلن؛ حقول `ndvi_used/basis/age/coverage/interpretation/decision_effect` | بلا NDVI، عمر مشهد >20 يومًا، NDVI خارج (0,0.95]، أو ليل/إشعاع ≤20 W/m² |
| `spray` | نوافذ 48 ساعة من التوقع الساعي (رياح≤4.2، حرارة≤34، مطر≤0.1مم/س) | بلا توقع ساعي |
| `vpd` | من حرارة/رطوبة النموذج الحالية | غيابهما |

تأثير ESI الوحيد على القرار (معلن غير معاير): ESI<0.40 من NDVI مضلع طازج
(≤10 أيام، تغطية ≥50%) يرفع `irrigation.urgency` درجة واحدة
`on_schedule → plan_irrigation` مع `urgency_escalated_by_esi=true`؛ لا
تصعيد لـ`irrigate_soon`، لا تخفيض، لا تغيير عمق.
تنبيهات `alerts[]`: `flash_drought_esi` (فقط بـ ESI حالي وسابق حقيقي وGDD؛
عتبة −0.15 غير معايرة)، `soil_moisture_depletion_7d` (ΔREW نموذجي، ليس ESI
ولا lead time)، `heat_forecast_3d` (≥38° معلنة)، `heavy_rain_forecast_24h`
(≥10مم معلنة). كل تنبيه: `{id, active: bool|null, value, unit, threshold,
status, limitations, missing_reason}`.

## حدود معلنة لكل مستهلك (واجهة/شات)

1. لا رقم بلا مصدره ووقته وحالته من سجله؛ `degraded/unavailable` تظهر للمستخدم.
2. REW وESI وعمق الري تقديرات نموذج/خريطة غير معايرة ميدانيًا؛ لا «قياس» ولا «قمر».
3. عتبات الرش/الحرارة/المطر/الهبوط heuristics معلنة غير معايرة؛ ملصق المبيد
   ومرحلة المحصول يحكمان فعليًا.
4. خلط θ النموذجية بحدود SoilGrids قد يتعارض (θ خارج [θwp, θfc])؛ الحالة
   تتحول degraded مع سبب، والقيمة الخام غير المقصوصة في `rew_raw_unclipped`.

## R11: مجال عدم اليقين والقياس الميداني

`recommendations.irrigation` تحمل أيضًا: `depth_range_mm` (مجال حساسية
معلن — خطوة θ نموذجية ±0.02 × مصدرا حدود التربة — **مش فترة ثقة**؛
ومعه `refill_low/high_mm` للاحتياج الكلي غير المحكوم)،
`volume_range_per_feddan_m3`/`volume_range_total_m3`،
`split_application` (باقي فوق حد الجرعة الواحدة، مشروط بإعادة القياس)،
`saturation_warning`، و`calibration`
(`uncalibrated_model` | `field_measurement_applied` |
`field_measurement_stale`) مع `field_measurement` (العمر/الوزن/الوسم).
تعارض شديد = لا رقم أساسي ولا مجال.

`field_measurement` اختياري: `{theta_m3m3, theta_measured_at,
irrigation_depth_mm, irrigation_at}` — كل قيمة بتاريخها. قيم مستحيلة
(θ>0.65، ري>300مم، مستقبل/بلا تاريخ) = 422. الوزن معلن:
`0.90×0.5^(العمر/3 أيام)` وصفر بعد 14 يوم (قديم موسوم غير مستخدم).
القياس يُخزن بذاكرة الحقل owner-scoped (`wizard.fieldMeasurements`)
ومفتاح كاش القرار يحمل بصمته فلا يتسرب قرار مصحح لمستخدم آخر.
التفاصيل والأرقام: `docs/AGRONOMY_SOURCES.md` قسم R11.
