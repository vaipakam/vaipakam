/**
 * #4102 — what a row stands on before its review: whether the token can be
 * collateral here, which of the wallet's Auto-lends on the pair the row
 * changes or starts, the figures recorded for it, and what serves the pair
 * now. Read through the wallet's own connection, so the form states facts
 * and never a guess.
 */
import { useQueries } from '@tanstack/react-query';
import type { PublicClient } from 'viem';
import { getDeployment } from '@vaipakam/contracts/deployments';
import { openByPauses, readNetworkFacts, readTokenFacts, type FactRow, type TokenFacts } from '@vaipakam/lib/assetFacts';
import type { OwnStateClient } from '../../chain/ownRail';
import { INTENT_VIEW, inputFromIntent, readAssetFacts, readIntent, stoppedRecord, type AssetFacts, type IntentRecord } from '../autolend/autoLend';
import { readInstantSlotForChange, readPairAvailability, readRelendState, readRollRunner, type InstantAvailability, type InstantSlotRecord, type RelendState } from '../autolend/preset';
import type { RunnerState } from '../keepers/keeperSteps';
import { readStandard, type Standard } from '../nft/nft';
import type { IntentSummary } from '../offers/intents';
import { readMaxDurationDays } from '../post/postReview';
import { ownKey } from '../reads/identityKey';
import { ownRefreshIntervalMs } from '../reads/refreshPolicy';
import { useVisible } from '../reads/useVisible';
import type { IndexerClient } from '../reads/world/indexerClient';
import type { RowBase } from './plan';

type Hex = `0x${string}`;

const wrappedNative = (chainId: number): Hex | null => (getDeployment(chainId)?.weth as Hex | undefined) ?? null;

/** What the whole form stands on, for one lending asset. */
export interface SetupStart {
  standard: Standard;
  facts: AssetFacts;
  maxDays: number;
  token: TokenFacts;
  roll: RunnerState;
}

export async function readSetupStart(c: PublicClient, chainId: number, diamond: Hex, account: Hex, lending: Hex, indexer: IndexerClient): Promise<SetupStart> {
  const [standard, facts, maxDays, roll] = await Promise.all([
    readStandard(c, lending),
    readAssetFacts(c, diamond, account, lending),
    readMaxDurationDays(c, diamond),
    readRollRunner(indexer, chainId, diamond),
  ]);
  const network = await readNetworkFacts(c, diamond, facts.blockNumber);
  return { standard, facts, maxDays: Number(maxDays), token: await readTokenFacts(c, diamond, lending, wrappedNative(chainId), network), roll };
}

/** Which Auto-lend a row acts on: its slot, and whether it changes a running
 *  one. `several` when more than one runs on the pair: which of them to
 *  change is a choice this form does not ask, so the row is refused. */
export type RowSlot = { kind: 'one'; slot: number; change: boolean } | { kind: 'several'; count: number };

export function rowSlot(running: readonly Pick<IntentSummary, 'collateralAsset' | 'slot'>[], collateral: Hex): RowSlot {
  const mine = running.filter((s) => s.collateralAsset.toLowerCase() === collateral.toLowerCase());
  if (mine.length > 1) return { kind: 'several', count: mine.length };
  return mine.length === 1 ? { kind: 'one', slot: Number(mine[0]!.slot), change: true } : { kind: 'one', slot: 0, change: false };
}

export interface RowStart {
  standard: Standard;
  slot: RowSlot;
  /** The recorded Auto-lend the row replaces: the running one it changes, or
   *  the stopped one it starts again; null when there is none. */
  record: IntentRecord | null;
  lent: bigint;
  /** The running one's instant-market choices; null when not running, or
   *  when `consentsUnread` says they could not be read. */
  consents: InstantSlotRecord | null;
  consentsUnread: boolean;
  relend: RelendState;
  instant: InstantAvailability;
  token: TokenFacts;
}

export async function readRowStart(c: PublicClient, chainId: number, diamond: Hex, account: Hex, lending: Hex, collateral: Hex): Promise<RowStart> {
  const blockNumber = await c.getBlockNumber();
  const read = <T>(functionName: string, args: readonly unknown[]) => c.readContract({ address: diamond, abi: INTENT_VIEW, functionName, args, blockNumber }) as Promise<T>;
  const [standard, running, network, instant] = await Promise.all([
    readStandard(c, collateral),
    read<readonly IntentSummary[]>('getOwnerAssetSlots', [account, lending]),
    readNetworkFacts(c, diamond, blockNumber),
    readPairAvailability(c, diamond, lending, collateral, blockNumber),
  ]);
  const slot = rowSlot(running, collateral);
  const n = slot.kind === 'one' ? slot.slot : 0;
  const change = slot.kind === 'one' && slot.change;
  const [record, lent, consents, relend, token] = await Promise.all([
    readIntent(c, diamond, account, lending, collateral, n, blockNumber),
    read<bigint>('getLenderIntentLivePrincipal', [account, lending, collateral, n]),
    change ? readInstantSlotForChange(c, diamond, account, lending, collateral, n, blockNumber).catch(() => null) : Promise.resolve(null),
    readRelendState(c, diamond, account, lending, collateral, n),
    readTokenFacts(c, diamond, collateral, wrappedNative(chainId), network),
  ]);
  return { standard, slot, record: change ? record : stoppedRecord(record), lent, consents, consentsUnread: change && consents === null, relend, instant, token };
}

/** What the row opens on, in the figures the form types. */
export function rowBase(start: RowStart, decimals: number): RowBase {
  return {
    input: start.record === null ? null : inputFromIntent(start.record, decimals),
    consents: start.consents === null ? null : { fills: start.consents.fills, takeover: start.consents.takeover },
  };
}

export type RowRead = { state: 'reading' } | { state: 'failed'; error: string; retry: () => void } | { state: 'ready'; start: RowStart; readAt: number };

/** Every row's start, one read each, so adding or changing a collateral
 *  leaves the others as they are. */
export function useRowStarts(own: OwnStateClient, diamond: Hex, lending: Hex | null, collaterals: readonly (Hex | null)[]): RowRead[] {
  const interval = ownRefreshIntervalMs(useVisible());
  const wanted = [...new Set(collaterals.flatMap((a) => (a === null ? [] : [a.toLowerCase() as Hex])))];
  const queries = useQueries({
    queries: wanted.map((coll) => ({
      queryKey: ownKey({ chainId: own.chainId, account: own.account }, 'setupLending', 'row', lending?.toLowerCase() ?? 'none', coll),
      queryFn: () => own.read((c) => readRowStart(c, own.chainId, diamond, own.account, lending!, coll)),
      enabled: lending !== null && lending.toLowerCase() !== coll,
      refetchInterval: interval,
      refetchIntervalInBackground: false,
      staleTime: 0,
      retry: 1,
    })),
  });
  return collaterals.map((a): RowRead => {
    const q = a === null ? undefined : queries[wanted.indexOf(a.toLowerCase() as Hex)];
    if (q === undefined) return { state: 'reading' };
    if (q.data !== undefined) return { state: 'ready', start: q.data.value, readAt: q.dataUpdatedAt };
    return q.status === 'error' ? { state: 'failed', error: (q.error as Error).message, retry: () => void q.refetch() } : { state: 'reading' };
  });
}

/** Whether new Auto-lend loans can open on the pair now, as far as the
 *  tokens themselves say; the network's own switches are the form's. */
export type PairRoute = 'open' | 'asset-paused' | 'no-new-loans' | 'unknown';

const isOn = (r: FactRow<boolean>) => r.read && r.value;

export function pairRoute(lending: Pick<TokenFacts, 'network' | 'assetPaused'>, collateral: Pick<TokenFacts, 'network' | 'assetPaused' | 'liquid' | 'limit'>): PairRoute {
  if (isOn(lending.assetPaused) || isOn(collateral.assetPaused)) return 'asset-paused';
  // The opening limit binds liquid collateral only; a loan against a token
  // the platform does not price opens on both sides' consent instead.
  if (isOn(collateral.liquid) && collateral.limit.read && collateral.limit.value.capBps === 0) return 'no-new-loans';
  const known = openByPauses(lending) !== null && openByPauses(collateral) !== null && collateral.liquid.read && (!collateral.liquid.value || collateral.limit.read);
  return known ? 'open' : 'unknown';
}
