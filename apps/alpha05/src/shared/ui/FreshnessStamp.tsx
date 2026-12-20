import { useCopy } from '../copy/useCopy';
import { WhyLink } from '../help/WhyLink';
import type { Freshness } from '../reads/world/ingestHealth';
import type { PushState } from '../reads/world/pushRail';
import type { RailSources } from '../reads/world/WorldRailContext';
import { formatAge } from './format';
import { Notice } from './Notice';

/**
 * The world rail's stamp (RB-RAILS): every world figure carries its block
 * and age; a stale index is a tier-A notice, an unreadable one a degraded-
 * source warning that says figures are unavailable, not empty; a re-read
 * that failed after an earlier answer is a warning beside that last answer
 * (the figures shown are the last read, aged, never a fresh-looking stamp);
 * an index that reports it has stopped scanning says so at once, with its
 * reason, instead of waiting for the age to cross the stale line;
 * and the push rail's own state is named, so a quiet rail is told from a
 * stalled one.
 */
/** One line per rail state, so a quiet rail (live, nothing to announce) is
 *  told from one the indexer does not run for this chain and from one whose
 *  scan loop has stopped reporting. */
const PUSH_LINE: Record<PushState, 'rail.pushLive' | 'rail.pushOff' | 'rail.pushConnecting' | 'rail.pushInactive' | 'rail.pushStalled' | 'rail.pushUnavailable'> = {
  live: 'rail.pushLive',
  off: 'rail.pushOff',
  connecting: 'rail.pushConnecting',
  inactive: 'rail.pushInactive',
  stalled: 'rail.pushStalled',
  unavailable: 'rail.pushUnavailable',
  closed: 'rail.pushUnavailable',
};

/** #4427 A5 — when the build names more than one index, which one the
 *  figures come from and why each other one is not read. Nothing for a
 *  build with one index: there is no choice to state. */
function SourcesLine({ sources }: { sources: RailSources }) {
  const { format } = useCopy();
  if (sources.count < 2) return null;
  const count = String(sources.count);
  return (
    <p className="tier-b stamp" data-testid="rail-sources">
      {format('rail.sourceChosen', { n: String(sources.chosen + 1), count })}{' '}
      {sources.others.map((o) => (
        <span key={o.origin}>
          {o.reason.kind === 'unproven'
            ? format('rail.sourceUnproven', { n: String(o.index + 1), reason: o.reason.reason })
            : format(o.reason.kind === 'level' ? 'rail.sourceLevel' : o.reason.kind === 'silent' ? 'rail.sourceSilent' : 'rail.sourceBehind', {
                n: String(o.index + 1),
                block: String(o.reason.lastBlock),
              })}{' '}
        </span>
      ))}
      {sources.chosen !== 0 && format('rail.signedElsewhere', { n: String(sources.chosen + 1) })}
    </p>
  );
}

export function FreshnessStamp({ freshness, push, onRefresh, sources }: { freshness: Freshness; push: PushState; onRefresh: () => void; sources?: RailSources }) {
  return (
    <>
      <Stamp freshness={freshness} push={push} onRefresh={onRefresh} />
      {sources ? <SourcesLine sources={sources} /> : null}
    </>
  );
}

function Stamp({ freshness, push, onRefresh }: { freshness: Freshness; push: PushState; onRefresh: () => void }) {
  const { text, format } = useCopy();
  const pushLine = text(PUSH_LINE[push]);
  const refresh = (
    <button type="button" className="link" onClick={onRefresh}>
      {text('rail.refresh')}
    </button>
  );
  if (freshness.kind === 'unavailable') {
    return (
      <Notice tone="warn" tier="A">
        <WhyLink
          summaryKey="rail.unavailable"
          detailKey="rail.unavailableWhy"
          vars={{ reason: freshness.reason }}
          inline
        />{' '}{refresh}
      </Notice>
    );
  }
  if (freshness.kind === 'unknown') {
    return (
      <Notice tone="warn" tier="A">
        {format('rail.unknown', { reason: freshness.reason })} {pushLine} {refresh}
      </Notice>
    );
  }
  const where = format('rail.at', { block: String(freshness.lastBlock), age: formatAge(freshness.ageSeconds) });
  if (freshness.refreshError !== null) {
    return (
      <Notice tone="warn" tier="A">
        {format('rail.refreshFailed', { reason: freshness.refreshError })} {where} {pushLine} {refresh}
      </Notice>
    );
  }
  if (freshness.halted !== null) {
    return (
      <Notice tone="warn" tier="A">
        {format('rail.halted', { reason: freshness.halted })} {where} {pushLine} {refresh}
      </Notice>
    );
  }
  if (freshness.kind === 'stale') {
    return (
      <Notice tone="warn" tier="A">
        {format('rail.stale', { age: formatAge(freshness.ageSeconds) })} {where} {pushLine} {refresh}
      </Notice>
    );
  }
  return (
    <p className="tier-b stamp" role="status">
      {where} {pushLine} {refresh}
    </p>
  );
}
