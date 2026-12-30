import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { positionTokenShortLabel } from '@vaipakam/lib/positionTokenId';
import type { SupportedChain } from '../../chain/chains';
import { statedKey } from '../../shared/activity/activity';
import { kindKey } from '../../shared/activity/useWalletActivity';
import {
  SEARCH_SPAN,
  newestFirst,
  nextWindow,
  readWindow,
  searchedPercent,
  soldLoansFound,
  type ChainHit,
  type SearchState,
} from '../../shared/activity/chainSearch';
import { useCopy, type CopyAccess } from '../../shared/copy/useCopy';
import { positionNftForDiamond } from '../../shared/positions/positionNft';
import { clientFor } from '../../shared/reads/chainRead';
import { rememberIds } from '../../shared/reads/rememberedIds';

type Hex = `0x${string}`;

/** One retry for a window before the search stops and says where. */
const WINDOW_TRIES = 2;

function initial(chain: SupportedChain): SearchState {
  return { status: 'idle', head: null, floor: BigInt(chain.deployBlock), searchedFrom: null, hits: [], received: [], unreadable: 0, error: null };
}

/** The PositionNFT of the chain's Diamond, or null when its record names
 *  none (received tokens then cannot be searched, and the page says so). */
function nftOf(chain: SupportedChain): Hex | null {
  try {
    return positionNftForDiamond(chain.diamondAddress).nft;
  } catch {
    return null;
  }
}

/**
 * The search, run window by window while the page is open. Stop takes
 * effect between windows; Continue resumes below the lowest block searched,
 * at the same pinned head.
 */
function useChainSearch(chain: SupportedChain, wallet: Hex) {
  const [state, setState] = useState<SearchState>(() => initial(chain));
  const run = useRef(0);
  useEffect(
    () => () => {
      run.current += 1;
    },
    [],
  );

  const go = useCallback(async () => {
    const mine = ++run.current;
    const c = clientFor(chain);
    const nft = nftOf(chain);
    let s = state.status === 'idle' ? initial(chain) : state;
    const set = (next: SearchState) => {
      s = next;
      if (run.current === mine) setState(next);
    };
    // Running first, so the head read shows its progress line and Stop, and
    // the Start button is gone while it waits.
    set({ ...s, status: 'running', error: null });
    try {
      if (s.head === null) {
        const head = await c.getBlockNumber();
        if (run.current !== mine) return;
        set({ ...s, head, searchedFrom: head + 1n });
      }
    } catch (e) {
      set({ ...s, status: 'failed', error: (e as Error).message });
      return;
    }
    for (;;) {
      if (run.current !== mine) return;
      const w = nextWindow(s.searchedFrom!, s.floor);
      if (w === null) {
        set({ ...s, status: 'done' });
        return;
      }
      let finds = null;
      let lastError: Error | null = null;
      for (let i = 0; i < WINDOW_TRIES && finds === null; i++) {
        try {
          finds = await readWindow(c, chain.diamondAddress, nft, wallet, w.from, w.to);
        } catch (e) {
          lastError = e as Error;
        }
      }
      if (run.current !== mine) return;
      if (finds === null) {
        set({ ...s, status: 'failed', error: lastError?.message ?? '' });
        return;
      }
      const hits = [...s.hits, ...finds.hits].sort(newestFirst);
      const sold = soldLoansFound(finds.hits);
      if (sold.length > 0) rememberIds({ kind: 'sold', chainId: chain.chainId, diamond: chain.diamondAddress, wallet }, sold);
      set({ ...s, searchedFrom: w.from, hits, received: [...s.received, ...finds.received].sort(newestFirst), unreadable: s.unreadable + finds.unreadable });
    }
  }, [chain, wallet, state]);

  const stop = useCallback(() => {
    run.current += 1;
    setState((s) => (s.status === 'running' ? { ...s, status: 'stopped' } : s));
  }, []);

  return { state, go, stop, nft: nftOf(chain) };
}

/**
 * #4427 A4 — the activity page's search of the chain, offered while the index
 * cannot be read or may leave records out (`indexAnswers`). It says what it searches, how far it has got, what it
 * cannot find, and where it stopped; it signs nothing.
 */
export function ChainSearch({ chain, wallet, indexAnswers }: { chain: SupportedChain; wallet: Hex; indexAnswers: boolean }) {
  const copy = useCopy();
  const { text, format } = copy;
  const { state: s, go, stop, nft } = useChainSearch(chain, wallet);
  const pct = String(searchedPercent(s));
  const head = s.head === null ? '' : s.head.toString();
  const from = s.searchedFrom === null ? '' : s.searchedFrom.toString();
  return (
    <div className="activity-chain-search" data-testid="activity-chain-search">
      <h3>{text('activity.chainSearch.title')}</h3>
      <p className="tier-b">{format(indexAnswers ? 'activity.chainSearch.leadShort' : 'activity.chainSearch.lead', { span: SEARCH_SPAN.toString() })}</p>
      <p className="tier-b">{text('activity.chainSearch.limits')}</p>
      {nft === null && <p className="tier-a">{text('activity.chainSearch.noNft')}</p>}
      {s.status === 'idle' && (
        <button type="button" className="btn" onClick={() => void go()} data-testid="activity-chain-search-start">
          {text('activity.chainSearch.start')}
        </button>
      )}
      {s.status === 'running' && (
        <>
          <p className="tier-b" data-testid="activity-chain-search-progress" aria-live="polite">
            {s.head === null ? text('activity.chainSearch.starting') : format('activity.chainSearch.progress', { from, head, floor: s.floor.toString(), pct })}
          </p>
          <button type="button" className="btn" onClick={stop} data-testid="activity-chain-search-stop">
            {text('activity.chainSearch.stop')}
          </button>
        </>
      )}
      {s.status === 'stopped' && (
        <>
          <p className="tier-a" data-testid="activity-chain-search-stopped">
            {format('activity.chainSearch.stopped', { from, head, pct })}
          </p>
          <button type="button" className="btn" onClick={() => void go()} data-testid="activity-chain-search-continue">
            {text('activity.chainSearch.continue')}
          </button>
        </>
      )}
      {s.status === 'failed' && (
        <>
          <p className="tier-a" data-testid="activity-chain-search-failed">
            {s.head === null ? format('activity.chainSearch.failedStart', { reason: s.error ?? '' }) : format('activity.chainSearch.failed', { from, head, reason: s.error ?? '' })}
          </p>
          <button type="button" className="btn" onClick={() => void go()} data-testid="activity-chain-search-continue">
            {text(s.head === null ? 'activity.chainSearch.start' : 'activity.chainSearch.continue')}
          </button>
        </>
      )}
      {s.status === 'done' && (
        <p className="tier-b" data-testid="activity-chain-search-done">
          {format('activity.chainSearch.done', { floor: s.floor.toString(), head })}
        </p>
      )}
      {s.unreadable > 0 && <p className="tier-a">{format('activity.chainSearch.unreadable', { count: String(s.unreadable) })}</p>}
      {s.status !== 'idle' && s.head !== null && s.hits.length === 0 && s.received.length === 0 && (
        <p className="tier-b" data-testid="activity-chain-search-none">
          {text(s.status !== 'done' ? 'activity.chainSearch.noneYet' : s.unreadable > 0 ? 'activity.chainSearch.noneDecoded' : 'activity.chainSearch.noneAll')}
        </p>
      )}
      {s.received.length > 0 && (
        <>
          <h4>{text('activity.chainSearch.receivedTitle')}</h4>
          <ul className="rows" data-testid="activity-chain-search-received">
            {s.received.map((r) => (
              <li key={`${r.blockNumber}:${r.tokenId}`} className="card activity-row">
                {format('activity.chainSearch.received', {
                  token: positionTokenShortLabel(r.tokenId, chain.chainId, chain.name) ?? r.tokenId.toString(),
                  block: r.blockNumber.toString(),
                })}
                {r.txHash !== null && (
                  <>
                    {' · '}
                    <a href={`${chain.blockExplorer}/tx/${r.txHash}`} target="_blank" rel="noreferrer">
                      {text('activity.viewTx')}
                    </a>
                  </>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {s.hits.length > 0 && (
        <ul className="rows activity-list" data-testid="activity-chain-search-hits">
          {s.hits.map((h) => (
            <HitLine key={`${h.blockNumber}:${h.logIndex}`} hit={h} chain={chain} copy={copy} />
          ))}
        </ul>
      )}
    </div>
  );
}

function HitLine({ hit: h, chain, copy }: { hit: ChainHit; chain: SupportedChain; copy: CopyAccess }) {
  const { text, format } = copy;
  const key = kindKey(h.kind);
  const line =
    h.stated !== null ? text(statedKey(h.kind, h.stated)) : key === null ? format('activity.unknownKind', { kind: h.kind }) : text(key);
  return (
    <li className="card activity-row" data-kind={h.kind}>
      <p>
        {line}
        {h.loanId !== null && (
          <>
            {' '}
            <Link to={`/positions/${h.loanId.toString()}`}>{format('activity.openLoan', { id: h.loanId.toString() })}</Link>
          </>
        )}
        {h.offerId !== null && (
          <>
            {' '}
            <Link to={`/offers/${h.offerId.toString()}`}>{format('activity.openOffer', { id: h.offerId.toString() })}</Link>
          </>
        )}
      </p>
      <p className="tier-b">
        {format('activity.chainSearch.inBlock', { block: h.blockNumber.toString() })}
        {h.txHash !== null && (
          <>
            {' · '}
            <a href={`${chain.blockExplorer}/tx/${h.txHash}`} target="_blank" rel="noreferrer">
              {text('activity.viewTx')}
            </a>
          </>
        )}
      </p>
    </li>
  );
}
