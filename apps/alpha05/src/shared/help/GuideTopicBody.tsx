import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useCopy } from '../copy/useCopy';
import { guideUrl } from './guide';
import { GuideMarkdown } from './GuideMarkdown';
import { loadTopicSection, type TopicSection } from './guideSection';
import type { TopicHelpRequest } from './HelpContext';
import { PanelHead, type BodyProps } from './PanelParts';

type Loaded = { state: 'loading' } | { state: 'missing' } | { state: 'ready'; section: TopicSection; locale: string };

/**
 * A topic heading's request (#4518): the guide section's summary first, the
 * whole section on "Read the guide", and the link to the whole guide last.
 * The text comes from the guide package in the reader's language (English
 * where the guide has none, said so), loaded when the panel opens.
 */
export default function GuideTopicBody({ request, headingId, closeRef, onClose, mode }: BodyProps<TopicHelpRequest>) {
  const { text } = useCopy();
  const { i18n } = useTranslation();
  // The reader's chosen language, not the one the app's own strings resolved
  // to: the guide is translated on its own, so a language the app has no
  // strings for yet may still have its guide.
  const language = i18n.language || i18n.resolvedLanguage || 'en';
  // The result is kept with the request it answers, so a new topic, mode
  // or language reads as loading until its own answer arrives (no reset
  // inside the effect).
  const want = `${mode}|${language}|${request.anchor}`;
  const [result, setResult] = useState<{ key: string; loaded: Loaded } | null>(null);
  const [expandedFor, setExpandedFor] = useState<string | null>(null);
  const loaded: Loaded = result && result.key === want ? result.loaded : { state: 'loading' };
  const expanded = expandedFor === want;
  // "Read the guide" is replaced by the section it opens, so focus moves
  // into that section rather than falling out of the dialog.
  const focusSection = useRef(false);

  useEffect(() => {
    let live = true;
    loadTopicSection(mode, language, request.anchor).then(
      ({ section, locale }) => {
        if (live) setResult({ key: want, loaded: section ? { state: 'ready', section, locale } : { state: 'missing' } });
      },
      () => {
        if (live) setResult({ key: want, loaded: { state: 'missing' } });
      },
    );
    return () => {
      live = false;
    };
  }, [mode, language, request.anchor, want]);

  const heading = loaded.state === 'ready' ? loaded.section.heading : request.heading;
  return (
    <>
      <PanelHead headingId={headingId} heading={heading} closeRef={closeRef} onClose={onClose} />
      {loaded.state === 'loading' && (
        <p className="tier-c" role="status">
          {text('help.guideLoading')}
        </p>
      )}
      {loaded.state === 'missing' && <p className="tier-a">{text('help.guideMissing')}</p>}
      {loaded.state === 'ready' && (
        <>
          {loaded.locale === 'en' && baseLanguage(language) !== 'en' ? (
            <p className="tier-b">{text('help.guideInEnglish')}</p>
          ) : null}
          {loaded.section.summary && <p className="tier-c guide-summary">{loaded.section.summary}</p>}
          {expanded ? (
            <div
              className="guide-section"
              data-testid="guide-section"
              tabIndex={-1}
              ref={(el) => {
                if (el && focusSection.current) {
                  focusSection.current = false;
                  el.focus();
                }
              }}
            >
              <GuideMarkdown markdown={loaded.section.markdown} anchorHref={(a) => guideUrl(mode, a)} liveValueText={text('help.guideLiveValue')} />
            </div>
          ) : (
            <button
              type="button"
              className="btn guide-open"
              aria-expanded={false}
              onClick={() => {
                focusSection.current = true;
                setExpandedFor(want);
              }}
            >
              {text('help.guideOpen')}
            </button>
          )}
        </>
      )}
      <a className="help-guide" href={guideUrl(mode, request.anchor)} target="_blank" rel="noreferrer">
        {text('help.fullGuide')}
      </a>
    </>
  );
}

function baseLanguage(language: string | undefined): string {
  return (language ?? 'en').toLowerCase().split(/[-_]/)[0] ?? 'en';
}
