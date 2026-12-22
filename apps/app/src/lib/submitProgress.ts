/**
 * Signing transparency (#1037): shared plumbing for the review
 * screen's "you'll confirm N times" pre-disclosure and the live
 * "step x of y" phase labels while a multi-prompt submission runs.
 *
 * Why: creating an offer takes 2 wallet prompts and accepting one
 * takes 3 (terms signature → exact-amount approval → the action) —
 * structural, not incidental: an ERC-20 approval must be its own
 * transaction before the Diamond may pull funds, and the EIP-712
 * terms consent is deliberately a separate free signature. To a
 * naive user an unannounced second or third prompt reads as
 * something going wrong. The honest fix is a roadmap before the
 * first prompt and a live position indicator during the sequence.
 * (Prompt REDUCTION — Permit2 — is tracked separately as #1038.)
 */
import { erc20Abi, type PublicClient } from 'viem';
import { useReadContract } from 'wagmi';

/** 'permit' is the Permit2 typed-data prompt: it OCCUPIES the plan's
 *  approve slot (same position, same count) but is a free signature,
 *  not a transaction — labelling it 'approve' would show
 *  approval-transaction copy for a gasless prompt (#1038). */
export type PromptKind = 'sign' | 'approve' | 'permit' | 'send';

export interface SubmitProgress {
  kind: PromptKind;
  /** 1-based position; 0 = preflight checks before the first prompt. */
  current: number;
  total: number;
}

/** Zero-first approval rule → how many approve PROMPTS the payment
 *  leg costs: 0 (allowance already covers), 1 (fresh approve), or 2
 *  (non-zero-but-short allowance: reset to zero first — tokens like
 *  mainnet USDT revert on non-zero→non-zero approves). An UNKNOWN
 *  allowance (read still loading, or failed) plans the CEILING (2):
 *  telling the user "up to N" and finishing early is honest;
 *  promising fewer prompts than actually fire is exactly the
 *  surprise this feature exists to kill. Callers switch to "up to"
 *  phrasing when the allowance is unknown. */
export function plannedApprovePrompts(
  current: bigint | undefined,
  amount: bigint,
): number {
  if (current === undefined) return 2;
  if (current >= amount) return 0;
  return current > 0n ? 2 : 1;
}

/** One token a step takes from the wallet. */
export interface TokenPull {
  token: `0x${string}`;
  amount: bigint;
}

/** Every approval a step that takes several tokens asks for: what the review
 *  lists before the first prompt, and what the submit counts. `known` is
 *  false for a token whose allowance is not read, whose `prompts` is then a
 *  ceiling. */
export function planPulls<P extends TokenPull>(
  pulls: readonly P[],
  allowances: readonly (bigint | undefined)[],
): { approvals: (P & { prompts: number; known: boolean })[]; prompts: number; known: boolean } {
  const approvals = pulls.map((p, i) => ({
    ...p,
    prompts: plannedApprovePrompts(allowances[i], p.amount),
    known: allowances[i] !== undefined,
  }));
  return {
    approvals: approvals.filter((a) => a.prompts > 0),
    prompts: approvals.reduce((n, a) => n + a.prompts, 0),
    known: approvals.every((a) => a.known),
  };
}

export interface Stepper {
  /** Advance to the next wallet prompt of the given kind. Clamped to
   *  the planned total so a plan/reality drift (allowance changed
   *  between planning and executing) can't render "4 of 3". */
  next: (kind: PromptKind) => void;
  /** Widen the plan mid-flight. A declined Permit2 signature already
   *  consumed a step, and the classic sequence it falls back to still
   *  needs its full approve prompt — without growing the total the
   *  counter would clamp and repeat ("2 of 2" twice), under-counting
   *  the prompts actually shown (#1037 honesty). */
  grow: (extra: number) => void;
}

export function makeStepper(
  total: number,
  onChange: (p: SubmitProgress) => void,
): Stepper {
  let current = 0;
  let planned = total;
  return {
    next(kind: PromptKind): void {
      current = Math.min(current + 1, planned);
      onChange({ kind, current, total: planned });
    },
    grow(extra: number): void {
      planned += extra;
    },
  };
}

/** One-shot allowance read for the runtime plan at submit time. */
export async function readAllowance(opts: {
  publicClient: PublicClient;
  token: `0x${string}`;
  owner: `0x${string}`;
  spender: `0x${string}`;
}): Promise<bigint | undefined> {
  try {
    return await opts.publicClient.readContract({
      address: opts.token,
      abi: erc20Abi,
      functionName: 'allowance',
      args: [opts.owner, opts.spender],
    });
  } catch {
    return undefined; // roadmap degrades to "up to N"
  }
}

/**
 * Whether this step may use a Permit2 signature in place of an approval: the
 * one rule for every step that has both routes. Two facts, both READ:
 *
 *  - the spender's own allowance is exactly zero. A covering one makes the
 *    classic route no longer, and a non-zero but short one goes classic so its
 *    zero-first reset clears it instead of leaving it standing;
 *  - the wallet's approval of Permit2 covers the amount. Permit2 makes the
 *    transfer itself, so without that approval the transaction would revert.
 *
 * An allowance that could not be read is not a zero: the step goes classic,
 * where `ensureAllowance` reads it again and stops if it still can't.
 */
export async function permit2RouteOpen(opts: {
  publicClient: PublicClient;
  token: `0x${string}`;
  owner: `0x${string}`;
  spender: `0x${string}`;
  permit2: `0x${string}`;
  amount: bigint;
}): Promise<boolean> {
  const { publicClient, token, owner, spender, permit2, amount } = opts;
  const [own, viaPermit2] = await Promise.all([
    readAllowance({ publicClient, token, owner, spender }),
    readAllowance({ publicClient, token, owner, spender: permit2 }),
  ]);
  return own === 0n && viaPermit2 !== undefined && viaPermit2 >= amount;
}

/** Reactive allowance for the review-screen roadmap. Enabled only
 *  when every argument is known — the roadmap simply shows the
 *  fresh-approve count until the read lands. */
export function useAllowanceForPlan(opts: {
  chainId: number | undefined;
  token: `0x${string}` | undefined;
  owner: `0x${string}` | undefined;
  spender: `0x${string}` | undefined;
}) {
  return useReadContract({
    chainId: opts.chainId,
    address: opts.token,
    abi: erc20Abi,
    functionName: 'allowance',
    args:
      opts.owner && opts.spender
        ? [opts.owner, opts.spender]
        : undefined,
    query: {
      enabled: Boolean(
        opts.chainId && opts.token && opts.owner && opts.spender,
      ),
    },
  });
}
