import { createElement, useRef, type ReactNode } from 'react';
import { useMode } from '../../app/ModeContext';
import { useCopy } from '../copy/useCopy';
import { Icon } from '../ui/Icon';
import { topicAnchor, type GuideTopicId } from './guideTopics';
import { useHelp } from './HelpContext';

/**
 * #4518 — a topic heading with its guide icon. The icon sits right after the
 * heading and opens the help panel on that topic's section of the user guide
 * (summary first, the section on request, then the whole guide). It appears
 * only where the reader's mode has a section for the topic
 * (`guideTopics.json`), so an icon never opens an empty panel; the build
 * check refuses a registered section that is missing or has no summary.
 *
 * Money facts never move behind the icon: the heading's own page keeps every
 * figure and consequence (RB-TIERS tier A); the guide explains how a feature
 * works. The button's name is "About <heading>", its tap area 44 px (the
 * `.why-link` box), and it is a real button, so a keyboard reaches it.
 */
export function TopicHeading({
  topic,
  level = 2,
  className,
  children,
}: {
  topic: GuideTopicId;
  level?: 2 | 3 | 4;
  className?: string;
  /** The heading's words, already translated. A string, because it is also
   *  the button's name and the panel's first heading. */
  children: string;
}) {
  const { mode } = useMode();
  const { format } = useCopy();
  const { open } = useHelp();
  const ref = useRef<HTMLButtonElement>(null);
  const anchor = topicAnchor(topic, mode);
  const button: ReactNode = anchor ? (
    <>
      {' '}
      <button
        ref={ref}
        type="button"
        className="why-link topic-link"
        aria-label={format('help.about', { topic: children })}
        aria-haspopup="dialog"
        onClick={() => open({ kind: 'topic', topic, anchor, heading: children, returnTo: ref.current })}
      >
        <Icon meaning="guide" size={18} />
      </button>
    </>
  ) : null;
  return createElement(`h${level}`, { className: ['topic-heading', className].filter(Boolean).join(' ') }, children, button);
}
