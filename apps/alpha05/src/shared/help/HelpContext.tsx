import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import type { CopyKey } from '../copy/useCopy';

/**
 * RB-HELP — one help system, one panel per app: opening a second request
 * replaces the first. Two kinds of request reach it:
 *
 * - a "Why?" link (WhyLink) asks with copy KEYS (never strings), so the
 *   panel renders the tier-C explanation from the same catalog entry the
 *   inline summary came from, in the active language;
 * - a topic heading's guide icon (TopicHeading, #4518) asks with a topic id,
 *   and the panel shows that topic's section of the user guide: its summary
 *   first, the section on request, then the link to the whole guide. The
 *   guide package is the one source of that text.
 */
export interface CopyHelpRequest {
  kind: 'copy';
  /** The tier-B summary the link sat beside; the panel's heading. */
  summaryKey: CopyKey;
  /** Placeholder values the summary was rendered with, if any. */
  vars?: Readonly<Record<string, string>>;
  /** The tier-C explanation (and its guide anchor). */
  detailKey: CopyKey;
  /** The element to return focus to when the panel closes. */
  returnTo: HTMLElement | null;
}

export interface TopicHelpRequest {
  kind: 'topic';
  /** The topic id in guideTopics.json. */
  topic: string;
  /** The guide anchor the topic names in the reader's mode. */
  anchor: string;
  /** The heading the icon sat beside (already translated): the panel's
   *  heading until the guide section has loaded. */
  heading: string;
  /** The element to return focus to when the panel closes. */
  returnTo: HTMLElement | null;
}

export type HelpRequest = CopyHelpRequest | TopicHelpRequest;

interface HelpContextValue {
  request: HelpRequest | null;
  open: (request: HelpRequest) => void;
  close: () => void;
}

const HelpContext = createContext<HelpContextValue | null>(null);

export function HelpProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<HelpRequest | null>(null);
  const open = useCallback((r: HelpRequest) => setRequest(r), []);
  const close = useCallback(() => setRequest(null), []);
  const value = useMemo(() => ({ request, open, close }), [request, open, close]);
  return <HelpContext.Provider value={value}>{children}</HelpContext.Provider>;
}

export function useHelp(): HelpContextValue {
  const ctx = useContext(HelpContext);
  if (!ctx) throw new Error('useHelp outside HelpProvider');
  return ctx;
}
