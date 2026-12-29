/**
 * closeOutRead.ts — the keeper's reads of what a close-out would do.
 *
 * A close-out, and the borrower's own top-up and exit, may rest on the primary
 * price alone while an announced silence of the cross-check source is open
 * (PRC-113). A view called on its own may not, so it refuses then, and a pass
 * that decided on it would pass the loan over for as long as the silence
 * lasts. So every figure that decides one of those steps is read here, through
 * the contract's `previewAsCloseOut` (lib `closeOutPreview.ts`), always and not
 * only in a silence: outside one each answer is the ordinary view's own.
 *
 * What is NOT read here: the periodic sale, a new loan, a match, the value of a
 * fee, a recorded price. Those steps keep the ordinary rule, so they read the
 * ordinary views and wait while those refuse.
 *
 * A refused ask is raised as the error viem raises for the view it stands for,
 * so every reader that tells a refusal from a failed call (`hfRevert.ts`,
 * `callErrors.ts`) reads it as it reads any other.
 */
import {
  askAsCloseOutRaw,
  decodeCloseOutAnswer,
  type CloseOutAsk,
  type CloseOutView,
  type RawCloseOutAnswer,
} from '@vaipakam/lib/closeOutPreview';
import type { ForcedSalePlan } from '@vaipakam/lib/routeBuilder';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { BaseError, ContractFunctionExecutionError, ContractFunctionRevertedError, toFunctionSelector, type Address, type Hex, type PublicClient } from 'viem';
import { formatAbiItem } from 'viem/utils';
import { PastRunDeadline, settleBy, UnreadThisRun, type BatchResult } from './batchRead';
import { revertSelector } from './callErrors';
import { classifyProviderError, overBudget, ProviderFault } from './providers';
import { redactedError } from '@vaipakam/lib/errorDescription';

type AskClient = Pick<PublicClient, 'simulateContract'>;

/** Asks per call. The node runs a page in one `eth_call`, under its own gas
 *  cap, and a price read during a silence asks the guard twice, so a page is
 *  half the size of a page of ordinary reads. A page the node cannot run is
 *  halved ({@link pageAsCloseOut}). */
export const CLOSE_OUT_PAGE = 50;

/** One answer. `view` names the view the chain asked, on a refusal too: the
 *  loan's own type picks it, so a reader that takes one shape checks it
 *  ({@link singleAsset}). Absent when the ask was not answered at all. */
export type CloseOutResult = BatchResult & { view?: CloseOutView };

type Item = { type: string; name?: string; inputs?: readonly { type: string }[] };
const DIAMOND_ITEMS = DIAMOND_ABI_VIEM as readonly Item[];
/** Every view asked about takes an id first; `calculateLTV` also has a form for
 *  a pair of assets, which the read never asks. */
const FUNCTIONS = new Map(DIAMOND_ITEMS.filter((e) => e.type === 'function' && e.inputs?.[0]?.type === 'uint256').map((e) => [e.name, e]));

/** The Diamond's errors by selector, built at the first refusal. viem searches
 *  an ABI from its start for every revert, hashing each error on the way, and
 *  the whole Diamond's costs over 10 ms a refusal: seconds in a scan of a book. */
let errorsBySelector: ReadonlyMap<string, Item> | undefined;
export const errorOf = (data: Hex): Item | undefined => {
  errorsBySelector ??= new Map(DIAMOND_ITEMS.filter((e) => e.type === 'error').map((e) => [toFunctionSelector(formatAbiItem(e as never)), e]));
  return errorsBySelector.get(data.slice(0, 10).toLowerCase());
};

/** The refusal of `ask`, as viem raises a revert of the view that was asked. */
function refusal(diamond: Address, ask: CloseOutAsk, functionName: CloseOutView, data: Hex): ContractFunctionExecutionError {
  const abi = [FUNCTIONS.get(functionName), errorOf(data)].filter((e) => e !== undefined) as never;
  return new ContractFunctionExecutionError(new ContractFunctionRevertedError({ abi, data, functionName }), {
    abi,
    functionName,
    contractAddress: diamond,
    args: [ask.id],
  });
}

function toResult(diamond: Address, ask: CloseOutAsk, raw: RawCloseOutAnswer): CloseOutResult {
  try {
    const a = decodeCloseOutAnswer(ask.kind, raw);
    return a.ok
      ? { status: 'success', result: a.value, view: a.view }
      : { status: 'failure', error: refusal(diamond, ask, a.view, a.reason), view: a.view };
  } catch (error) {
    // One answer in a shape the ABI does not have says nothing about the others.
    return { status: 'failure', error };
  }
}

/** The loan is a basket and this reader takes a single-asset plan: the
 *  basket's own steps act on it, so this one leaves it alone. */
export class BasketLoan extends Error {
  constructor(readonly loanId: bigint) {
    super(`loan ${loanId} is a basket: its own steps act on it`);
    this.name = 'BasketLoan';
  }
}

const BASKET_VIEWS: ReadonlySet<CloseOutView> = new Set(['basketHealthFactor', 'previewBasketSale', 'previewBasketExit']);

/** Whether the chain asked the basket form of the view: the loan is a basket,
 *  whatever it answered. */
export const answeredAsBasket = (r: CloseOutResult): boolean => r.view !== undefined && BASKET_VIEWS.has(r.view);

/** Whether the loan answered with a basket's plan. A health factor is the same
 *  bare figure for both kinds of loan, so it is no plan. */
export const isBasketPlan = (r: CloseOutResult): boolean => r.status === 'success' && r.view !== 'basketHealthFactor' && answeredAsBasket(r);

/** `r`, with a basket's plan turned into the failure {@link BasketLoan}: a
 *  basket's plan has another shape and must never be read as this one. */
export function singleAsset(loanId: bigint, r: CloseOutResult): CloseOutResult {
  return isBasketPlan(r) ? { status: 'failure', error: new BasketLoan(loanId) } : r;
}

/** Several asks at one block, in one call. Throws when the call itself fails. */
export async function readAsCloseOut(
  client: AskClient,
  diamond: Address,
  asks: readonly CloseOutAsk[],
  blockNumber?: bigint,
): Promise<CloseOutResult[]> {
  const raw = await askAsCloseOutRaw({ client, diamond, blockNumber }, asks);
  return asks.map((ask, i) => toResult(diamond, ask, raw[i]!));
}

/** One ask. Throws its refusal, as `readContract` throws a view's revert. */
export async function readOneAsCloseOut(client: AskClient, diamond: Address, ask: CloseOutAsk, blockNumber?: bigint): Promise<unknown> {
  return answerOf((await readAsCloseOut(client, diamond, [ask], blockNumber))[0]!);
}

/** The forced sale `kind` would make now, as the step itself would size it.
 *  Throws when it cannot be read: a caller without the plan cannot quote. */
export async function readCloseOutSale(
  client: AskClient,
  diamond: Address,
  loanId: bigint,
  kind: 'LiquidationSale' | 'SplitLiquidationSale' | 'DefaultSale',
  blockNumber?: bigint,
): Promise<ForcedSalePlan> {
  const [r] = await readAsCloseOut(client, diamond, [{ id: loanId, kind }], blockNumber);
  return salePlanOf(loanId, r!);
}

/** A single-asset sale plan from its answer. Throws a refusal, and
 *  {@link BasketLoan} for a basket. */
export function salePlanOf(loanId: bigint, r: CloseOutResult): ForcedSalePlan {
  return answerOf(singleAsset(loanId, r)) as ForcedSalePlan;
}

/** A result's value, or its error thrown. */
export function answerOf(r: CloseOutResult): unknown {
  if (r.status === 'failure') throw r.error;
  return r.result;
}

/** `PriceReadOutOfGas()`: the chain's own word for a page that ran short. */
const PRICE_READ_OUT_OF_GAS = toFunctionSelector(formatAbiItem(DIAMOND_ITEMS.find((e) => e.type === 'error' && e.name === 'PriceReadOutOfGas') as never));

/** Whether the failed call says the page was too much for one call: the chain
 *  ran short of gas, or the node answered with an error of its own. A provider
 *  that did not serve, a passed cutoff and a Diamond without the read are not
 *  cured by a smaller page. */
function pageTooLarge(err: unknown): boolean {
  if (err instanceof PastRunDeadline || err instanceof UnreadThisRun || overBudget(err)) return false;
  const faulted = err instanceof ProviderFault || (err instanceof BaseError && err.walk((e) => e instanceof ProviderFault) !== null);
  if (faulted || classifyProviderError(err).kind !== 'answer') return false;
  // By selector, not by name: the failed call's own ABI need not hold the error.
  const selector = revertSelector(err);
  return selector === undefined || selector === PRICE_READ_OUT_OF_GAS;
}

/**
 * Any number of asks, {@link CLOSE_OUT_PAGE} to a call, answered in order. A
 * page the node could not run is halved, and the pages after it keep the
 * smaller size, so one read never pays for the same discovery twice. An ask
 * that fails alone, and every ask left when `cutoff` passes or the provider
 * stops serving, comes back as a failure: not read, never an answer.
 */
export async function pageAsCloseOut(
  client: AskClient,
  diamond: Address,
  asks: readonly CloseOutAsk[],
  label: string,
  blockNumber?: bigint,
  cutoff = Number.POSITIVE_INFINITY,
): Promise<CloseOutResult[]> {
  const out: CloseOutResult[] = [];
  const unread = (error: unknown): CloseOutResult[] => {
    while (out.length < asks.length) out.push({ status: 'failure', error });
    return out;
  };
  let size = CLOSE_OUT_PAGE;
  while (out.length < asks.length) {
    if (Date.now() >= cutoff) return unread(new UnreadThisRun(`${label}: past the read cutoff — read next run`));
    const page = asks.slice(out.length, out.length + size);
    try {
      // eslint-disable-next-line no-await-in-loop
      const read = await settleBy(readAsCloseOut(client, diamond, page, blockNumber), cutoff, () => {
        throw new UnreadThisRun(`${label}: still in flight at the read cutoff — read next run`);
      });
      out.push(...read);
    } catch (err) {
      const smaller = pageTooLarge(err);
      console.error(
        `[keeper] ${label} close-out read of ${page.length} failed, ${
          !smaller ? 'the rest is unread' : page.length > 1 ? 'reading smaller pages' : 'one entry is unread'
        }: ${redactedError(err, { stack: false }).slice(0, 200)}`,
      );
      if (!smaller) return unread(err instanceof PastRunDeadline ? new UnreadThisRun(`${label}: past the read cutoff — read next run`) : err);
      if (page.length > 1) size = Math.ceil(page.length / 2);
      else out.push({ status: 'failure', error: err });
    }
  }
  return out;
}
