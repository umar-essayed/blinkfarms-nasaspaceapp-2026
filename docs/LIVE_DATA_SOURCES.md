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

- NDVI من بكسل واحد عند النقطة، لا متوسط مضلع حقل. انعكاس سالب بعد offset
  ‏-0.1 (أثر معروف فوق أهداف داكنة) → NDVI لا يُنشر ويُعلن السبب بالأرقام.
- TiTiler الافتراضي `titiler.xyz` ديمو عام بلا SLA؛ للإنتاج اضبط
  `TITILER_BASE` على استضافة خاصة. فشله = مشهد حقيقي + `ndvi=null` + سبب.
- Open-Meteo soil moisture نموذج سطح أرض، وSoilGrids خريطة مُنمذجة ثابتة
  250m (إصدار 2020) — لا أي منهما قياس معملي/حساس في الحقل.
- NASA POWER وMODIS متأخران بنيويًا (أيام/أسابيع)؛ العمر محسوب ومعروض دائمًا.

## اختبارات

`blinkengine/tests/test_live_data.py` — 10 اختبارات عقد بشبكة mock: parsing
كل مصدر، حساب NDVI مع scale/offset، فشل TiTiler يبقي المشهد وNDVI=null،
fill/null handling، retry محدود وعدم retry على 4xx، كاش، عزل فشل مصدر في
الباقة، وEarthdata بلا توكن بلا أي طلب شبكة.
