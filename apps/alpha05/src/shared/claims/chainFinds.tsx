/**
 * #4427 A1 + A2 — what the claims lists read from the chain when the index
 * cannot name a wallet's loans (it failed, this build reads none, or it
 * listed only the most recent history).
 *
 * Two sources, each only widening what is read (every row is still read
 * from the chain as its withdrawal reads it): the position tokens the
 * wallet holds (`positionWalk.ts`), and the numbers this browser has shown
 * the wallet before (`rememberedIds.ts`). The note says what was read and
 * what this way cannot find, so a missing row is never read as "nothing
 * owed".
 */
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { PublicClient } from 'viem';
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { useCopy } from '../copy/useCopy';
import { WhyLink } from '../help/WhyLink';
import { forReader } from '../protection/managedCopy';
import { ownKey } from '../reads/identityKey';
import { mapLimit } from '../reads/mapLimit';
import { borrowedLoanIds, soldLoanIds, walkComplete, walkPositionTokens, type PositionWalk } from '../reads/positionWalk';
import { parseRemembered, rememberedRaw, rememberIds, subscribeRemembered, type RememberedKind, type RememberScope } from '../reads/rememberedIds';
import { readBorrowingOf } from './reserve';

type Hex = `0x${string}`;

/** How often the walk is read again while the index is short. */
const WALK_POLL_MS = 120_000;
/** Borrowings looked up at once. */
const BORROWING_READS = 12;

export interface ChainWalkResult {
  walk: PositionWalk;
  /** The numbers the walk names for this list: sold loans, or borrowings. */
  ids: bigint[];
  /** Borrower loans whose borrowing the chain gave no answer for. */
  unanswered: number;
}

/** The walk, turned into the list's numbers. */
export async function readChainWalk(c: PublicClient, kind: RememberedKind, diamond: Hex, wallet: Hex): Promise<ChainWalkResult> {
  const walk = await walkPositionTokens(c, diamond, wallet);
  if (kind === 'sold') return { walk, ids: soldLoanIds(walk), unanswered: 0 };
  const borrowings = await mapLimit(borrowedLoanIds(walk), BORROWING_READS, (loanId) => readBorrowingOf(c, diamond, loanId));
  const ids = [...new Set(borrowings.filter((b): b is bigint => b !== null && b > 0n).map(String))].map(BigInt);
  return { walk, ids, unanswered: borrowings.filter((b) => b === null).length };
}

export interface ChainFinds {
  /** Whether the chain is being read in place of (or beside) the index. */
  active: boolean;
  /** The numbers found on the chain and in this browser, to read. */
  ids: bigint[];
  walk: ChainWalkResult | null;
  walkError: string | null;
  remembered: number;
}

/** The scope this browser keeps a list's numbers under: the account the list
 *  is of (the reader's own, or one they manage). */
function useScope(kind: RememberedKind, account: Hex, chain: SupportedChain): RememberScope {
  return useMemo(() => ({ kind, chainId: chain.chainId, diamond: chain.diamondAddress, wallet: account }), [kind, chain.chainId, chain.diamondAddress, account]);
}

/** Keeps the numbers a list shows something for now, so they are read from
 *  the chain the next time the index cannot name them. */
export function useRememberShown(kind: RememberedKind, own: OwnStateClient, chain: SupportedChain, shownIds: readonly bigint[], account: Hex = own.account): void {
  const scope = useScope(kind, account, chain);
  const shownKey = shownIds.map(String).join(',');
  useEffect(() => {
    if (shownKey !== '') rememberIds(scope, shownKey.split(',').map(BigInt));
  }, [scope, shownKey]);
}

/** The chain's finds for one list of `account`'s, read only while
 *  `indexShort`. */
export function useChainFinds(kind: RememberedKind, own: OwnStateClient, chain: SupportedChain, indexShort: boolean, account: Hex = own.account): ChainFinds {
  const scope = useScope(kind, account, chain);
  // Read through the store's own change signal, so a number remembered while
  // the index stays down (a row just shown, a claim the walk just found) is
  // read too, not only those kept when the outage began.
  const raw = useSyncExternalStore(
    subscribeRemembered,
    () => (indexShort ? rememberedRaw(scope) : null),
    () => null,
  );
  const remembered = useMemo(() => parseRemembered(raw), [raw]);
  const walk = useQuery({
    queryKey: ownKey({ chainId: own.chainId, account: own.account }, 'positionWalk', kind, chain.diamondAddress, account.toLowerCase()),
    queryFn: async () => (await own.read((c) => readChainWalk(c, kind, chain.diamondAddress, account))).value,
    enabled: indexShort,
    refetchInterval: WALK_POLL_MS,
    refetchIntervalInBackground: false,
    staleTime: WALK_POLL_MS / 2,
    retry: 1,
  });
  const ids = indexShort ? [...new Set([...(walk.data?.ids ?? []), ...remembered].map(String))].map(BigInt) : [];
  return {
    active: indexShort,
    ids,
    walk: indexShort ? (walk.data ?? null) : null,
    walkError: indexShort && walk.status === 'error' ? ((walk.error as Error | null)?.message ?? '') : null,
    remembered: remembered.length,
  };
}

/** The note's facts, numbers and text only. React's development build
 *  logs a component's changed props with `JSON.stringify`, which throws on a
 *  bigint, so the note never receives the found ids or the walk itself. */
export interface ChainFindsNoteFacts {
  active: boolean;
  walkError: string | null;
  remembered: number;
  /** Null while the walk has not answered. */
  walk: { read: number; held: number; unanswered: number; partial: boolean } | null;
}

export function chainFindsNoteFacts(finds: ChainFinds): ChainFindsNoteFacts {
  const w = finds.walk;
  return {
    active: finds.active,
    walkError: finds.walkError,
    remembered: finds.remembered,
    walk:
      w === null
        ? null
        : {
            read: w.walk.read,
            held: w.walk.held,
            unanswered: w.walk.unanswered + w.unanswered,
            partial: !walkComplete(w.walk) || w.unanswered > 0,
          },
  };
}

/** What the chain read found, and what it cannot find. `prefix` is the
 *  list's copy block (`sellerClaim` or `reserve`); `managed` the account it
 *  is of when that is not the reader's own. */
export function ChainFindsNote({ finds, prefix, testId, managed = null }: { finds: ChainFindsNoteFacts; prefix: 'sellerClaim' | 'reserve'; testId: string; managed?: Hex | null }) {
  const { text, format } = useCopy();
  if (!finds.active) return null;
  if (finds.walkError !== null) {
    return (
      <p className="tier-a" data-testid={testId}>
        {format(forReader(`${prefix}.chainFailed`, managed), { reason: finds.walkError, remembered: String(finds.remembered) })}
      </p>
    );
  }
  if (finds.walk === null) return <p className="tier-b">{text(forReader(`${prefix}.chainReading`, managed))}</p>;
  const walk = finds.walk;
  return (
    <div data-testid={testId}>
      <WhyLink
        summaryKey={forReader(`${prefix}.chainFound`, managed)}
        detailKey={`${prefix}.chainFoundWhy`}
        vars={{ read: String(walk.read), remembered: String(finds.remembered) }}
      />
      {walk.partial && <p className="tier-a">{format(forReader(`${prefix}.chainPartial`, managed), { held: String(walk.held), read: String(walk.read), unanswered: String(walk.unanswered) })}</p>}
    </div>
  );
}
