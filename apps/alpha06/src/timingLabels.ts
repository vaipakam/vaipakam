import type { Language } from './language.ts'

// Shared by the lightweight help panel and the full transaction catalogue.
export const timingLabels = {
  "Due date": {
    es: "Fecha de vencimiento",
    fr: "Date d’échéance",
    de: "Fälligkeitsdatum",
    ta: "திருப்பிச் செலுத்த வேண்டிய தேதி",
    hi: "भुगतान की तारीख",
    zh: "还款日期",
    ja: "返済期日",
    ko: "상환일",
    ar: "تاريخ الاستحقاق",
  },
  "Funding closes": {
    es: "Fin de la financiación",
    fr: "Fin du financement",
    de: "Finanzierungsende",
    ta: "நிதி வழங்கும் காலம் முடியும் நேரம்",
    hi: "वित्तपोषण का अंतिम समय",
    zh: "融资截止时间",
    ja: "資金提供の締切",
    ko: "자금 제공 마감",
    ar: "انتهاء التمويل",
  },
  "Due by": {
    es: "Vence a más tardar el",
    fr: "Échéance au plus tard le",
    de: "Fällig spätestens am",
    ta: "கடைசி செலுத்தும் தேதி",
    hi: "भुगतान की अंतिम तारीख",
    zh: "最迟还款日",
    ja: "返済期限",
    ko: "최종 상환일",
    ar: "آخر موعد للسداد",
  },
} satisfies Record<string, Record<Exclude<Language, 'en'>, string>>
