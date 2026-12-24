/**
 * #4518 — one guide section, as the info-icon sheet shows it: its heading,
 * its summary and its body, read from the shared guide package
 * (`@vaipakam/user-guide`) at build time, one chunk per language, loaded
 * when a sheet first opens. The app keeps no second copy of the text.
 */
import { parseGuide, sectionMarkdown } from '@vaipakam/user-guide/sections';
import type { AppMode } from '../../app/ModeContext';

/** The languages the guide ships, in its file names. */
export const GUIDE_LOCALES: readonly string[] = ['en', 'es', 'zh', 'hi', 'ja', 'ta', 'fr', 'de', 'ar', 'ko'];

/** The guide language for the app's language: the same one where the guide
 *  has it, else English (the guide's source). A region tag (`pt-BR`) is
 *  read by its language. */
export function guideLocale(appLanguage: string | undefined): string {
  const base = (appLanguage ?? 'en').toLowerCase().split(/[-_]/)[0] ?? 'en';
  return GUIDE_LOCALES.includes(base) ? base : 'en';
}

export function guideMode(mode: AppMode): 'Basic' | 'Advanced' {
  return mode === 'advanced' ? 'Advanced' : 'Basic';
}

/** What the sheet shows for one topic. */
export interface TopicSection {
  heading: string;
  /** The section's summary paragraph; null when it has none (the build
   *  check refuses an icon whose section has none, so this is a fault). */
  summary: string | null;
  /** The section's markdown, from its anchor marker to the next section of
   *  the same or a higher level. */
  markdown: string;
}

/** The section `anchor` names in guide `text`; null when there is none. */
export function topicSection(text: string, anchor: string): TopicSection | null {
  const section = parseGuide(text).sections.find((s) => s.anchor === anchor);
  if (!section) return null;
  const markdown = sectionMarkdown(text, anchor);
  if (markdown === undefined) return null;
  return { heading: section.heading, summary: section.summary, markdown };
}

/** Loads one guide file, lazily (one chunk per language and mode). */
export async function loadTopicSection(mode: AppMode, appLanguage: string | undefined, anchor: string): Promise<{ section: TopicSection | null; locale: string }> {
  const { loadGuide } = await import('@vaipakam/user-guide/lazy');
  const locale = guideLocale(appLanguage);
  let text = await loadGuide(guideMode(mode), locale);
  let used = locale;
  if (text === undefined && locale !== 'en') {
    text = await loadGuide(guideMode(mode), 'en');
    used = 'en';
  }
  return { section: text === undefined ? null : topicSection(text, anchor), locale: used };
}
