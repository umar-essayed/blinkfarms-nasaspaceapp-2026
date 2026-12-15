# مصادر البيانات الحية — ما اشتغل فعلًا وما لم يشتغل

الموديول: `blinkengine/live_data.py` (stdlib فقط). كل مصدر يرجع نفس الغلاف:
`{source, status, data, provenance, error}` حيث status واحدة من
`ok | degraded | no_data | unavailable | not_configured`، وprovenance فيها
`retrieved_at` و`observation_time` و`observation_age_days` و`is_degraded` +
`degraded_reasons` و`cache_hit` و`attempts`. كل طلب: timeout صريح، retry
محدود (محاولتان إضافيتان، للشبكة/429/5xx فقط)، وكاش TTL في الذاكرة لكل مصدر.
فشل مصدر لا يسقط الباقة كلها.

## Endpoints

- `GET /api/v1/live-data/sources` — سجل المصادر وحدودها (يتطلب مصادقة المحرك).
- `GET /api/v1/live-data?lat=&lon=[&sources=a,b]` — الباقة كاملة بالتوازي.
- `GET /api/v1/live-data/{source}?lat=&lon=` — مصدر واحد.
- `POST /api/v1/live-data` `{lat, lon, sources?, polygon_boundary?}` — الباقة
  مع حدود الحقل `[lat, lon]`؛ NDVI للمصدرين القمريين يصبح متوسط عينات
  داخل المضلع (انظر أدناه). الواجهة: `POST /api/live-data` بنفس الجسم.
- الواجهة: `GET /api/live-data?lat=&lon=[&source=]` بروكسي خادمي للمحرك
  (`ENGINE_API_URL` + `ENGINE_API_KEY` خادميًا فقط)؛ بدونهما 503
  `not_configured` صريح.

## جدول المصادر والإثبات الحي

إثبات حي فعلي 2026-12-14 ~21:55 UTC عند نقطة دلتا (30.90, 31.05) عبر
`python3 scripts/live_data_proof.py 30.90 31.05`:

| المصدر | مفتاح؟ | الحالة | الدليل |
|---|---|---|---|
| Open-Meteo forecast | لا | ✅ ok | current 9.8°C، رطوبة تربة نموذجية 0–1cm = 0.13 m³/m³ (طبقات حتى 81cm)، ET0 اليوم 2.01mm، مطر ساعي/يومي. موسوم FORECAST/modeled — نموذج طقس لا قياس حقل |
| NASA POWER daily | لا | ⚠️ degraded | ملاحظة 2026-12-10 (عمر 4 أيام، موسوم DELAYED)، t_air 13.59°C، لكن الإشعاع الشمسي fill فاستُبدل محليًا ومُعلن في degraded_reasons |
| SoilGrids ISRIC | لا | ✅ ok | clay 0–5cm = 34.3%، 0/28 خلية null عند النقطة. تنبيه: `rest.soilgrids.org` ميت (empty reply)؛ الشغال `rest.isric.org`. بكسل حضري (طنطا 30.79,30.99) يرجع null كله → `no_data` صريح بلا ملء |
| Sentinel-2 L2A (Earth Search STAC) | لا | ✅ ok + NDVI فعلي | مشهد `S2C_36RUV_20261213_0_L2A` بتاريخ 2026-12-13، غيوم 0.003%، thumbnail https حقيقي، وNDVI بكسل فعلي = **0.7683** من COG (B04 DN=1161، B08 DN=2229، بعد scale/offset من raster:bands: ‎-0.1‎) عبر TiTiler point read، وSCL مقروء أيضًا |
| Landsat 8/9 C2 L2 (Earth Search STAC) | لا | ⚠️ degraded | مشهد حقيقي `LC09_L2SP_177039_20261212_02_T1` (2026-12-12، غيوم 16.31%) لكن NDVI **غير محسوب**: COGs في bucket requester-pays فـTiTiler العام يرجع 500، والthumbnail ‏s3:// غير قابل للعرض. يُعلن ذلك في degraded_reasons ولا يُخترع رقم |
| MODIS MOD13Q1 NDVI (ORNL DAAC) | لا | ✅ ok | أحدث composite ‏2026-11-01 NDVI=0.4626 (DN 4626 × 0.0001) — لكن العمر **43 يومًا**؛ تأخر النشر حقيقي ومُعلن في provenance |
| SMAP / ECOSTRESS / HLS (Earthdata CMR) | **نعم** `EARTHDATA_BEARER_TOKEN` | ⛔ not_configured | بلا توكن: لا طلب شبكة أصلًا (attempts=0) ولا قيم. بالتوكن: بحث metadata عن granules فقط (`satellite_ingestion.py`)؛ التنزيل/QA/استخراج البكسل غير منفذ بعد |

## حدود صريحة

- NDVI (جولة 11): مع مضلع حقل = متوسط عينات شبكية داخل المضلع (≤25 عينة،
  كل عينة بكسل COG حقيقي، حجب SCL للسحاب/الماء/الظل في Sentinel-2)، ويُعلن
  `ndvi_detail.basis=polygon_mean` مع `samples_valid/requested` و`coverage_pct`
  وmean/median/std وتاريخ المشهد وغيومه. هو **متوسط عينات لا zonal statistics
  كاملة على الراستر**. أقل من 3 عينات صالحة → قيمة نقطة المركز موسومة
  `basis=point_fallback` مع سبب degraded صريح («NOT a field mean»)، وبدون
  مضلع `basis=point`. Landsat بلا حجب SCL (QA غير منفذ) فيُعلن ذلك.
  انعكاس سالب بعد offset ‏-0.1 → العينة/النقطة لا تُنشر ويُعلن السبب.
- إثبات حي جولة 11 (2026-12-15) مضلع ~700×700م غرب طنطا حول (30.79, 31.00):
  مشهد 2026-12-13 غيوم 0.005%، متوسط مضلع NDVI=0.1053 (وسيط 0.0887،
  انحراف 0.0695) مقابل نقطة مركز 0.0653 — النقطة وحدها كانت تُخفي التباين.
- ESI (جولة 11): PT-JPL يستهلك NDVI القمري نفسه (مضلع/نقطة موسومة) داخل
  `POST /api/v1/telemetry/live` مع `polygon_boundary` اختياري؛ جلب المشهد
  بالتوازي مع حزمة الطقس/التربة بمهلة معلنة 14 ثانية، وفشله يُسقط ESI وحده
  بسبب مكتوب. حدود معلنة غير معايرة: عمر مشهد >20 يومًا أو NDVI خارج
  (0, 0.95] أو ليل (إشعاع ≤20 W/m²) → ESI غير متاح بسبب؛ 11–20 يومًا degraded
  موسوم. التأثير الوحيد على القرار: ESI شديد (<0.40) من NDVI مضلع طازج
  (≤10 أيام، تغطية ≥50%) يرفع الاستعجال درجة واحدة
  `on_schedule → plan_irrigation` فقط — لا يرفع لـ`irrigate_soon`، لا يخفض،
  ولا يغيّر العمق بالمم. الحقول: `recommendations.esi.{ndvi_used, ndvi_basis,
  ndvi_scene_datetime, ndvi_age_days, ndvi_coverage_pct, interpretation,
  decision_effect}` و`irrigation.urgency_escalated_by_esi` و`ndvi_source`.
- TiTiler الافتراضي `titiler.xyz` ديمو عام بلا SLA؛ للإنتاج اضبط
  `TITILER_BASE` على استضافة خاصة. فشله = مشهد حقيقي + `ndvi=null` + سبب.
- Open-Meteo soil moisture نموذج سطح أرض، وSoilGrids خريطة مُنمذجة ثابتة
  250m (إصدار 2020) — لا أي منهما قياس معملي/حساس في الحقل.
- NASA POWER وMODIS متأخران بنيويًا (أيام/أسابيع)؛ العمر محسوب ومعروض دائمًا.

## اختبارات

`blinkengine/tests/test_live_data.py` — اختبارات عقد بشبكة mock: parsing
كل مصدر، حساب NDVI مع scale/offset، فشل TiTiler يبقي المشهد وNDVI=null،
fill/null handling، retry محدود وعدم retry على 4xx، كاش، عزل فشل مصدر في
الباقة، وEarthdata بلا توكن بلا أي طلب شبكة.
`blinkengine/tests/test_ndvi_polygon_esi_r11.py` — 28 اختبارًا: متوسط مضلع
بعينات معلومة (mean/median/std/coverage)، حجب SCL، fallback موسوم عند
حجب/فشل/مضلع صغير، مضلع خارج أي مشهد، مضلعات فاسدة مرفوضة، حدود ESI
(قديم/متطرف/مفقود/ليل ضمن العقود) والتصعيد الواحد وحدوده، وتوصيل API.
