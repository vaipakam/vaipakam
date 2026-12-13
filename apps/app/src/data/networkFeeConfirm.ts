/**
 * #4321 — the pause before the wallet prompt of a step that opens or changes
 * a loan, on networks whose chain setting `networkFeeConfirm` is on.
 *
 * The write path (`useDiamondWrite`) asks here and waits; the card
 * (`NetworkFeeConfirmHost`, mounted once in the shell) shows the step's
 * estimated network fee and answers Continue or Cancel. A module store, not a
 * React context, so the write path needs no provider and the card's code (it
 * reads the Diamond ABI) stays out of the first paint. A request made before
 * the card has mounted simply waits for it.
 */
import type { NetworkFeeStep } from './useNetworkFee';

/** One pending question: the exact transaction about to be sent. */
export interface NetworkFeeConfirmRequest {
  id: number;
  step: NetworkFeeStep;
  answer: (proceed: boolean) => void;
}

/** Thrown by the write path when the user cancels on the card. Nothing was
 *  sent; callers treat it like a cancel in the wallet (`isUserRejection`). */
export class NetworkFeeCancelledError extends Error {
  constructor() {
    super('Cancelled on the network fee card before sending.');
    this.name = 'NetworkFeeCancelledError';
  }
}

let pending: NetworkFeeConfirmRequest | null = null;
let nextId = 1;
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

/** Ask the card. Resolves `true` to send, `false` when the user cancelled.
 *  A newer request replaces an unanswered older one, which is answered
 *  `false` (only one wallet step is ever in flight from one screen). */
export function requestNetworkFeeConfirm(step: NetworkFeeStep): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    if (pending) pending.answer(false);
    const id = nextId++;
    pending = {
      id,
      step,
      answer: (proceed) => {
        if (pending?.id !== id) return;
        pending = null;
        emit();
        resolve(proceed);
      },
    };
    emit();
  });
}

export function subscribeNetworkFeeConfirm(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getNetworkFeeConfirm(): NetworkFeeConfirmRequest | null {
  return pending;
}

/** The write path's `loanStep` for an accept: the loan amount is the signed
 *  terms' own (a rental has no token amount), and the card says until when
 *  the signature works. */
export function acceptLoanStep(terms: {
  assetType: number;
  lendingAsset: `0x${string}`;
  amount: bigint;
  deadline: bigint;
}): {
  loan: { asset: `0x${string}`; amount: bigint } | null;
  signedUntil: bigint;
} {
  return {
    loan: terms.assetType === 0 ? { asset: terms.lendingAsset, amount: terms.amount } : null,
    signedUntil: terms.deadline,
  };
}

/** The write path's `loanStep` for a step on an existing loan: its asset
 *  and outstanding principal (a rental, asset type other than ERC-20, has
 *  no token amount). */
export function loanFeeStep(loan: {
  assetType: number;
  lendingAsset: string;
  principal: string | bigint;
}): { loan: { asset: `0x${string}`; amount: bigint } | null } {
  return {
    loan:
      loan.assetType === 0
        ? { asset: loan.lendingAsset as `0x${string}`, amount: BigInt(loan.principal) }
        : null,
  };
}

/** The write path's `loanStep` for one send that changes several loans of
 *  one lending asset (a batch close-out): their outstanding principal
 *  together, and how many. Null amount when any is a rental or the assets
 *  differ, since a sum would then mean nothing. */
export function batchLoanFeeStep(
  loans: ReadonlyArray<{ assetType: number; lendingAsset: string; principal: string | bigint }>,
): { loan: { asset: `0x${string}`; amount: bigint } | null; loanCount: number } {
  const first = loans[0];
  const sameAsset =
    first !== undefined &&
    loans.every(
      (l) => l.assetType === 0 && l.lendingAsset.toLowerCase() === first.lendingAsset.toLowerCase(),
    );
  return {
    loan: sameAsset
      ? {
          asset: first.lendingAsset as `0x${string}`,
          amount: loans.reduce((sum, l) => sum + BigInt(l.principal), 0n),
        }
      : null,
    loanCount: loans.length,
  };
}
