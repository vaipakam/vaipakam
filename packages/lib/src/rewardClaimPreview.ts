/**
 * What an interaction-reward claim made now would do, as the protocol answers
 * it: pay an exact amount, run without paying (it moves on), wait for a named
 * day, or do nothing. One model for both apps.
 *
 * The answer is the claim ITSELF, run as a preview: the protocol's simulation
 * entry performs the claim and always reverts, carrying what it would pay in
 * its revert data. Any other revert is the claim's own refusal.
 */
import { BaseError, ContractFunctionRevertedError, decodeErrorResult, parseAbi, type Abi, type PublicClient } from 'viem';
import { InteractionRewardsLensFacetABI, RewardClaimFacetABI } from '@vaipakam/contracts/abis';
import { extractRevertData } from './revertData';

type Hex = `0x${string}`;
export type PreviewClient = Pick<PublicClient, 'getBlockNumber' | 'readContract' | 'simulateContract'>;

const CLAIM = RewardClaimFacetABI as Abi;
const LENS = InteractionRewardsLensFacetABI as Abi;

/** #1787 — the part of the wallet's reward entries a claim made now reads:
 *  index positions `from` to `to` (exclusive) of `total`. A claim reads at
 *  most one window and then moves it on, so a wallet with more entries than
 *  a window holds is served over several claims. */
export interface ClaimWindow {
  from: bigint;
  to: bigint;
  total: bigint;
}

/** What a claim made now would do, as the protocol answers it. */
export type PendingRewards =
  /** The simulated claim: exactly what it pays, as of block `atBlock`.
   *  `fromDay`/`toDay` are 0 when the claim pays from its reward entries
   *  only and walks no separate day range. `window` is the part of the
   *  wallet's entries it reads, read at the same block; absent where the
   *  Diamond predates the claim window (#1787), whose claim reads them all. */
  | { kind: 'exact'; amount: bigint; fromDay: bigint; toDay: bigint; atBlock: bigint; window?: ClaimWindow }
  /** Nothing to claim on this chain, every entry read. */
  | { kind: 'none' }
  /** A day the claim needs is not ready yet: its global figures have not
   *  landed (`global`) or its funding has not been delivered (`delivery`).
   *  `atBlock` is the preview's block, so why the day waits is read at the
   *  same state. */
  | { kind: 'waiting'; day: bigint; why: 'global' | 'delivery'; atBlock: bigint }
  /** What pays the claim is not available now: the programme's pool
   *  is paid out in full (`pool-exhausted`, the one that does not lift), or
   *  what is left of it or of the recycled VPFI is reserved for pending
   *  settlements (`pool-reserved`, `recycled-reserved`), or the VPFI held
   *  here does not cover the claim's fresh part (`backing`, with the claim's
   *  need and what is available, as the protocol measured them). */
  | { kind: 'short'; why: 'pool-exhausted' | 'pool-reserved' | 'recycled-reserved' | 'backing'; needed: bigint | null; available: bigint | null }
  /** The programme has not started on this chain. */
  | { kind: 'not-started' }
  /** The global pause stops every claim. */
  | { kind: 'paused' }
  /** The sanctions screen refuses this wallet's claim. */
  | { kind: 'barred' }
  /** Any other refusal, named by its error. */
  | { kind: 'refused'; code: string };

/** The revert a read answered with: its error name and arguments. */
export interface Reverted {
  errorName: string;
  args: readonly unknown[];
}

/** The errors the preview can answer with: the claim facet's own, plus the
 *  pause, the sanctions screen and an entry the network does not have. */
const PREVIEW_ERRORS = [
  ...CLAIM,
  ...parseAbi(['error SanctionedAddress(address who)', 'error EnforcedPause()', 'error FunctionDoesNotExist()']),
] as Abi;

/**
 * The decoded revert, when `e` is a contract revert whose reason this source
 * reported; null when the call never reached the contract (a source outage)
 * or the source dropped the reason, so the own rail asks the next source. The revert bytes are
 * read wherever the provider put them (a structured field, or quoted in the
 * wallet's message text, as some wallets do), so a wallet that drops the
 * structured field still yields the figure.
 */
export function revertOf(e: unknown): Reverted | null {
  const data = extractRevertData(e) as Hex | undefined;
  if (data) {
    // A wallet's text can name the selector before it quotes the whole
    // payload, so every hex run it reported is tried, longest first.
    for (const candidate of [data, ...quotedHex(e)]) {
      try {
        const d = decodeErrorResult({ abi: PREVIEW_ERRORS, data: candidate });
        return { errorName: d.errorName, args: (d.args ?? []) as readonly unknown[] };
      } catch {
        /* not a whole payload of a known error */
      }
    }
    return { errorName: data.slice(0, 10), args: [] };
  }
  if (!(e instanceof BaseError)) return null;
  const r = e.walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null;
  if (!r) return null;
  // A revert this source reported without its reason (some wallets drop the
  // revert bytes) is not an answer: null, so the read moves to the next
  // source instead of showing an unidentified refusal.
  const name = r.data?.errorName ?? r.signature;
  return name ? { errorName: name, args: (r.data?.args ?? []) as readonly unknown[] } : null;
}

/** Every ABI-shaped hex run in the error's messages along its causes,
 *  longest first. */
function quotedHex(e: unknown): Hex[] {
  const found: Hex[] = [];
  let node: unknown = e;
  for (let depth = 0; node && typeof node === 'object' && depth < 6; depth++) {
    const n = node as { message?: unknown; details?: unknown; cause?: unknown };
    for (const t of [n.message, n.details]) {
      if (typeof t !== 'string') continue;
      for (const m of t.match(/0x[0-9a-fA-F]+/g) ?? []) if (m.length > 10 && (m.length - 10) % 64 === 0) found.push(m as Hex);
    }
    node = n.cause;
  }
  return [...new Set(found)].sort((a, b) => b.length - a.length);
}

/** The simulation's answer, from its revert. Pure, so the rule is tested once. */
export function pendingFromRevert(r: Reverted, atBlock: bigint): PendingRewards {
  const [a, b, c] = r.args as readonly bigint[];
  switch (r.errorName) {
    case 'InteractionRewardsSimulation':
      return { kind: 'exact', amount: a!, fromDay: b!, toDay: c!, atBlock };
    case 'NoInteractionRewardsToClaim':
      return { kind: 'none' };
    case 'InteractionDayGlobalNotFinalized':
      return { kind: 'waiting', day: a!, why: 'global', atBlock };
    case 'InteractionDayAwaitingDelivery':
      return { kind: 'waiting', day: a!, why: 'delivery', atBlock };
    case 'InteractionPoolExhausted':
      return { kind: 'short', why: 'pool-exhausted', needed: null, available: null };
    case 'InteractionPoolReservedShortfall':
      return { kind: 'short', why: 'pool-reserved', needed: a!, available: b! };
    case 'RecycleBucketReservedShortfall':
      return { kind: 'short', why: 'recycled-reserved', needed: a!, available: b! };
    case 'InteractionRewardBackingShort':
    case 'DeliveredFreshShortfall':
      return { kind: 'short', why: 'backing', needed: a!, available: b! };
    case 'InteractionEmissionsNotStarted':
    case 'VPFITokenNotSet':
      return { kind: 'not-started' };
    case 'EnforcedPause':
      return { kind: 'paused' };
    case 'SanctionedAddress':
      return { kind: 'barred' };
    default:
      return { kind: 'refused', code: r.errorName };
  }
}

/**
 * Run the claim as a preview through `client`. A revert is the answer; a
 * source that could not run the call at all throws, so the own rail moves
 * to its next source and, when none can, the read fails (and the page falls
 * says it could not be read). `venue` is the delivery the claim will ask for.
 */
export async function readPendingRewards(
  client: PreviewClient,
  diamond: Hex,
  account: Hex,
  venue: number,
): Promise<PendingRewards> {
  // Pinned to one block, so the answer says which chain state it describes
  // (a finished claim's remainder is told from a read taken before it).
  // Uncached: a refresh right after a claim must not reuse a block number
  // read before it.
  const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
  try {
    await client.simulateContract({ address: diamond, abi: CLAIM, functionName: 'simulateClaimInteractionRewards', args: [account, venue], account, blockNumber });
  } catch (e) {
    const r = revertOf(e);
    if (!r) throw e;
    const p = pendingFromRevert(r, blockNumber);
    if (p.kind !== 'exact') return p;
    const window = await readClaimWindow(client, diamond, account, blockNumber);
    return window ? { ...p, window } : p;
  }
  // The entry always reverts; a success means this is not that entry.
  throw new Error('the claim preview returned instead of answering');
}

/** The network has no such entry (its Diamond routes none). */
export function isAbsent(r: Reverted | null): boolean {
  return r?.errorName === 'FunctionDoesNotExist';
}

/** #1787 — the claim window at `blockNumber`, or null where the Diamond
 *  routes no such view (it predates the window, and its claim reads every
 *  entry). Any other failure is thrown, so the own rail tries its next
 *  source rather than reporting a window it did not read. */
async function readClaimWindow(client: PreviewClient, diamond: Hex, account: Hex, blockNumber: bigint): Promise<ClaimWindow | null> {
  try {
    const [from, to, total] = (await client.readContract({ address: diamond, abi: LENS, functionName: 'getRewardClaimWindow', args: [account], blockNumber })) as readonly [bigint, bigint, bigint, bigint];
    return { from, to, total };
  } catch (e) {
    if (isAbsent(revertOf(e))) return null;
    throw e;
  }
}

/** #1787 — whether a claim made now reads only part of the wallet's reward
 *  entries. Pure, so the rule is tested once. */
export function readsPartOfEntries(p: PendingRewards | null): p is Extract<PendingRewards, { kind: 'exact' }> & { window: ClaimWindow } {
  return p?.kind === 'exact' && p.window !== undefined && p.window.to - p.window.from < p.window.total;
}

/** Whether a claim made now would run, whatever it pays: the protocol refuses
 *  a claim that would do nothing, so one that runs paying nothing still moves
 *  the wallet's claim on. Never derived from the amount. Pure. */
export function claimRuns(p: PendingRewards | null): p is Extract<PendingRewards, { kind: 'exact' }> {
  return p?.kind === 'exact';
}

/** #1787 — a claim that pays nothing and reads only part of the entries:
 *  its one certain effect is to move the claim on to the next part. A wallet
 *  whose entries have nothing claimable anywhere would get this answer on
 *  every claim, so it is never offered as "claim again". Pure. */
export function onlyMovesOn(p: PendingRewards | null): boolean {
  return readsPartOfEntries(p) && p.amount === 0n;
}
