/**
 * RB-CONFIDENCE — what a loan claim did, read from its own transaction: the
 * Diamond's claim record for the side (`LenderFundsClaimed` /
 * `BorrowerFundsClaimed`, with the asset and amount it paid from the claim
 * row), a held surplus it paid (`BorrowerSurplusClaimed`), whether the loan
 * settled (`LoanSettled`), and the NFTs that reached the wallet. Read from
 * the logs rather than from the loan afterwards, because a later transaction
 * in the same block can move the loan on.
 */
import { erc721Abi, parseAbi, parseEventLogs, type Abi, type Log } from 'viem';
import { BasketInKindFacetABI, ClaimFacetABI, ClaimPartsFacetABI, RiskMatchLiquidationFacetABI } from '@vaipakam/contracts/abis';
import { ASSET_ERC721, partKind, type ClaimSide, type LaneKind } from './loanClaim';

type Hex = `0x${string}`;

const CLAIM = ClaimFacetABI as Abi;
const MATCH = RiskMatchLiquidationFacetABI as Abi;
const IN_KIND = BasketInKindFacetABI as Abi;
const PARTS = ClaimPartsFacetABI as Abi;
const ERC1155_TRANSFER = parseAbi(['event TransferSingle(address indexed operator, address indexed from, address indexed to, uint256 id, uint256 value)']);

type Args = Record<string, bigint | number | string | boolean | undefined>;

function claimEvents(logs: readonly Log[], diamond: Hex, loanId: bigint, eventName: string, abi: Abi = CLAIM): Args[] {
  const own = logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase());
  const events = parseEventLogs({ abi, logs: [...own], eventName, strict: false }) as unknown as { args: Args }[];
  return events.map((e) => e.args).filter((a) => a.loanId === loanId);
}

export interface ClaimRecord {
  asset: Hex;
  amount: bigint;
  /** The other side had already claimed (or had nothing): the loan settles. */
  bothClaimed: boolean;
}

/** The side's claim record in this transaction, or null when it made none.
 *  It states what this claim paid, never that the side is finished: a
 *  payout whose token refuses stays recorded with the position token live, and
 *  a later claim records again (#4537). Whether the side is finished is read
 *  from the chain (`sideOpen`). */
export function claimRecorded(logs: readonly Log[], diamond: Hex, loanId: bigint, side: ClaimSide): ClaimRecord | null {
  const hit = claimEvents(logs, diamond, loanId, side === 'lender' ? 'LenderFundsClaimed' : 'BorrowerFundsClaimed').at(-1);
  if (!hit || hit.amount === undefined) return null;
  return { asset: String(hit.asset) as Hex, amount: BigInt(hit.amount as bigint), bothClaimed: hit.newBothClaimed === true };
}

/** A payout this transaction left recorded because its token refused the
 *  move (`ClaimPartKept`). */
export interface KeptPart {
  kind: LaneKind;
  asset: Hex;
  amount: bigint;
}

export function partsKept(logs: readonly Log[], diamond: Hex, loanId: bigint, side: ClaimSide): KeptPart[] {
  return claimEvents(logs, diamond, loanId, 'ClaimPartKept', PARTS).flatMap((a) => {
    const kind = partKind(Number(a.part));
    if (kind === null || a.lenderSide !== (side === 'lender') || a.amount === undefined) return [];
    return [{ kind, asset: String(a.asset) as Hex, amount: BigInt(a.amount as bigint) }];
  });
}

/** Whether this transaction paid lending asset held for the borrower side,
 *  from either vault it can wait in. */
export function surplusPaid(logs: readonly Log[], diamond: Hex, loanId: bigint): boolean {
  return claimEvents(logs, diamond, loanId, 'BorrowerSurplusClaimed').length > 0 || claimEvents(logs, diamond, loanId, 'BorrowerShareReleased', PARTS).length > 0;
}

/** One leg's amount a basket close-out event names: `amount` is what the
 *  record moved, `arrived` what reached the holder's vault (zero for a
 *  share a token kept, which moved nothing). */
export interface BasketMove {
  asset: Hex;
  amount: bigint;
  arrived: bigint;
}

function basketMoves(logs: readonly Log[], diamond: Hex, loanId: bigint, eventName: string): BasketMove[] {
  return claimEvents(logs, diamond, loanId, eventName, IN_KIND)
    .filter((a) => a.amount !== undefined && typeof a.asset === 'string')
    .map((a) => {
      const amount = BigInt(a.amount as bigint);
      return { asset: String(a.asset) as Hex, amount, arrived: a.arrived === undefined ? 0n : BigInt(a.arrived as bigint) };
    });
}

/** #4537 C4 — what this transaction did with a basket's lender shares: each
 *  one handed over to the holder's vault (`BasketSliceHandedOver`, with what
 *  arrived) and each one a token refused, which stays recorded
 *  (`BasketSliceKept`). */
export function basketSliceOutcome(logs: readonly Log[], diamond: Hex, loanId: bigint): { handedOver: BasketMove[]; kept: BasketMove[] } {
  return { handedOver: basketMoves(logs, diamond, loanId, 'BasketSliceHandedOver'), kept: basketMoves(logs, diamond, loanId, 'BasketSliceKept') };
}

/** #4537 C4 — each rest held for the borrower's side this transaction
 *  released to the holder's vault (`BasketRestReleased`). */
export function basketRestReleased(logs: readonly Log[], diamond: Hex, loanId: bigint): BasketMove[] {
  return basketMoves(logs, diamond, loanId, 'BasketRestReleased');
}

/** Whether this transaction settled the loan. */
export function loanSettled(logs: readonly Log[], diamond: Hex, loanId: bigint): boolean {
  return claimEvents(logs, diamond, loanId, 'LoanSettled').length > 0;
}

/** How many of NFT `tokenId` of `asset` reached `to` in these logs: 1 for an
 *  ERC-721, the quantity for an ERC-1155, 0 when none did. */
export function nftArrived(logs: readonly Log[], asset: Hex, assetType: number, tokenId: bigint, to: Hex): bigint {
  const fromAsset = logs.filter((l) => l.address.toLowerCase() === asset.toLowerCase());
  const same = (a: unknown) => typeof a === 'string' && a.toLowerCase() === to.toLowerCase();
  if (assetType === ASSET_ERC721) {
    const hits = parseEventLogs({ abi: erc721Abi, logs: fromAsset, eventName: 'Transfer', strict: false }) as unknown as { args: { to?: string; tokenId?: bigint } }[];
    return hits.some((h) => same(h.args.to) && h.args.tokenId === tokenId) ? 1n : 0n;
  }
  const hits = parseEventLogs({ abi: ERC1155_TRANSFER, logs: fromAsset, eventName: 'TransferSingle', strict: false }) as unknown as {
    args: { to?: string; id?: bigint; value?: bigint };
  }[];
  return hits.filter((h) => same(h.args.to) && h.args.id === tokenId).reduce((t, h) => t + (h.args.value ?? 0n), 0n);
}

/** One leg's matching reward in a match this transaction made: paid to the
 *  matcher in the principal token of the loan whose lender the leg paid. */
export interface MatchIncentive {
  loanId: bigint;
  amount: bigint;
}

interface MatchArgs {
  loanIdA?: bigint;
  loanIdB?: bigint;
  loanIdC?: bigint;
  matcher?: string;
  incentivePaidA?: bigint;
  incentivePaidB?: bigint;
  incentivePaidC?: bigint;
}

function matches(logs: readonly Log[], diamond: Hex, loanId: bigint): MatchArgs[] {
  const own = logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase());
  const events = parseEventLogs({ abi: MATCH, logs: [...own], eventName: 'InternalMatchExecuted', strict: false }) as unknown as { args: MatchArgs }[];
  return events.map((e) => e.args).filter((a) => a.loanIdA === loanId || a.loanIdB === loanId || (a.loanIdC !== undefined && a.loanIdC !== 0n && a.loanIdC === loanId));
}

/** Whether this transaction matched the loan (`InternalMatchExecuted`): on a
 *  loan in fallback the lender's claim runs the protocol's match first, which
 *  rewrites the claim row it then pays. */
export function matchedInTx(logs: readonly Log[], diamond: Hex, loanId: bigint): boolean {
  return matches(logs, diamond, loanId).length > 0;
}

/** The matching rewards this transaction paid `account` as the matcher of a
 *  match on the loan, one per leg that paid one (a two-way match has two
 *  legs, a three-way match three). Each leg's reward is in the principal
 *  token of that leg's loan, which the caller resolves. */
export function matchIncentives(logs: readonly Log[], diamond: Hex, loanId: bigint, account: Hex): MatchIncentive[] {
  const out: MatchIncentive[] = [];
  for (const m of matches(logs, diamond, loanId)) {
    if (typeof m.matcher !== 'string' || m.matcher.toLowerCase() !== account.toLowerCase()) continue;
    const legs: [bigint | undefined, bigint | undefined][] = [
      [m.loanIdA, m.incentivePaidA],
      [m.loanIdB, m.incentivePaidB],
      [m.loanIdC, m.incentivePaidC],
    ];
    for (const [id, amount] of legs) if (id !== undefined && id !== 0n && amount !== undefined && amount > 0n) out.push({ loanId: id, amount });
  }
  return out;
}
