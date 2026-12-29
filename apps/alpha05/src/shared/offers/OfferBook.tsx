import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useInfiniteQuery } from '@tanstack/react-query';
import { getSupportedChain, DEFAULT_CHAIN } from '../../chain/chains';
import { useCopy, type CopyAccess, type CopyKey } from '../copy/useCopy';
import { WhyLink } from '../help/WhyLink';
import { ASSET_ERC20, OFFER_TYPE_LENDER } from '../positions/model';
import { useTokenMeta, type TokenMetaMap } from '../reads/tokens';
import { worldKey } from '../reads/identityKey';
import { IndexerUnavailable } from '../reads/world/indexerClient';
import { indexMayMiss, type Freshness } from '../reads/world/ingestHealth';
import { useWorldRail } from '../reads/world/WorldRailContext';
import { IndexNote, NoneFound, useIndexWhole } from '../ui/IndexNote';
import { formatUtc, shortAddress } from '../ui/format';
import { useNow } from '../ui/useNow';
import { listedInBook, useBookLinks } from './bookLinks';
import { checkRow, readingFor, useBookChecks, type BookField, type CheckedRow } from './bookCheck';
import { readChainBook } from './chainBook';
import { useChainRead } from '../reads/chainRead';
import { BOOK_SIDES, BOOK_TABS, inBook, lapsed, readBookPage, type BookKind, type BookSide, type BookTab } from './book';
import { collateralWords } from './collateralWords';
import { collateralAssets } from './offerCollateral';
import { offerLine } from './offerLine';

type Hex = `0x${string}`;

const TAB_KEY: Record<BookTab, CopyKey> = { loans: 'offerBook.tabLoans', rentals: 'offerBook.tabRentals' };
const SIDE_KEY: Record<BookSide, CopyKey> = { all: 'offerBook.sideAll', lender: 'offerBook.sideLender', borrower: 'offerBook.sideBorrower' };
/** On the rentals book a lender is the NFT's owner and a borrower a renter. */
const RENT_SIDE_KEY: Record<BookSide, CopyKey> = { all: 'offerBook.sideAll', lender: 'offerBook.sideOwners', borrower: 'offerBook.sideRenters' };
const KIND_KEY: Partial<Record<BookKind, CopyKey>> = {
  refinance: 'offerBook.tagRefinance',
  'refinance-unknown': 'offerBook.tagRefinanceUnknown',
  'loan-sale': 'offerBook.tagLoanSale',
  offset: 'offerBook.tagOffset',
};

/** How often the book re-reads while visible; the push rail invalidates it
 *  sooner whenever the index changes. */
export const BOOK_POLL_MS = 60_000;

export function indexReason(e: unknown, text: CopyAccess['text']): string {
  if (e instanceof IndexerUnavailable) {
    return text(
      e.why === 'not-configured' ? 'offerBook.noIndex' : e.why === 'network' ? 'offerBook.indexNetwork' : e.why === 'status' ? 'offerBook.indexStatus' : 'offerBook.indexShape',
    );
  }
  return (e as Error | null)?.message ?? '';
}

/** Why the chain is asked while the index answers (#3733). */
function shortReason(f: Freshness): CopyKey {
  return f.kind === 'rebuilding' ? 'offerBook.indexRebuilding' : f.kind === 'behind' ? 'offerBook.indexBehind' : 'offerBook.indexUnproven';
}

/**
 * The offer book (OFF-39, OFF-40, OFF-43): every open offer on the screen's
 * network, newest first, from the index (the world rail), in two tabs
 * (loans of a token, NFT rentals), with a side filter and a switch that
 * hides the connected wallet's own offers. It is rendered only once a wallet
 * is connected on a served network (owner decision 2026-11-09). Each row opens the offer's
 * detail page, which reads it from the chain before anything is offered.
 * Older offers are read a page at a time with "Show more"; a filter applies
 * to what has been read so far, and the page says how many that is. A
 * failed read is a degraded-source warning, never an empty book. While the
 * index answers but may leave records out, the chain's own list is shown, with
 * the index's older offers below what that read reached.
 */
export function OfferBook({ viewer, rentals = false, empty, token = null, onShowAll }: { viewer: Hex; rentals?: boolean; empty?: ReactNode; token?: { asset: Hex; tokenId: bigint } | null; onShowAll?: () => void }) {
  const copy = useCopy();
  const { text, format } = copy;
  const world = useWorldRail();
  const chain = getSupportedChain(world.chainId) ?? DEFAULT_CHAIN;
  // The Rent page's book (NFT-03) is the rentals tab alone, owners' listings
  // first; the Offers page's book starts on loans with both sides.
  const [chosenTab, setTab] = useState<BookTab>('loans');
  const tab: BookTab = rentals ? 'rentals' : chosenTab;
  const [side, setSide] = useState<BookSide>(rentals ? 'lender' : 'all');
  const [hideMine, setHideMine] = useState(false);
  const book = useInfiniteQuery({
    queryKey: worldKey(world.chainId, 'offerBook'),
    queryFn: ({ pageParam }) => readBookPage(world.indexer, world.chainId, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextBefore,
    enabled: world.indexer.origin !== null,
    refetchInterval: BOOK_POLL_MS,
    refetchIntervalInBackground: false,
    staleTime: BOOK_POLL_MS / 2,
    retry: 1,
  });
  const failed = world.indexer.origin === null || book.status === 'error';
  // #4427 A3: with the index down and nothing cached from it, the book is
  // read from the protocol's own list of open offers instead of showing
  // nothing; so it is while the index says that it may miss records (#3733).
  // That read already leaves out loan-bound and takeover offers.
  const freshness = world.freshnessFor(chain.chainId);
  const whole = useIndexWhole(chain.chainId);
  const mayMiss = indexMayMiss(freshness);
  const askChain = mayMiss || (failed && book.data === undefined);
  const chainBook = useChainRead(['chainBook', chain.diamondAddress], (c) => readChainBook(c, chain.diamondAddress as Hex), {
    chain,
    enabled: askChain,
  });
  const fromChain = askChain ? chainBook.data : null;
  const pages = book.data?.pages ?? [];
  // Beside a chain read that did not reach every offer, the index still
  // supplies the offers older than the ones that read reached.
  const indexUsed = fromChain === null || fromChain.notRead > 0n;
  const oldest = fromChain?.oldestRead ?? null;
  const indexRows = pages.flatMap((p) => p.rows).filter((r) => fromChain === null || (indexUsed && oldest !== null && r.id < oldest));
  const all = [...(fromChain?.rows ?? []), ...indexRows];
  const indexUnread = indexUsed ? pages.reduce((n, p) => n + p.unread, 0) : 0;
  const unread = (fromChain?.unread ?? 0) + indexUnread;
  const chainNotRead = fromChain === null ? 0n : fromChain.notRead > BigInt(indexRows.length) ? fromChain.notRead - BigInt(indexRows.length) : 0n;
  // The chain's own records keep a loan-bound offer or a takeover request
  // (#3844) out of the book, whatever the index returned.
  const links = useBookLinks(chain, indexRows);
  const kept = indexRows.filter((r) => listedInBook(links.data?.get(r.id.toString())));
  const hidden = (fromChain?.heldBack ?? 0) + indexRows.length - kept.length;
  // #4427 item 6: each index row is read again from the chain; a row the
  // chain reads differently is shown with the chain's answer and a notice,
  // never dropped. A row read from the chain is the chain's own answer and
  // needs no second read.
  const checks = useBookChecks(chain, kept);
  const listed: CheckedRow[] = [
    ...(fromChain?.rows ?? []).map((r): CheckedRow => ({ row: r, status: 'checked', disagrees: [], chainState: null })),
    ...kept.map((r) => checkRow(r, readingFor(checks, r.id))),
  ];
  const rows = listed.filter((c) => inBook(c.row, { tab, side, hide: hideMine ? viewer : null, token }));
  /** What this tab holds before the side and hide-mine filters: the book is
   *  empty only when this is, otherwise the filters hide what there is. */
  const inTab = listed.filter((c) => inBook(c.row, { tab, side: 'all', hide: null, token })).length;
  const meta = useTokenMeta(all.flatMap((r) => [r.lendingAsset, ...collateralAssets(r), r.prepayAsset])).data;
  // "Nothing listed" only from a complete, current read with every record
  // understood; otherwise the failure or unread notice stands.
  const allRead = unread === 0 && (fromChain ? fromChain.notRead === 0n && chainBook.error === null : !failed && !book.hasNextPage);
  const reason = !failed ? text(shortReason(freshness)) : world.indexer.origin === null ? text('offerBook.noIndex') : indexReason(book.error, text);
  // Whole seconds, as the contracts count them (Codex #4884 r4).
  const nowSec = Math.floor(useNow() / 1000);

  return (
    <section className="home-section offer-book" aria-labelledby="offer-book-title" data-testid="offer-book">
      <div className="offers-heading-label">
        <h2 id="offer-book-title">{text(rentals ? 'offerBook.rentTitle' : 'offerBook.title')}</h2>
        <WhyLink summaryKey="offerBook.whySummary" detailKey="offerBook.why" contextId="offer-book-title" />
      </div>
      {rentals && <p className="tier-b">{format('offerBook.rentLead', { chain: chain.name })}</p>}
      {!rentals && (
        <div className="offers-filters" role="group" aria-label={text('offerBook.tabLabel')} data-testid="offer-book-tabs">
          {BOOK_TABS.map((t) => (
            <button key={t} type="button" aria-pressed={tab === t} onClick={() => setTab(t)} data-testid={`offer-book-tab-${t}`}>
              {text(TAB_KEY[t])}
            </button>
          ))}
        </div>
      )}
      {token !== null && (
        <div className="card" data-testid="offer-book-token" data-token={`${token.asset}:${token.tokenId}`}>
          <p className="tier-a">{format('offerBook.tokenOnly', { token: `${shortAddress(token.asset)} #${token.tokenId.toString()}` })}</p>
          {onShowAll && (
            <button type="button" className="btn" onClick={onShowAll} data-testid="offer-book-token-all">
              {text('offerBook.tokenShowAll')}
            </button>
          )}
        </div>
      )}
      <div className="offer-book-controls">
        <div className="offers-filters" role="group" aria-label={text('offerBook.sideLabel')} data-testid="offer-book-sides">
          {BOOK_SIDES.map((s) => (
            <button key={s} type="button" aria-pressed={side === s} onClick={() => setSide(s)} data-testid={`offer-book-side-${s}`}>
              {text((tab === 'rentals' ? RENT_SIDE_KEY : SIDE_KEY)[s])}
            </button>
          ))}
        </div>
        <label className="choice">
          <input type="checkbox" checked={hideMine} onChange={(e) => setHideMine(e.target.checked)} data-testid="offer-book-hide-mine" />
          <span>{text('offerBook.hideMine')}</span>
        </label>
      </div>
      {failed && fromChain === null && (
        <p className="tier-a" data-testid="offer-book-failed">
          {format(book.data ? 'offerBook.failedCached' : 'offerBook.failed', { reason })}
        </p>
      )}
      {askChain && chainBook.state === 'reading' && <p className="tier-b">{text(mayMiss ? 'offerBook.chainReadingToo' : 'offerBook.chainReading')}</p>}
      {askChain && chainBook.state === 'failed' && (
        <p className="tier-a" data-testid="offer-book-chain-failed">
          {text(mayMiss ? 'offerBook.chainFailedToo' : 'offerBook.chainFailed')}
        </p>
      )}
      {fromChain !== null && (
        <p className="tier-a" data-testid="offer-book-from-chain">
          {format('offerBook.fromChain', { reason, block: fromChain.block.toString() })}
        </p>
      )}
      {fromChain !== null && (
        <p className="tier-a" data-testid="offer-book-chain-unchecked">
          {text('offerBook.chainUnchecked')}
        </p>
      )}
      {fromChain !== null && chainBook.error !== null && (
        <p className="tier-a" data-testid="offer-book-chain-stale">
          {format('offerBook.chainRefreshFailed', { block: fromChain.block.toString() })}
        </p>
      )}
      {indexUsed && <IndexNote chainId={chain.chainId} />}
      {!failed && book.data === undefined && fromChain === null && <p className="tier-b">{text('offerBook.reading')}</p>}
      {listed.some((c) => c.status === 'pending') && (
        <p className="tier-b" data-testid="offer-book-checking">
          {text('offerBook.chainChecking')}
        </p>
      )}
      {fromChain !== null && fromChain.unread > 0 && <p className="tier-a">{format('offerBook.chainUnread', { count: String(fromChain.unread) })}</p>}
      {indexUnread > 0 && <p className="tier-a">{format('offerBook.unread', { count: String(indexUnread) })}</p>}
      {(book.data !== undefined || fromChain !== null) && (
        <>
          <p className="tier-b" data-testid="offer-book-count">
            {fromChain
              ? format(chainNotRead > 0n ? 'offerBook.chainCountMore' : 'offerBook.chainCountAll', {
                  shown: String(rows.length),
                  total: fromChain.total.toString(),
                  notRead: chainNotRead.toString(),
                })
              : format(book.hasNextPage ? 'offerBook.countMore' : 'offerBook.countAll', { shown: String(rows.length), read: String(all.length) })}
          </p>
          {hidden > 0 && (
            <p className="tier-b" data-testid="offer-book-held-back">
              {format('offerBook.heldBack', { count: String(hidden) })}
            </p>
          )}
          {rows.length === 0 && allRead && inTab === 0 && (fromChain === null && !whole ? (
            <p className="tier-b home-empty" data-testid="offer-book-none-so-far">
              <NoneFound chainId={chain.chainId}>{null}</NoneFound>
            </p>
          ) : token !== null ? (
            <p className="tier-b" data-testid="offer-book-token-none">
              {format('offerBook.tokenNone', { chain: chain.name })}
            </p>
          ) : empty ?? (
            <p className="tier-b home-empty">{format(tab === 'loans' ? 'offerBook.noLoans' : 'offerBook.noRentals', { chain: chain.name })}</p>
          ))}
          {rows.length === 0 && inTab > 0 && (
            <p className="tier-b" data-testid="offer-book-filtered">
              {text('offerBook.filteredOut')}
            </p>
          )}
          {rows.length > 0 && (
            <ul className="rows offers-list" data-testid="offer-book-rows">
              {rows.map((c) => (
                <BookRowItem key={c.row.id.toString()} checked={c} viewer={viewer} meta={meta} copy={copy} expired={lapsed(c.row, nowSec)} />
              ))}
            </ul>
          )}
          {indexUsed && book.hasNextPage && (
            <button type="button" className="btn" disabled={book.isFetchingNextPage} onClick={() => void book.fetchNextPage()} data-testid="offer-book-more">
              {text(book.isFetchingNextPage ? 'offerBook.reading' : 'offerBook.more')}
            </button>
          )}
        </>
      )}
    </section>
  );
}

const FIELD_KEY: Record<BookField, CopyKey> = {
  state: 'offerBook.fieldState',
  creator: 'offerBook.fieldCreator',
  amount: 'offerBook.fieldAmount',
  filled: 'offerBook.fieldFilled',
  rate: 'offerBook.fieldRate',
  collateral: 'offerBook.fieldCollateral',
  term: 'offerBook.fieldTerm',
  expiry: 'offerBook.fieldExpiry',
};
const CHAIN_STATE_KEY: Record<NonNullable<CheckedRow['chainState']>, CopyKey> = {
  accepted: 'offers.stateAccepted',
  cancelled: 'offers.stateCancelled',
  'sale-consumed': 'offers.stateSaleConsumed',
  expired: 'offers.stateExpired',
};

/** The notice on a row the chain reads differently from the index. */
function Disagreement({ checked, copy }: { checked: CheckedRow; copy: CopyAccess }) {
  const { text, format } = copy;
  const id = checked.row.id.toString();
  return (
    <p className="tier-a" role="note" data-testid={`book-disagrees-${id}`} data-fields={checked.disagrees.join(' ')}>
      {format('offerBook.indexDisagrees', { fields: checked.disagrees.map((f) => text(FIELD_KEY[f])).join(', ') })}
    </p>
  );
}

function BookRowItem({ checked, viewer, meta, copy, expired }: { checked: CheckedRow; viewer: Hex; meta: TokenMetaMap | null; copy: CopyAccess; expired: boolean }) {
  const { text, format } = copy;
  const r = checked.row;
  const id = r.id.toString();
  const closed = checked.chainState !== null && checked.chainState !== 'expired' ? checked.chainState : null;
  if (closed !== null) {
    // The chain says the offer is no longer open (a cancelled offer's terms
    // are cleared there), so its state is the chain's whole answer.
    return (
      <li className="card" data-offer-id={id} data-testid={`book-row-${id}`}>
        <p className="row-head">
          <Link to={`/offers/${id}`} data-testid={`book-link-${id}`}>
            {format('offers.offerNumber', { id })}
          </Link>
        </p>
        <p className="row-badges">
          <span className="badge" data-testid={`book-chain-state-${id}`}>
            {text(CHAIN_STATE_KEY[closed])}
          </span>
        </p>
        <Disagreement checked={checked} copy={copy} />
      </li>
    );
  }
  const mine = r.creator.toLowerCase() === viewer.toLowerCase();
  const lend = r.offerType === OFFER_TYPE_LENDER;
  const kind = KIND_KEY[r.kind];
  return (
    <li className="card" data-offer-id={id} data-testid={`book-row-${id}`}>
      <p className="row-head">
        <Link to={`/offers/${id}`} data-testid={`book-link-${id}`}>
          {offerLine(r, meta, copy)}
        </Link>
      </p>
      <p className="tier-b">
        {r.assetType === ASSET_ERC20 ? format(lend ? 'offerBook.collateralAsked' : 'offerBook.collateralPledged', { collateral: collateralWords(r, meta, format) }) : text('offerBook.noCollateral')}
      </p>
      <p className="tier-b">
        {mine ? text('offerBook.byYou') : format('offerBook.byCreator', { address: shortAddress(r.creator) })}
        {r.expiresAt > 0n && !expired && <> · {format('home.offerExpires', { when: formatUtc(Number(r.expiresAt)) })}</>}
      </p>
      <p className="row-badges">
        {expired && (
          <span className="badge" data-testid={`book-expired-${id}`}>
            {text('offerBook.tagExpired')}
          </span>
        )}
        {kind !== undefined && <span className="badge">{text(kind)}</span>}
        {r.moved === true && <span className="badge">{text('offerBook.tagMoved')}</span>}
        {r.makerTerms === 'not-current' && (
          <span className="badge" data-testid={`book-maker-terms-${id}`}>
            {text(mine ? 'offerBook.tagYouNotCurrent' : 'offerBook.tagMakerNotCurrent')}
          </span>
        )}
      </p>
      {checked.disagrees.length > 0 && <Disagreement checked={checked} copy={copy} />}
      {checked.status === 'unread' && (
        <p className="tier-a" role="note" data-testid={`book-unchecked-${id}`}>
          {text('offerBook.chainUncheckedRow')}
        </p>
      )}
    </li>
  );
}
