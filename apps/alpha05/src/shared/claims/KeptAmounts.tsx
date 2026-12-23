import { useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import type { SupportedChain } from '../../chain/chains';
import type { OwnStateClient } from '../../chain/ownRail';
import { AddressActions } from '../address/AddressActions';
import { useCopy, type CopyKey } from '../copy/useCopy';
import { WhyLink } from '../help/WhyLink';
import { AssetTrustLine } from '../offers/AssetTrust';
import { ASSET_ERC20 } from '../positions/model';
import { forReader } from '../protection/managedCopy';
import { actingFor, readManagerOf } from '../protection/manager';
import { worldKey } from '../reads/identityKey';
import { useTokenMeta, type TokenMetaMap } from '../reads/tokens';
import { useOwnRead } from '../reads/useOwnRead';
import { IndexerUnavailable } from '../reads/world/indexerClient';
import { indexWhole } from '../reads/world/ingestHealth';
import { useWorldRail } from '../reads/world/WorldRailContext';
import type { FrozenState } from '../sanctions/posture';
import { reviewIdentity } from '../ui/ActionFlow';
import { formatUtc } from '../ui/format';
import { IndexNote } from '../ui/IndexNote';
import { OwnStamp } from '../ui/OwnStamp';
import { discoverKeptLines, keptLineId, keptLines, keptRowShown, keptVerdict, readKeptRow, type KeptLine, type KeptRow } from './keptAmounts';
import { KeptCollect, keptSuffix, keptWords, useHeldKept, useKeptHeld } from './KeptCollect';
import { readPaused } from './sellerClaim';

type Hex = `0x${string}`;

/** How often the index is asked again. */
const DISCOVERY_POLL_MS = 60_000;
/** How many lines are read from the chain and drawn at a time: anyone can
 *  add lines in tokens of their own making, so a long list is opened in
 *  steps and always says how many more there are. */
const STEP = 20;

/**
 * Claims › Returned offer money (#3744): what the protocol set apart for the
 * position tokens `account` holds, when an offer returned something and its
 * holder could not be paid at that moment. The index names the lines; each is
 * read from the chain, and only the chain decides what is there, whose it is
 * and whether it can be collected now. Every line shows its token's address
 * and trust tier. A collection in progress stays on screen until its finish
 * card is closed, whatever the latest list says.
 *
 * `account` is the wallet's own, or one it manages since it replaced that
 * account's wallet; what is collected goes into that account's own vault.
 */
export function KeptAmounts({ own, chain, frozen, account = own.account }: { own: OwnStateClient; chain: SupportedChain; frozen?: FrozenState; account?: Hex }) {
  const copy = useCopy();
  const managed = account.toLowerCase() === own.account.toLowerCase() ? null : account;
  const text = (k: CopyKey) => copy.text(forReader(k, managed));
  const format = (k: CopyKey, vars: Record<string, string>) => copy.format(forReader(k, managed), vars);
  // One page can list several accounts, so every id carries the account.
  const sfx = managed === null ? '' : `-${managed.toLowerCase()}`;
  const world = useWorldRail();
  const diamond = chain.diamondAddress;
  const configured = world.indexer.origin !== null;
  const [limit, setLimit] = useState(STEP);
  const discovery = useInfiniteQuery({
    queryKey: worldKey(chain.chainId, 'keptOfferAmounts', account.toLowerCase()),
    queryFn: ({ pageParam }) => discoverKeptLines(world.indexerFor(chain.chainId), chain.chainId, account, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    enabled: configured,
    // A re-read repeats every run, so a list opened further is not polled.
    refetchInterval: (q) => ((q.state.data?.pages.length ?? 0) > 1 ? false : DISCOVERY_POLL_MS),
    refetchIntervalInBackground: false,
    staleTime: DISCOVERY_POLL_MS / 2,
    retry: 1,
  });
  const runs = discovery.data?.pages;
  const listed = keptLines(runs ?? []);
  const complete = runs?.at(-1)?.complete;
  const drawnLines = listed.slice(0, limit);
  const rows = useOwnRead(
    ['keptAmounts', diamond, account.toLowerCase(), drawnLines.map((l) => `${keptLineId(l)}:${l.kind ?? '?'}`).join(',')],
    async (c) => {
      const block = await c.getBlockNumber({ cacheTime: 0 });
      const [paused, manager, list] = await Promise.all([readPaused(c, diamond, block), readManagerOf(c, diamond, account, block), Promise.all(drawnLines.map((l) => readKeptRow(c, diamond, l, block)))]);
      return { paused, manager, list };
    },
    { enabled: drawnLines.length > 0 },
  );
  const shown = (rows.data?.list ?? []).filter((r) => keptRowShown(r, account));
  const drawn = new Set(shown.map((r) => keptLineId(r.line)));
  const held = useHeldKept(reviewIdentity(own)).filter((h) => (h.managed?.toLowerCase() ?? null) === (managed?.toLowerCase() ?? null) && !drawn.has(keptLineId(h.line)));
  const meta = useTokenMeta([...shown.map((r) => r.line.asset), ...held.map((h) => h.line.asset)]).data;

  const failed = !configured || discovery.status === 'error';
  const failure = discovery.error;
  const reason = !configured
    ? text('sellerClaim.noIndex')
    : failure instanceof IndexerUnavailable
      ? text(failure.why === 'network' ? 'sellerClaim.indexNetwork' : failure.why === 'shape' ? 'sellerClaim.indexShape' : failure.why === 'status' ? 'sellerClaim.indexStatus' : 'sellerClaim.noIndex')
      : ((failure as Error | null)?.message ?? '');
  const more = listed.length - drawnLines.length;
  // Past the lines already listed, the index is asked to go on from where it
  // stopped, however far that is.
  const showMore = () => {
    setLimit((n) => n + STEP);
    if (more < STEP && discovery.hasNextPage) void discovery.fetchNextPage();
  };
  // "Nothing" is said only when the whole list and every line on it was read,
  // from an index that holds all its records (#3733).
  const settled = !failed && indexWhole(world.freshnessFor(chain.chainId)) && complete === true && more === 0 && (drawnLines.length === 0 || (rows.data !== null && rows.error === null));

  const Title = managed === null ? 'h2' : 'h3';
  return (
    <section className="home-section" aria-labelledby={`claims-kept${sfx}`} data-testid={`claims-kept${sfx}`}>
      <Title id={`claims-kept${sfx}`}>{text('kept.sectionTitle')}</Title>
      {drawnLines.length > 0 && <OwnStamp reads={[rows]} />}
      {configured && discovery.data === undefined && discovery.status !== 'error' && <p className="tier-b">{text('kept.reading')}</p>}
      {failed && (
        <p className="tier-a" data-testid={`kept-failed${sfx}`}>
          {format(discovery.data !== undefined ? 'kept.discoveryStale' : 'kept.discoveryFailed', { reason })}
        </p>
      )}
      {configured && <IndexNote chainId={chain.chainId} />}
      {rows.state === 'failed' && rows.data === null && <p className="tier-a">{format('kept.rowsFailed', { reason: rows.error ?? '' })}</p>}
      {shown.length + held.length > 0 && (
        <>
          <p className="tier-a">{text('kept.anyToken')}</p>
          <ul className="rows" data-testid={`kept-rows${sfx}`}>
            {shown.map((r) => (
              <KeptCard
                key={keptLineId(r.line)}
                row={r}
                account={account}
                managed={managed}
                manager={rows.data?.manager ?? null}
                paused={rows.data?.paused ?? null}
                frozen={frozen}
                readAt={rows.readAt ?? 0}
                own={own}
                chain={chain}
                meta={meta}
              />
            ))}
            {held.map((h) => (
              <HeldKeptCard key={keptLineId(h.line)} line={h.line} managed={managed} own={own} chain={chain} meta={meta} />
            ))}
          </ul>
        </>
      )}
      {complete === false && (
        <p className="tier-a" data-testid={`kept-incomplete${sfx}`}>
          {text('kept.incomplete')}
        </p>
      )}
      {(more > 0 || discovery.hasNextPage) && (
        <div className="form-actions">
          {more > 0 && <p className="tier-a">{format('kept.moreListed', { count: String(more) })}</p>}
          <button type="button" className="btn" disabled={discovery.isFetchingNextPage} onClick={showMore} data-testid={`kept-more${sfx}`}>
            {text('kept.showMore')}
          </button>
        </div>
      )}
      {settled && shown.length + held.length === 0 && (
        <p className="tier-b home-empty" data-testid={`kept-empty${sfx}`}>
          {text('kept.empty')}
        </p>
      )}
      <WhyLink summaryKey="kept.whySummary" detailKey="kept.why" />
    </section>
  );
}

/** The accounts the wallet manages that a held collection is for, so each
 *  stays drawn while its collection is open. */
export function useManagedKeptAccounts(identity: string): Hex[] {
  return useHeldKept(identity).flatMap((h) => (h.managed === null ? [] : [h.managed]));
}

/** One line: its offer, its token with the address and trust tier, what is
 *  set apart, since when, and the collection when the rule opens it. */
function KeptCard({
  row,
  account,
  managed,
  manager,
  paused,
  frozen,
  readAt,
  own,
  chain,
  meta,
}: {
  row: KeptRow;
  account: Hex;
  managed: Hex | null;
  manager: Hex | null;
  paused: boolean | null;
  frozen: FrozenState | undefined;
  readAt: number;
  own: OwnStateClient;
  chain: SupportedChain;
  meta: TokenMetaMap | null;
}) {
  const copy = useCopy();
  const { text, format } = copy;
  const { line } = row;
  const flow = useKeptHeld(line, managed);
  const id = keptSuffix(line, managed);
  const verdict = keptVerdict(row, account, paused, actingFor(account, manager, own.account), copy, readAt, frozen, managed);
  const amount = row.amount === null ? text('kept.amountUnread') : line.kind === null ? format('kept.amountUnits', { amount: row.amount.toString() }) : keptWords(meta, format).what(line, row.amount, false);
  return (
    <li className="card" data-kept-row={id}>
      <p className="row-head">{format('kept.head', { id: line.offerId.toString(), token: line.positionToken.toString() })}</p>
      <dl className="facts">
        <dt className="tier-b">{text('kept.rowWhat')}</dt>
        <dd data-testid={`kept-amount-${id}`}>{amount}</dd>
        <dt className="tier-b">{text('kept.rowToken')}</dt>
        <dd>
          <AddressActions address={line.asset} explorer={chain.blockExplorer} token full testId={`kept-token-${id}`} />
        </dd>
        {line.heldSince !== null && (
          <>
            <dt className="tier-b">{text('kept.rowSince')}</dt>
            <dd>{formatUtc(line.heldSince)}</dd>
          </>
        )}
      </dl>
      <AssetTrustLine asset={line.asset} chain={chain} meta={meta} testToken={false} />
      {line.kind !== null && line.kind !== ASSET_ERC20 && <p className="tier-a">{text('kept.collectionUnrated')}</p>}
      {flow.held ? (
        <KeptCollect line={line} managed={managed} chain={chain} own={own} meta={meta} onClose={() => flow.setOpen(null)} />
      ) : verdict.state === 'open' ? (
        <div className="form-actions">
          <button type="button" className="btn btn-primary" onClick={() => flow.setOpen(true)} data-testid={`kept-collect-${id}`}>
            {text(forReader('kept.action', managed))}
          </button>
        </div>
      ) : (
        <p className={verdict.state === 'unknown' ? 'tier-a' : 'tier-b'} data-code={verdict.refusals[0]?.code} data-testid={`kept-stop-${id}`}>
          {verdict.refusals[0]?.reason}
        </p>
      )}
    </li>
  );
}

/** A line the list no longer shows, drawn while its collection is held so the
 *  progress and the finish card stay reachable until the reader closes them. */
function HeldKeptCard({ line, managed, own, chain, meta }: { line: KeptLine; managed: Hex | null; own: OwnStateClient; chain: SupportedChain; meta: TokenMetaMap | null }) {
  const { format } = useCopy();
  const flow = useKeptHeld(line, managed);
  if (!flow.held) return null;
  return (
    <li className="card" data-kept-row={keptSuffix(line, managed)}>
      <p className="row-head">{format('kept.head', { id: line.offerId.toString(), token: line.positionToken.toString() })}</p>
      <KeptCollect line={line} managed={managed} chain={chain} own={own} meta={meta} onClose={() => flow.setOpen(null)} />
    </li>
  );
}
