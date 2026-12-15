# دليل التشغيل والنشر

## الحقيقة أولًا

- يوجد تجهيز نشر (`render.yaml` للمحرك، `blinkui/vercel.json`، وخطوات
  كاملة في [DEPLOYMENT.md](DEPLOYMENT.md)) وCI للاختبارات/البناء، لكن
  لا Docker ولا أتمتة نشر ولا نشر حي مثبت بالمفاتيح الحقيقية بعد. النشر عملية يدوية
  يجب التحقق منها خطوة بخطوة، لا زرًا واحدًا.
- «المحرك رد على `/health`» يثبت أن العملية تعمل فقط. لا يثبت أن أي رقم
  قياس قمري، ولا أن المصادقة آمنة، ولا أن الأسعار رسمية.
  حدود الإثبات الكاملة في [PROOF_LIMITS.md](PROOF_LIMITS.md).
- المتطلبات: Python ‏3.11–3.12، Node ‏>=20 (مثبت في `engines`)، واتصال
  إنترنت لمصادر البيانات الحية.

## التشغيل المحلي — الترتيب: المحرك ثم الواجهة

### 1) المحرك (blinkengine، المنفذ 8000)

```bash
python3 -m venv .venv && source .venv/bin/activate
pip install -r blinkengine/requirements.txt
cd blinkengine
HOST=127.0.0.1 PORT=8000 python3 run_engine.py
```

الافتراضيات آمنة حاليًا: `ENV=production` (بلا reload)،
`HOST=127.0.0.1`، و`ALLOW_ANONYMOUS=false`. و`run_engine.py` بيرفض
الإقلاع على bind غير محلي من غير `ENGINE_API_KEY` قوي و
`ALLOW_ANONYMOUS=false`. لأي تعرض شبكي اضبط كمان `ALLOWED_ORIGINS`
بأصول الواجهة الدقيقة فقط.
- بلا `SUPABASE_URL/SUPABASE_KEY` يعمل بوضع محلي؛ وبلا
  `EARTHDATA_BEARER_TOKEN` مصادر Earthdata غير مهيأة. أي رد يخالف ذلك
  (ادعاء SMAP/ECOSTRESS حي) عطل يجب الإبلاغ عنه، لا ميزة.

فحوصات صحة:

```bash
curl -s http://127.0.0.1:8000/api/v1/health
curl -s http://127.0.0.1:8000/api/v1/auth/verify   # فحص شبكي فعلي لـNASA POWER/Earthdata
curl -s -X POST http://127.0.0.1:8000/api/v1/telemetry \
  -H 'Content-Type: application/json' \
  -d '{"lat": 30.85, "lon": 31.05, "lang": "ar"}'
```

عند قراءة رد telemetry افحص حقول المصدر (provenance) وتاريخ الرصد:
NASA POWER بيانات يومية متأخرة أيامًا، فأي وصف «لحظي/Live» لرقم منها خطأ.
وإن غابت حقول المصدر فالرد «غير موثّق المصدر» مهما بدت أرقامه معقولة.

### 2) الواجهة (blinkui، المنفذ 3000)

```bash
cd blinkui
npm ci            # من package-lock.json — لا npm install العشوائي
# اضبط blinkui/.env.local (غير متتبع) حسب ENVIRONMENT.md، وأهمه:
#   PYTHON_ENGINE_URL=http://127.0.0.1:8000
#   ENGINE_API_KEY=<نفس مفتاح المحرك>
npm run dev       # تطوير
# أو للإنتاج المحلي: npm run build && npm run start
```

- تسجيل الدخول بالبريد/كلمة المرور مدمج ويعمل بلا أي حساب خارجي:
  بلا `DATABASE_URL` تُستخدم قاعدة SQLite محلية (`blinkui/data/`)،
  ومع `DATABASE_URL` لـNeon/Postgres تعمل نفس الشيفرة على Postgres
  (migrations تلقائية). Supabase/Google خياران إضافيان لا شرطان.
  تحقق من الخلفية الحية: `curl -s http://127.0.0.1:3000/api/db-status`.
- بلا `GROQ_API_KEY` الشات بيشتغل حتميًا من بيانات الحقل الحقيقية
  («غير متاح» عند غيابها)، وتفريغ الصوت Whisper بيرجع 503 صريح.
  لا رد مخترع في الحالتين.
- تغيير أي `NEXT_PUBLIC_*` يتطلب إعادة بناء.

### 3) سطح المكتب (desktop_visualizer، اختياري)

مفتش مرجعي محلي فقط: يعرض المعادلات والمصادر المرشحة مع حالة إدخالها
الحقيقية، ويرجع رد المحرك حرفيًا أو «غير متاح» بلا أرقام. لا محاكاة،
ولا حزمة GUI داخل الريبو (الصفحة الرئيسية صفحة حالة تشرح نقاط JSON).

```bash
python3 blinkui/desktop_visualizer/run_pipeline_visualizer.py --headless-test
python3 blinkui/desktop_visualizer/run_pipeline_visualizer.py --port 8765
# ثم افتح http://127.0.0.1:8765/  (يربط localhost فقط)
```

نجاح `--headless-test` يثبت سلامة بنية الرسم وصدق حالات «غير متاح/رفض
المحاكاة» فقط؛ لا يثبت دقة زراعية ولا إدخال أقمار.

### 4) الاختبارات

```bash
python3 -m pytest blinkengine/tests -q
# فلو الحساب كاملًا ضد خادم واجهة شغال (تسجيل→أونبوردنج→حقل→داشبورد→خطة→شات→عزل مالك):
cd blinkui && BASE_URL=http://127.0.0.1:3000 npm run test:flow
```

انتبه: بعض الاختبارات القديمة دائرية أو تلوث القرص/الحالة (بند التدقيق
في قسم الاختبارات)؛ النجاح وحده ليس إثبات صحة علمية. مصفوفة إعادة
التدقيق عند شريحة الاختبارات.

## النشر (يدوي، بالترتيب)

1. **قبل أي نشر**: أنجز تدوير الأسرار المكشوفة في
   [OWNER_ACTIONS.md](OWNER_ACTIONS.md). النشر بمفتاح مكشوف يبقيه مكشوفًا.
2. **قاعدة البيانات**: اضبط `DATABASE_URL` على سلسلة Neon المجمّعة (pooled) في مخزن أسرار المضيف — الـmigrations تعمل تلقائيًا عند أول طلب، وتأكد من `/api/db-status` أنه يرجع `postgres`. (إن استخدمت Supabase إضافيًا: لا تطبق `supabase_schema.sql`
   ولا البذرة كما هي قبل دمج إصلاحات RLS/عزل المالك والتحقق منها على
   مشروع تجريبي؛ المخطط الحالي يمنح أي مستخدم موثّق وصولًا واسعًا.
3. **المحرك أولًا** على مضيف يدعم Python، بـHTTPS، ومتغيراته في مخزن
   أسرار المزود: `ENV=production`، `ALLOW_ANONYMOUS=false`،
   `ENGINE_API_KEY`، `ALLOWED_ORIGINS` الدقيقة، ومفاتيح NASA/Earthdata/
   Supabase عند الحاجة فقط.
4. **تحقق من المحرك المنشور**: `/api/v1/health` ثم `/api/v1/auth/verify`
   ثم telemetry بنقطة معروفة، وافحص المصدر وتاريخ الرصد في الرد.
   جرّب أيضًا طلبًا بلا مفتاح: يجب أن يُرفض حيث الحماية مطلوبة.
5. **الواجهة ثانيًا**: اضبط `PYTHON_ENGINE_URL` على عنوان المحرك
   المنشور و`ENGINE_API_KEY` بنفس قيمة المحرك و`DATABASE_URL` و
   `APP_BASE_URL` (و`GROQ_API_KEY` اختياريًا)، كلها خادمية. المتصفح
   لا يكلم المحرك مباشرة فلا تضبط `NEXT_PUBLIC_PYTHON_ENGINE_URL`.
   التفاصيل وحدود الخطط المجانية في [DEPLOYMENT.md](DEPLOYMENT.md).
6. **تحقق من الطرف للطرف**: تسجيل دخول حقيقي، إنشاء حقل، داشبورد يعرض
   مصدر كل رقم وتاريخه، شات بلا مفتاح Groq يرد حتميًا من بيانات الحقل، وحالة «غير متاح»
   عند إيقاف المحرك بدل أرقام بديلة صامتة.
7. **التراجع**: احتفظ بالنشر السابق قابلًا للاستعادة في المزود، وسجّل
   commit كل نشر. لا يوجد في الريبو أتمتة تراجع.

ما لا يثبته إتمام هذه الخطوات: دقة زراعية ميدانية، أسعار رسمية، أو
إدخال SMAP/ECOSTRESS/HLS — كلها تحتاج ما في OWNER_ACTIONS وPROOF_LIMITS.
