// ==============================================================================
// BlinkFarms — Farmer AI Conversational Engine (offline/template replies)
// Honesty contract: these replies only restate values passed in by the caller
// (telemetry / strategy objects). They do not claim live NASA observation,
// fixed lead times, fixed risk percentages, or measured hardpan depth.
// Missing/non-finite inputs produce an explicit "unavailable" reply.
// ==============================================================================

import { ChatMessage, FlashDroughtTelemetry, RotationStrategy, FieldMemoryState, Language } from './types';

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function unavailable(lang: Language, whatAr: string, whatEn: string): ChatMessage {
  return {
    id: `reply_${Date.now()}`,
    sender: 'assistant',
    timestamp: lang === 'ar' ? 'الآن' : 'Now',
    text:
      lang === 'ar'
        ? `غير متاح حاليًا: ${whatAr}. لن أخترع رقمًا بديلًا — حدّد حقلًا وانتظر وصول بياناته أولًا.`
        : `Currently unavailable: ${whatEn}. I won't invent a substitute number — select a field and wait for its data first.`,
    suggestedAction: {
      actionType: 'show_alert',
      labelAr: 'فحص حالة الحقل',
      labelEn: 'Check field status',
    },
  };
}

export function getInitialBotGreeting(lang: Language, fieldName: string): ChatMessage {
  const fieldPart = fieldName?.trim()
    ? lang === 'ar'
      ? ` عن حقل (${fieldName})`
      : ` about your field (${fieldName})`
    : '';
  return {
    id: `greeting_${lang}`,
    sender: 'assistant',
    timestamp: lang === 'ar' ? 'الآن' : 'Now',
    text:
      lang === 'ar'
        ? `أهلاً بك! أنا مساعدك الزراعي في **BlinkFarms**. أقدر أساعدك${fieldPart} بناءً على البيانات المتاحة فعليًا عن الحقل، وأي بيانات غير متاحة هقولك صراحة إنها غير متاحة بدل ما أخمنها. اسألني عن الري، أو المحصول المناسب، أو حالة التربة.`
        : `Hello! I am your **BlinkFarms** agricultural assistant. I can help${fieldPart} based on data actually available for the field, and anything unavailable I will say so plainly instead of guessing. Ask me about irrigation, crop choice, or soil condition.`,
    suggestedAction: {
      actionType: 'show_alert',
      labelAr: 'فحص حالة الحقل',
      labelEn: 'Check field status',
    },
  };
}

export function generateFarmerResponse(
  userQuery: string,
  lang: Language,
  telemetry: FlashDroughtTelemetry | null | undefined,
  memory: FieldMemoryState | null | undefined,
  bestStrategy: RotationStrategy | null | undefined
): ChatMessage {
  const q = (userQuery || '').toLowerCase();
  const timestamp = lang === 'ar' ? 'الآن' : 'Now';

  // Irrigation / thirst — only from caller-provided telemetry values.
  if (/أروي|اخضر|أخضر|عطش|irrigate|green|thirst/.test(q)) {
    if (!telemetry || !finite(telemetry.canopyTempAnomalyC) || !finite(telemetry.prescribedIrrigationMm)) {
      return unavailable(lang, 'بيانات عطش/ري هذا الحقل', 'thirst/irrigation data for this field');
    }
    const anomaly = telemetry.canopyTempAnomalyC;
    const dose = telemetry.prescribedIrrigationMm;
    return {
      id: `reply_${Date.now()}`,
      sender: 'assistant',
      timestamp,
      text:
        lang === 'ar'
          ? `حسب بيانات الحقل الممررة إليّ: فرق حرارة الغطاء النباتي عن المرجع **${anomaly > 0 ? '+' : ''}${anomaly}°C**، وجرعة الري المحسوبة **${dose} ملم**. دي قيم محسوبة من نموذج/بيانات الحقل المتاحة، مش قياسًا مباشرًا من حساس في أرضك، فاعتبرها تقديرًا للاسترشاد وقارنها بحالة التربة فعليًا قبل الري.`
          : `From the field data passed to me: canopy temperature anomaly is **${anomaly > 0 ? '+' : ''}${anomaly}°C** and the computed irrigation dose is **${dose} mm**. These are model/data-derived estimates, not a direct sensor measurement in your soil — treat them as guidance and check actual soil condition before irrigating.`,
      suggestedAction: {
        actionType: 'irrigate_now',
        labelAr: 'مراجعة كمية الري المقترحة',
        labelEn: 'Review suggested irrigation',
      },
    };
  }

  // Rotation — only from caller-provided strategy.
  if (/دورة|ازرع|محصول|rotation|plant|next year|crop/.test(q)) {
    const crops = (bestStrategy?.years || [])
      .map((y: any) => y?.crop || y?.seasons?.[0]?.crop)
      .filter(Boolean);
    if (!bestStrategy || crops.length === 0) {
      return unavailable(lang, 'خطة دورة زراعية محسوبة لهذا الحقل', 'a computed rotation plan for this field');
    }
    const names = crops.map((c: any) => (lang === 'ar' ? c.nameAr : c.nameEn)).filter(Boolean).join(' ← ');
    const waterSaved = finite(bestStrategy.totalWaterSavedPercent)
      ? lang === 'ar'
        ? `\n• توفير مياه تقديري حسب النموذج: **${bestStrategy.totalWaterSavedPercent}%** (تقدير، ليس وعدًا).`
        : `\n• Model-estimated water saving: **${bestStrategy.totalWaterSavedPercent}%** (an estimate, not a promise).`
      : '';
    const nitrogen = finite(bestStrategy.totalNitrogenAddedKgHa)
      ? lang === 'ar'
        ? `\n• نيتروجين حيوي تقديري من البقوليات: **${bestStrategy.totalNitrogenAddedKgHa} كجم/هكتار**.`
        : `\n• Estimated biological nitrogen from legumes: **${bestStrategy.totalNitrogenAddedKgHa} kg/ha**.`
      : '';
    return {
      id: `reply_${Date.now()}`,
      sender: 'assistant',
      timestamp,
      text:
        lang === 'ar'
          ? `الدورة المحسوبة لهذا الحقل: **(${names})**.${waterSaved}${nitrogen}`
          : `Computed rotation for this field: **(${names})**.${waterSaved}${nitrogen}`,
      suggestedAction: {
        actionType: 'view_rotations',
        labelAr: 'عرض مقارنة الدورات',
        labelEn: 'Compare rotations',
      },
    };
  }

  // Soil / hardpan — only what user answers recorded; no measured depth claim.
  if (/تربة|ملوحة|صماء|soil|salinity|hardpan|compaction/.test(q)) {
    if (!memory || typeof memory.hardpanDetected !== 'boolean') {
      return unavailable(lang, 'حالة باطن التربة المسجلة', 'recorded subsoil condition');
    }
    return {
      id: `reply_${Date.now()}`,
      sender: 'assistant',
      timestamp,
      text: memory.hardpanDetected
        ? lang === 'ar'
          ? 'حسب إجاباتك المسجلة، فيه اشتباه طبقة صماء/انضغاط في باطن التربة — بدون عمق مقاس، فمش هحدد رقمًا. التأكد يحتاج فحصًا ميدانيًا (حفرة/مقاومة اختراق). محاصيل وتدية عميقة الجذور قد تساعد تدريجيًا، لكنها ليست علاجًا مؤكدًا بدون تشخيص.'
          : 'Per your recorded answers, subsoil compaction/hardpan is suspected — with no measured depth, so I will not state one. Confirmation needs a field check (pit / penetration resistance). Deep taproot crops may help gradually, but are not a confirmed cure without diagnosis.'
        : lang === 'ar'
          ? 'حسب إجاباتك المسجلة، لا يوجد اشتباه طبقة صماء. ده مبني على إجاباتك، مش على قياس ميداني.'
          : 'Per your recorded answers, no hardpan is suspected. That is based on your answers, not a field measurement.',
      suggestedAction: {
        actionType: 'view_rotations',
        labelAr: 'اختيار محاصيل لتحسين التربة',
        labelEn: 'Select soil-improving crops',
      },
    };
  }

  // Default: honest scope, no invented capability claims.
  return {
    id: `reply_${Date.now()}`,
    sender: 'assistant',
    timestamp,
    text:
      lang === 'ar'
        ? 'أقدر أساعدك في الري والدورة الزراعية وحالة التربة بناءً على بيانات الحقل المتاحة فعليًا. اسألني عن واحدة منها، ولو البيانات غير متاحة هقولك صراحة.'
        : 'I can help with irrigation, crop rotation, and soil condition based on field data actually available. Ask about one of them; if the data is unavailable, I will say so plainly.',
    suggestedAction: {
      actionType: 'show_alert',
      labelAr: 'فحص حالة الحقل',
      labelEn: 'Check field status',
    },
  };
}
