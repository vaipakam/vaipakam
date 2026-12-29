/**
 * @file closeOutPreview.ts
 * @notice The one off-chain use of `ForcedSalePreviewFacet.previewAsCloseOut`:
 *         it builds the asks, simulates the read and decodes each answer with
 *         the view it stands for. The keeper and the apps read a loan's
 *         close-out figures here, always, not only during a silence: outside
 *         one each answer is the ordinary view's own, so there is one path.
 *
 *         Use it where the question is what a close-out would do. A screen
 *         that prepares an ordinary step (borrow, withdraw, repay from
 *         collateral) reads the ordinary view, which refuses while a
 *         confirming price is missing.
 *
 *         An ask that was refused comes back as `ok: false` with its reason,
 *         never as a zero or as nothing due. Running short of gas is not a
 *         refusal: the chain reverts the whole call then, and so does this.
 */
import { decodeFunctionResult, toFunctionSelector, type AbiFunction, type Address, type Hex, type PublicClient } from 'viem';
import BasketExitPlanFacet from '@vaipakam/contracts/abis/BasketExitPlanFacet.json';
import BasketFacet from '@vaipakam/contracts/abis/BasketFacet.json';
import BasketReduceFacet from '@vaipakam/contracts/abis/BasketReduceFacet.json';
import ExitInstructionFacet from '@vaipakam/contracts/abis/ExitInstructionFacet.json';
import ForcedSalePreviewFacet from '@vaipakam/contracts/abis/ForcedSalePreviewFacet.json';
import LiquidationFormFacet from '@vaipakam/contracts/abis/LiquidationFormFacet.json';
import RiskFacet from '@vaipakam/contracts/abis/RiskFacet.json';
import StandingInstructionPlanFacet from '@vaipakam/contracts/abis/StandingInstructionPlanFacet.json';
import type { ForcedSalePlan } from './routeBuilder';

/** `ICloseOutPreview.CloseOutAskKind`, in its order. */
export const CLOSE_OUT_ASK = {
  HealthFactor: 0,
  Ltv: 1,
  LiquidationSale: 2,
  SplitLiquidationSale: 3,
  DefaultSale: 4,
  Discounted: 5,
  PriceBasis: 6,
  ExitPlan: 7,
  TopUpPlan: 8,
  ReducePlan: 9,
  ReserveTopUpPlan: 10,
  LiquidationForm: 11,
} as const;
export type CloseOutAskName = keyof typeof CLOSE_OUT_ASK;

/** One question. `id` is a loan id, except for `TopUpPlan` and
 *  `ReserveTopUpPlan`: a borrowing id. */
export interface CloseOutAsk {
  id: bigint;
  kind: CloseOutAskName;
}

/** `view` names the view the chain asked: the loan's own type picks it, so a
 *  basket's sale plan arrives as `previewBasketSale` and a single asset's as
 *  `previewForcedSale`, and a reader tells the shapes apart by it. `value` is
 *  what that view returns, as viem decodes it: the bare value for one output,
 *  an array for several. A `HealthFactor` is always the bare figure. */
export type CloseOutAnswer = { ok: true; view: CloseOutView; value: unknown } | { ok: false; view: CloseOutView; reason: Hex };

/** One entry of what `previewAsCloseOut` returns. */
export interface RawCloseOutAnswer {
  ok: boolean;
  view_: Hex;
  data: Hex;
}

/** The views each kind may be answered by. */
export const CLOSE_OUT_VIEWS = {
  HealthFactor: ['calculateHealthFactor', 'basketHealthFactor'],
  Ltv: ['calculateLTV'],
  LiquidationSale: ['previewForcedSale', 'previewBasketSale'],
  SplitLiquidationSale: ['previewForcedSale'],
  DefaultSale: ['previewForcedSale', 'previewBasketSale'],
  Discounted: ['previewDiscountedLiquidation'],
  PriceBasis: ['closeOutPriceBasis'],
  ExitPlan: ['previewExit', 'previewBasketExit'],
  TopUpPlan: ['previewCollateralTopUp'],
  ReducePlan: ['previewBasketReduce'],
  ReserveTopUpPlan: ['previewReserveTopUp'],
  LiquidationForm: ['liquidationForm'],
} as const satisfies Record<CloseOutAskName, readonly string[]>;
export type CloseOutView = (typeof CLOSE_OUT_VIEWS)[CloseOutAskName][number];

/** The facets that host the read and its views, and no other: a page that
 *  uses this read does not load the whole Diamond's interface. */
const HOSTS = [
  BasketExitPlanFacet,
  BasketFacet,
  BasketReduceFacet,
  ExitInstructionFacet,
  ForcedSalePreviewFacet,
  LiquidationFormFacet,
  RiskFacet,
  StandingInstructionPlanFacet,
].flat() as readonly { type: string; name?: string }[];

const NAMES = new Set<string>(Object.values(CLOSE_OUT_VIEWS).flat());
const ABI = HOSTS.filter((e) => e.type === 'function' && (e.name === 'previewAsCloseOut' || NAMES.has(e.name!)));
const BY_SELECTOR: ReadonlyMap<string, CloseOutView> = new Map(
  ABI.filter((e) => NAMES.has(e.name!)).map((e) => [toFunctionSelector(e as AbiFunction), e.name as CloseOutView]),
);

/** Decode one raw answer by the view it names. Throws on a view this build
 *  does not know for that kind, and when an answered ask's data is not the
 *  view's shape: the ABI and the chain disagree, which is no refusal. */
export function decodeCloseOutAnswer(kind: CloseOutAskName, raw: RawCloseOutAnswer): CloseOutAnswer {
  const view = BY_SELECTOR.get(raw.view_.toLowerCase());
  if (view === undefined || !(CLOSE_OUT_VIEWS[kind] as readonly string[]).includes(view)) {
    throw new Error(`previewAsCloseOut: ${kind} answered by an unknown view ${raw.view_}`);
  }
  if (!raw.ok) return { ok: false, view, reason: raw.data };
  const value = decodeFunctionResult({ abi: ABI, functionName: view, data: raw.data } as never) as unknown;
  // A basket's health read answers three words; the first is the figure.
  return { ok: true, view, value: view === 'basketHealthFactor' ? (value as readonly unknown[])[0] : value };
}

/** The refusals that say the loan HAS no health factor or loan-to-value: a
 *  leg opened without a price, or a collateral with no amount to value (an
 *  NFT). Any other refusal leaves the figure unknown for now. */
const NO_RATIO: ReadonlySet<string> = new Set(['IlliquidLoanNoRiskMath()', 'InvalidLoan()'].map((s) => toFunctionSelector(s)));
export function loanHasNoRatio(reason: Hex): boolean {
  return NO_RATIO.has(reason.slice(0, 10).toLowerCase());
}

/** The one call that asks `asks`, as a read plan's entry. A plan evaluated in
 *  one `eth_call` (`aggregateReads`) can carry it beside its other reads; its
 *  slot's result goes to {@link closeOutAnswers}. A failed slot is the whole
 *  read refused (short of gas, or a Diamond without the route), never one
 *  ask's refusal. */
export function closeOutAskCall(diamond: Address, asks: readonly CloseOutAsk[]) {
  return {
    address: diamond,
    abi: ABI as readonly unknown[],
    functionName: 'previewAsCloseOut',
    args: [asks.map((a) => ({ id: a.id, kind: CLOSE_OUT_ASK[a.kind] }))] as readonly unknown[],
  };
}

/** The raw answers, one for each ask, or a throw. */
function rawAnswers(asks: readonly CloseOutAsk[], result: unknown): readonly RawCloseOutAnswer[] {
  if (!Array.isArray(result) || result.length !== asks.length) {
    throw new Error(`previewAsCloseOut: ${Array.isArray(result) ? result.length : 'no'} answers for ${asks.length} asks`);
  }
  return result as readonly RawCloseOutAnswer[];
}

/** What {@link closeOutAskCall} returned, decoded in the asks' order. */
export function closeOutAnswers(asks: readonly CloseOutAsk[], result: unknown): CloseOutAnswer[] {
  return rawAnswers(asks, result).map((r, i) => decodeCloseOutAnswer(asks[i]!.kind, r));
}

export interface CloseOutPreviewDeps {
  client: Pick<PublicClient, 'simulateContract'>;
  diamond: Address;
  /** Read at this block, to judge the answers with other reads of it. */
  blockNumber?: bigint;
  /** The gas the node may spend on the read. */
  gas?: bigint;
}

/** Ask, in one simulated call, and return each answer as the chain gave it,
 *  in the asks' order: for a reader of many loans, which decodes each alone
 *  (`decodeCloseOutAnswer`) so one it cannot decode never spoils the rest. */
export async function askAsCloseOutRaw(deps: CloseOutPreviewDeps, asks: readonly CloseOutAsk[]): Promise<readonly RawCloseOutAnswer[]> {
  if (asks.length === 0) return [];
  const { result } = (await deps.client.simulateContract({
    ...closeOutAskCall(deps.diamond, asks),
    ...(deps.blockNumber === undefined ? {} : { blockNumber: deps.blockNumber }),
    ...(deps.gas === undefined ? {} : { gas: deps.gas }),
  } as never)) as unknown as { result: unknown };
  return rawAnswers(asks, result);
}

/** Ask, in one simulated call. The answers are in the asks' order. */
export async function askAsCloseOut(deps: CloseOutPreviewDeps, asks: readonly CloseOutAsk[]): Promise<CloseOutAnswer[]> {
  return closeOutAnswers(asks, await askAsCloseOutRaw(deps, asks));
}

/** A single asset's sale plan as the close-out of `kind` would size it now
 *  (`previewForcedSale`'s own figures; all zero: no such sale is due). Throws
 *  when the chain refused it or the loan is a basket: a caller that cannot
 *  read the plan cannot quote a sale. */
export async function readCloseOutSalePlan(
  deps: CloseOutPreviewDeps & { loanId: bigint; kind: 'LiquidationSale' | 'SplitLiquidationSale' | 'DefaultSale' },
): Promise<ForcedSalePlan> {
  const [a] = await askAsCloseOut(deps, [{ id: deps.loanId, kind: deps.kind }]);
  if (!a!.ok) throw new Error(`previewAsCloseOut: ${deps.kind} of loan ${deps.loanId} was refused (${a!.reason.slice(0, 10)})`);
  if (a!.view !== 'previewForcedSale') throw new Error(`previewAsCloseOut: loan ${deps.loanId} is sold leg by leg (${a!.view})`);
  return a!.value as ForcedSalePlan;
}
