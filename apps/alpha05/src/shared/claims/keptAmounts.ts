/**
 * #3744 — offer amounts set apart for the holder of an offer's position
 * token. An open offer belongs to whoever holds its position token. When a
 * step someone else sent returns part of an offer and that holder cannot be
 * paid at that moment, the protocol sets the amount apart in the offer
 * creator's vault, for the token, out of the creator's reach.
 * `collectOfferRefund` moves it into the vault of the token's holder, as
 * free balance.
 *
 * The index only names the lines, one per token, asset and id (candidates
 * widen, never decide). Each is then read from the chain: what is set apart
 * (`getOfferRefundHeld`), and who holds the token (`holderOf` on the
 * PositionNFT, which answers for a closed offer's retired token too), and
 * the protocol's dry run is the last word on whether it can be collected.
 *
 * Anyone can post an offer in any token and hand its position over, so a
 * line's token is never vouched for here: each is shown with its address and
 * its trust tier.
 */
import { getAddress, isAddress, parseEventLogs, type Abi, type Log, type PublicClient } from 'viem';
import { OfferCancelFacetABI, PositionNFTABI, VaultOutflowFacetABI } from '@vaipakam/contracts/abis';
import type { CopyAccess } from '../copy/useCopy';
import { closed, OPEN, unknownVerdict, type Refusal, type Verdict } from '../eligibility/types';
import { positionNftForDiamond } from '../positions/positionNft';
import { forReader } from '../protection/managedCopy';
import type { Acting } from '../protection/manager';
import { OFFER_HOLDER } from '../protection/payout';
import { answerOrNull } from '../reads/answer';
import { IndexerUnavailable, type IndexerClient } from '../reads/world/indexerClient';
import { frozenRefusal, type FrozenState } from '../sanctions/posture';

type Hex = `0x${string}`;

export const OFFER_CANCEL = OfferCancelFacetABI as Abi;
const OUTFLOW = VaultOutflowFacetABI as Abi;
const NFT = PositionNFTABI as Abi;

/** ERC-20, ERC-721, ERC-1155, as `collectOfferRefund` takes them. */
export type KeptKind = 0 | 1 | 2;

/** One line the index names: what one `collectOfferRefund` call takes. */
export interface KeptLine {
  positionToken: bigint;
  offerId: bigint;
  /** Null when the index does not know what kind of asset it is; the call
   *  needs it, so nothing is offered then. */
  kind: KeptKind | null;
  asset: Hex;
  tokenId: bigint;
  /** When it was set apart, in unix seconds; null when not stated. */
  heldSince: number | null;
}

/** How many index pages one run of the discovery walks. */
const MAX_PAGES = 10;

export function keptLineId(l: Pick<KeptLine, 'positionToken' | 'asset' | 'tokenId'>): string {
  return `${l.positionToken}-${l.asset.toLowerCase()}-${l.tokenId}`;
}

const badShape = (what: string) => new IndexerUnavailable('shape', `The indexer's list of kept offer amounts has ${what}.`);

function whole(v: unknown, what: string): bigint {
  if ((typeof v === 'string' && /^\d+$/.test(v)) || (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0)) return BigInt(v);
  throw badShape(`no readable ${what}`);
}

/** One row of the answer. A row that cannot be read fails the whole list:
 *  leaving it out would show the rest as all there is. */
function lineOf(row: unknown): KeptLine {
  const r = (row ?? {}) as Record<string, unknown>;
  if (typeof r.asset !== 'string' || !isAddress(r.asset, { strict: false })) throw badShape('no readable asset');
  const k = r.assetKind;
  if (k !== null && k !== 0 && k !== 1 && k !== 2) throw badShape('an unknown asset kind');
  return {
    positionToken: whole(r.positionTokenId, 'position token'),
    offerId: whole(r.offerId, 'offer'),
    kind: k,
    asset: getAddress(r.asset),
    tokenId: whole(r.tokenId, 'token id'),
    heldSince: typeof r.heldSince === 'number' && Number.isSafeInteger(r.heldSince) && r.heldSince > 0 ? r.heldSince : null,
  };
}

/** One run over the index's list. `next` is where the following run begins;
 *  `complete` is false when there may be more, whether or not the index says
 *  where. */
export interface KeptRun {
  lines: KeptLine[];
  complete: boolean;
  next: string | null;
}

/** How long until the index is asked again, for a list of `runs` runs. Asking
 *  again repeats every run, so a list opened further is asked less often but
 *  never stops: a newer amount always comes into view by itself. */
export function keptPollMs(runs: number): number {
  return 60_000 * Math.max(1, runs);
}

/** One line per token, asset and id over every run read so far. */
export function keptLines(runs: readonly KeptRun[]): KeptLine[] {
  return [...new Map(runs.flatMap((r) => r.lines).map((l) => [keptLineId(l), l])).values()];
}

/** What the index lists for `holder`, over up to ten of its pages from
 *  `from` (null: the newest). Anyone can add lines, so a run that stops
 *  short always gives the place to go on from, and an old amount stays
 *  reachable behind any number of newer ones. Throws when the
 *  index does not answer, or answers for another holder or chain, so the
 *  surface states that instead of an empty list. */
export async function discoverKeptLines(indexer: IndexerClient, chainId: number, holder: Hex, from: string | null = null): Promise<KeptRun> {
  const lines = new Map<string, KeptLine>();
  let before = from;
  for (let page = 0; page < MAX_PAGES; page++) {
    const q = new URLSearchParams({ chainId: String(chainId) });
    if (before !== null) q.set('before', before);
    const res: { chainId?: unknown; address?: unknown; kept?: unknown; truncated?: unknown; nextBefore?: unknown } = await indexer.getJson(`/offers/kept-amounts/${holder}?${q.toString()}`);
    if (Number(res.chainId) !== chainId || String(res.address).toLowerCase() !== holder.toLowerCase()) throw badShape('another holder’s answer');
    if (!Array.isArray(res.kept) || typeof res.truncated !== 'boolean') throw badShape('no list');
    for (const row of res.kept as unknown[]) {
      const line = lineOf(row);
      lines.set(keptLineId(line), line);
    }
    const next = typeof res.nextBefore === 'string' && res.nextBefore !== '' ? res.nextBefore : null;
    // The same cursor again would walk one page for ever.
    if (next === null || next === before) return { lines: [...lines.values()], complete: !res.truncated && next === null, next: null };
    before = next;
  }
  return { lines: [...lines.values()], complete: false, next: before };
}

/** A line as the chain has it. */
export interface KeptRow {
  line: KeptLine;
  /** What is set apart now, in base units (a count for an NFT); null when
   *  unread. */
  amount: bigint | null;
  /** Who holds the position token now; null when unread. */
  holder: Hex | null;
}

export async function readKeptRow(c: PublicClient, diamond: Hex, line: KeptLine, blockNumber: bigint): Promise<KeptRow> {
  const [amount, holder] = await Promise.all([
    answerOrNull(c.readContract({ address: diamond, abi: OFFER_CANCEL, functionName: 'getOfferRefundHeld', args: [line.positionToken, line.asset, line.tokenId], blockNumber }) as Promise<bigint>),
    // `holderOf`, never the live-position read: a closed offer's token is
    // retired, and its holder still collects.
    answerOrNull(c.readContract({ address: positionNftForDiamond(diamond).nft as Hex, abi: NFT, functionName: 'holderOf', args: [line.positionToken], blockNumber }) as Promise<Hex>),
  ]);
  return { line, amount, holder };
}

/** Whether the row belongs on `account`'s list: something set apart for a
 *  token it holds, or a read that failed (said so, never dropped). */
export function keptRowShown(row: KeptRow, account: Hex): boolean {
  if (row.amount === 0n) return false;
  return row.holder === null || row.holder.toLowerCase() === account.toLowerCase();
}

/**
 * RB-ELIG for `collectOfferRefund`, in the order it checks: the protocol
 * pause; the token's holder, and whether the caller manages that account
 * (`acting`); the sanctions screen on the caller; then what is set apart.
 * The kind of the asset comes first of the app's own: without it there is no
 * call to make. An outdated Terms acceptance never stops it: what is
 * collected is already the holder's.
 */
export function keptVerdict(
  row: KeptRow,
  account: Hex,
  paused: boolean | null,
  acting: Acting,
  copy: Pick<CopyAccess, 'text'>,
  readAt: number,
  frozen?: FrozenState,
  managed: Hex | null = null,
): Verdict {
  const { text } = copy;
  const refuse = (code: string, reason: string, switchClass: '2' | null = null): Verdict =>
    closed([{ code, reason, reopensAt: null, remedy: null } satisfies Refusal], switchClass, readAt, 'own');
  if (row.line.kind === null) return unknownVerdict(text('kept.kindUnknown'));
  if (paused === null) return unknownVerdict(text('kept.unread'));
  if (paused) return refuse('EnforcedPause', text('kept.paused'), '2');
  if (row.holder === null || acting === 'unread') return unknownVerdict(text('kept.unread'));
  if (row.holder.toLowerCase() !== account.toLowerCase()) return refuse('NotNFTOwner', text(forReader('kept.moved', managed)));
  if (acting === 'other') return refuse('NotAccountManager', text('kept.notManager'));
  if (frozen === 'flagged') return closed([frozenRefusal('flagged', copy)], null, readAt, 'own');
  if (row.amount === null) return unknownVerdict(text('kept.unread'));
  if (row.amount === 0n) return refuse('NothingHeldForOfferToken', text('kept.nothing'));
  return { ...OPEN, readAt, rail: 'own' };
}

/** What the review states, as a key: any change reopens it. */
export function keptRowKey(row: KeptRow): string {
  return [keptLineId(row.line), row.line.kind ?? '?', row.amount ?? '?', row.holder?.toLowerCase() ?? '?'].join('|');
}

// ─── The transaction's own record ─────────────────────────────────────────

type Args = Record<string, unknown>;

/**
 * What the transaction collected for the line into `holder`'s vault: null
 * when the protocol recorded no collection of it. `amount` is what arrived,
 * as the vault movement measured it (a token that charges on a transfer
 * delivers less than what was set apart); null when no movement was found.
 */
export function collectedFrom(logs: readonly Log[], diamond: Hex, line: KeptLine, holder: Hex): { amount: bigint | null } | null {
  const own = logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase());
  const same = (a: Args) => String(a.asset).toLowerCase() === line.asset.toLowerCase() && BigInt(String(a.tokenId ?? 0)) === line.tokenId;
  const said = (parseEventLogs({ abi: OFFER_CANCEL, logs: [...own], eventName: 'OfferRefundCollected', strict: false }) as unknown as { args: Args }[]).some(
    ({ args: a }) => BigInt(String(a.positionToken ?? -1)) === line.positionToken && String(a.holder).toLowerCase() === holder.toLowerCase() && same(a),
  );
  if (!said) return null;
  // A collection's movement names no offer (`ref` 0): its own class is.
  const moved = (parseEventLogs({ abi: OUTFLOW, logs: [...own], eventName: 'VaultOutflow', strict: false }) as unknown as { args: Args }[])
    .map((e) => e.args)
    .filter((a) => Number(a.class_) === OFFER_HOLDER && BigInt(String(a.ref ?? 0)) === 0n && same(a));
  return { amount: moved.length === 0 ? null : moved.reduce((t, a) => t + BigInt(String(a.delivered ?? 0)), 0n) };
}
