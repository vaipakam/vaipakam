import type { Language } from './language.ts'

// Shared by the lightweight help panel and the full transaction catalogue.
export const timingLabels = {
  "Fixed term": {
    es: "Plazo fijo",
    fr: "Durée fixe",
    de: "Feste Laufzeit",
    ta: "நிலையான காலம்",
    hi: "निश्चित अवधि",
    zh: "固定期限",
    ja: "固定期間",
    ko: "고정 기간",
    ar: "مدة ثابتة",
  },
  "Due on": {
    es: "Vence el",
    fr: "Échéance le",
    de: "Fällig am",
    ta: "செலுத்த வேண்டிய நாள்",
    hi: "नियत तारीख",
    zh: "还款日",
    ja: "返済日",
    ko: "상환일",
    ar: "تاريخ الاستحقاق",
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
