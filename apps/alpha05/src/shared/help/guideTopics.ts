/**
 * #4518 — the info icons beside topic headings, and the guide section each
 * one opens. The list is data (`guideTopics.json`) so the build check
 * (`scripts/check-guide-topics.mjs`) and the app read the same entries.
 */
import type { AppMode } from '../../app/ModeContext';
import TOPICS from './guideTopics.json';

/** A topic's guide section per mode; `null` where that mode has none. */
export interface GuideTopic {
  basic: string | null;
  advanced: string | null;
}

export type GuideTopicId = string;

const REGISTRY: Readonly<Record<GuideTopicId, GuideTopic>> = (TOPICS as { topics: Record<string, GuideTopic> }).topics;

/** The section `topic` opens in `mode`; `null` when that mode's guide has no
 *  section for it (the heading then shows no icon). Throws for a topic the
 *  registry does not list, so a typo never renders a dead icon. */
export function topicAnchor(topic: GuideTopicId, mode: AppMode): string | null {
  const entry = REGISTRY[topic];
  if (!entry) throw new Error(`guide topic "${topic}" is not in guideTopics.json`);
  return mode === 'advanced' ? entry.advanced : entry.basic;
}

/** The topics the registry lists, for the build check and tests. */
export function guideTopics(): Readonly<Record<GuideTopicId, GuideTopic>> {
  return REGISTRY;
}
