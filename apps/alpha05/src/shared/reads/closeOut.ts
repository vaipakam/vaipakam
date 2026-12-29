/**
 * What a close-out would read now, asked through the protocol's own preview
 * (`previewAsCloseOut`, one simulated call at one block; the shared reader is
 * `@vaipakam/lib/closeOutPreview`). A loan's health, its sale plan and its
 * standing instructions' plans are read here, so a page and the step it
 * describes stand on the same prices. A screen that prepares an ordinary
 * step (adding or taking back collateral) keeps the ordinary views.
 *
 * A refused question becomes the revert it stands for, so the app's one rule
 * for an answer (`answerOrNull`), a refusal (`refusalFromError`) and a failed
 * source apply unchanged: never a zero, never "nothing due".
 */
import { BaseError, ContractFunctionRevertedError, type Abi, type AbiStateMutability, type ContractFunctionReturnType, type PublicClient } from 'viem';
import { SHARED_ABI } from '@vaipakam/contracts/abis';
import { answerOrNull } from './answer';
import { askAsCloseOut, type CLOSE_OUT_VIEWS, type CloseOutAnswer, type CloseOutAskName, type CloseOutView } from '@vaipakam/lib/closeOutPreview';
import type basketExit from '../abi/typed/BasketExitPlanFacet';
import type basketReduce from '../abi/typed/BasketReduceFacet';
import type exit from '../abi/typed/ExitInstructionFacet';
import type form from '../abi/typed/LiquidationFormFacet';
import type sale from '../abi/typed/ForcedSalePreviewFacet';
import type plan from '../abi/typed/StandingInstructionPlanFacet';

type Hex = `0x${string}`;

/** How many questions one call carries: a page's list is asked in parts, so
 *  a node's gas allowance is never what decides an answer. */
export const ASKS_PER_CALL = 10;

/** What each view returns, from the compiled ABI: a changed field stops the
 *  typecheck here, not the reader. */
export interface CloseOutValues {
  calculateHealthFactor: bigint;
  basketHealthFactor: bigint;
  calculateLTV: bigint;
  previewForcedSale: ContractFunctionReturnType<typeof sale, AbiStateMutability, 'previewForcedSale'>;
  previewDiscountedLiquidation: ContractFunctionReturnType<typeof sale, AbiStateMutability, 'previewDiscountedLiquidation'>;
  closeOutPriceBasis: ContractFunctionReturnType<typeof sale, AbiStateMutability, 'closeOutPriceBasis'>;
  previewBasketSale: ContractFunctionReturnType<typeof basketReduce, AbiStateMutability, 'previewBasketSale'>;
  previewBasketReduce: ContractFunctionReturnType<typeof basketReduce, AbiStateMutability, 'previewBasketReduce'>;
  previewExit: ContractFunctionReturnType<typeof exit, AbiStateMutability, 'previewExit'>;
  previewBasketExit: ContractFunctionReturnType<typeof basketExit, AbiStateMutability, 'previewBasketExit'>;
  previewCollateralTopUp: ContractFunctionReturnType<typeof plan, AbiStateMutability, 'previewCollateralTopUp'>;
  previewReserveTopUp: ContractFunctionReturnType<typeof plan, AbiStateMutability, 'previewReserveTopUp'>;
  liquidationForm: ContractFunctionReturnType<typeof form, AbiStateMutability, 'liquidationForm'>;
}

type Answered<V extends CloseOutView> = { [K in V]: { view: K; value: CloseOutValues[K] } }[V];
/** An answered question of kind `K`: the loan's own type picks the view, so
 *  the shape is told apart by `view`. */
export type CloseOutReading<K extends CloseOutAskName> = Answered<(typeof CLOSE_OUT_VIEWS)[K][number]>;

/** The revert a refused question stands for. */
export function closeOutRefusal(view: CloseOutView, reason: Hex): BaseError {
  return new BaseError(`${view} was refused`, { cause: new ContractFunctionRevertedError({ abi: SHARED_ABI as Abi, data: reason, functionName: view }) });
}

/** The answer of kind `K`, thrown as its revert when it was refused. */
export function readingOf<K extends CloseOutAskName>(answer: CloseOutAnswer): CloseOutReading<K> {
  if (!answer.ok) throw closeOutRefusal(answer.view, answer.reason);
  return { view: answer.view, value: answer.value } as unknown as CloseOutReading<K>;
}

/** Asks one question at a block. */
export async function askCloseOut<K extends CloseOutAskName>(c: Pick<PublicClient, 'simulateContract'>, diamond: Hex, kind: K, id: bigint, blockNumber?: bigint): Promise<CloseOutReading<K>> {
  const [answer] = await askAsCloseOut({ client: c, diamond, blockNumber }, [{ id, kind }]);
  return readingOf<K>(answer!);
}

/** One loan's price-based figures; each is `null` when unread. */
export interface LoanHealth {
  healthFactor: bigint | null;
  ltvBps: bigint | null;
  /** `oneSource`: an asset rests on the first price source alone, the second
   *  one's announced silence being open; `closesAt` is the earliest time one
   *  of those silences stops counting. */
  priceBasis: { oneSource: boolean; closesAt: bigint } | null;
}

export const NO_HEALTH: LoanHealth = { healthFactor: null, ltvBps: null, priceBasis: null };

/** A loan's health factor, loan-to-value and what they rest on, in one call
 *  at one block. A refused figure is `null`; a source that could not run the
 *  call is thrown to the rail. */
export async function readLoanHealth(c: Pick<PublicClient, 'simulateContract'>, diamond: Hex, loanId: bigint, blockNumber: bigint): Promise<LoanHealth> {
  const kinds = ['HealthFactor', 'Ltv', 'PriceBasis'] as const;
  const got = await answerOrNull(
    askAsCloseOut(
      { client: c, diamond, blockNumber },
      kinds.map((kind) => ({ id: loanId, kind })),
    ),
  );
  if (got === null) return NO_HEALTH;
  const value = <V extends CloseOutView>(i: number) => (got[i]!.ok ? (got[i] as { value: unknown }).value as CloseOutValues[V] : null);
  const basis = value<'closeOutPriceBasis'>(2);
  return { healthFactor: value<'calculateHealthFactor'>(0), ltvBps: value<'calculateLTV'>(1), priceBasis: basis ? { oneSource: basis[0], closesAt: basis[1] } : null };
}

/** The health factor of each loan, asked a part at a time, in order. `null`
 *  where the figure is unread: the protocol refused that loan's question, or
 *  no source ran its part. */
export async function readHealthFactors(c: Pick<PublicClient, 'simulateContract'>, diamond: Hex, loanIds: readonly bigint[], blockNumber?: bigint): Promise<(bigint | null)[]> {
  const parts: bigint[][] = [];
  for (let i = 0; i < loanIds.length; i += ASKS_PER_CALL) parts.push(loanIds.slice(i, i + ASKS_PER_CALL));
  const read = await Promise.all(
    parts.map((ids) =>
      askAsCloseOut(
        { client: c, diamond, blockNumber },
        ids.map((id) => ({ id, kind: 'HealthFactor' as const })),
      ).then(
        (answers) => answers.map((a) => (a.ok ? (a.value as bigint) : null)),
        () => ids.map(() => null),
      ),
    ),
  );
  return read.flat();
}
