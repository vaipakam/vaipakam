import type { Language } from '../language.ts'
import type { Topic } from './topics.ts'
import type { glossary, sections } from './navigation.ts'

// Timing and LTV share their wording with the controls on the market page.
type Shared = 'borrowing/timing' | 'markets/request-terms' | 'markets/date-sources' |
  'markets/order-term' | 'markets/ltv' | 'markets/terms' | 'markets/search-term' | 'lending/loan-term'

export interface GuideCopy {
  sections: Record<keyof typeof sections, string>
  unavailable: string
  empty: string
  glossary: Record<typeof glossary[number][0], [string, string]>
  articles: Record<Exclude<Topic, Shared>, [string, string, string]>
}

const loaders = {
  es: () => import('./locales/es.ts'),
  fr: () => import('./locales/fr.ts'),
  de: () => import('./locales/de.ts'),
  ta: () => import('./locales/ta.ts'),
  hi: () => import('./locales/hi.ts'),
  zh: () => import('./locales/zh.ts'),
  ja: () => import('./locales/ja.ts'),
  ko: () => import('./locales/ko.ts'),
  ar: () => import('./locales/ar.ts'),
}

const copies = new Map<Language, GuideCopy>()
export const guideCopy = (language: Language) => copies.get(language)
export async function loadGuide(language: Language) {
  if (language !== 'en' && !copies.has(language)) {
    copies.set(language, (await loaders[language]()).default)
  }
}
