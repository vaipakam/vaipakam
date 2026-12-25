// apps/keeper/src/stepSender.ts
//
// Simulate-then-send, one transaction at a time, within a run's budget. Each
// send is simulated first on the current state and waits for its receipt
// before the next (every pass signs from one key), so a pass whose steps
// build on each other (a walk opened, then paged) can send them in one run.
// The sender holds the run's one record of what was refused and what landed,
// keyed `step:subject`: its own calls write it, and so does a step that
// declines a call for a reason the contract would not see. It is also where a
// fee ceiling holds: every paid send passes through `call`, so no step can pay
// past it.
//
// Shared by the passes that work this way: the reward day-close pass
// (`rewardDayClose/sender.ts` configures it), the reward close-out pass
// (`rewardCloseOut`), the #2984 passes (`protocolUpkeep`,
// `prepayAutoList`, `protectedAccount`) and the #3097 `positionUpkeep` and
// `rewardStagingUpkeep`. A pass whose steps are independent
// gives each its own share (`stepBudgets`) so none can starve another. Each pass names its own ABI, the refusals that are
// races rather than faults, and the refusal a paused protocol gives.

import type { Abi, Address, PublicClient, TransactionReceipt } from 'viem';
import { ownReceipt } from './ownReceipt';
import { PastRunDeadline } from './batchRead';
import { classify, revertArgs, revertSelector, shortErr } from './callErrors';
import { keeperTxPending } from './keeperSend';
import type { KeeperContext } from './keeper';
import { isDefinitiveRejection, reportSendError, sendDeferral } from './submissionQueue';
import { sendSimulated } from './attempt';
import { lateHandovers, noteLateBaseline } from './publicSends';
import { recordDecision, withSubject, type DecisionOutcome } from './decisionRecord';

/** 'landed'; 'skipped' (not sent: budget, deadline, a race, no key, or the
 *  run stopped); 'idle' (not sent: the simulation's own result says the call
 *  would do nothing, as the caller's `worth` judged it); or the reason the
 *  contract refused the call. */
export type CallResult = 'landed' | 'skipped' | 'idle' | string;

/** The most one paid send may cost on a chain, or why that is unknown. */
export type SendFeeCeiling = { wei: bigint; from: string } | { unread: string };

/** What a pass fixes about how its sends are made. */
export interface StepSenderConfig {
  /** The pass's name, as its log lines carry it. */
  pass: string;
  /** Every function the pass calls, and the errors it may revert with. */
  abi: Abi;
  /** Sends per chain per run. */
  maxSends: number;
  /** Sends per step per run, when the pass has several independent steps.
   *  Their sum may not exceed `maxSends`, so every step keeps its own share
   *  whatever the steps before it found to do: an early step with a long
   *  queue cannot leave a later one with nothing, run after run. A step that
   *  reaches its share is skipped for the rest of the run (`budgetReached`)
   *  while the other steps go on. With this set, a call from a step it does
   *  not name is a programming error and throws. */
  stepBudgets?: Readonly<Record<string, number>>;
  /** How long a send's receipt is waited for. */
  receiptTimeoutMs: number;
  /** Refusals that mean another caller got there first: skipped, not refused. */
  races: ReadonlySet<string>;
  /** The refusal a paused protocol gives: it stops the run, said apart. */
  pausedRefusal: string;
  /** Refusals returned to the step but not recorded as the run's refusals
   *  (an expected wait the step reports in its own words). */
  unrecorded?: ReadonlySet<string>;
  /** How a call's subject reads in a sentence (`day 3`, `era 2`). */
  describe: (subject: number | string) => string;
  /** What this pass's sends spend, as a refused send names it (`the gas`,
   *  `the gas and CCIP fee`). */
  spends: string;
  /** The contract every call goes to; the chain's Diamond when absent. */
  target?: Address;
}

/** What one chain's run gives the sender. */
export interface StepSenderDeps {
  /** The network this run works on: every decision the sender records names
   *  it, including one made before the signing context is built (#3920). */
  chainId: number;
  /** The signing context, built only when there is something to send. */
  context: () => KeeperContext | null;
  /** No send starts at or after this. */
  sendDeadline: number;
  /** The paid-send ceiling; absent for a pass that never pays. */
  feeCeiling?: SendFeeCeiling;
}

/** `step:subject` → why, where a step's own write is a keeper rule that
 *  declined the call before sending: recorded as a skip (#3920). The sender's
 *  own writes go through `setQuiet`, which records nothing, since the sender
 *  records each of those itself with its true outcome. */
class DeclineMap extends Map<string, string> {
  constructor(private readonly onDecline: (key: string, why: string) => void) {
    super();
  }

  override set(key: string, why: string): this {
    // Map's constructor calls set for initial entries, before onDecline exists.
    if (this.onDecline) this.onDecline(key, why);
    return super.set(key, why);
  }

  setQuiet(key: string, why: string): void {
    super.set(key, why);
  }
}

/** A `step:subject` key split at its first colon. */
function splitKey(key: string): { step: string; subject: string } {
  const i = key.indexOf(':');
  return i < 0 ? { step: '', subject: key } : { step: key.slice(0, i), subject: key.slice(i + 1) };
}

export class StepSender {
  private ctx: KeeperContext | null | undefined;
  private sends = 0;
  private pendingChecked = false;
  /** The late handovers of the keeper's own sends counted when the run looked
   *  for an unmined one: every call's attempt starts from this count. */
  private lateAtCheck = 0;
  stopped = false;
  stopReason = '';
  /** Why the run stopped sending, when that is a fault that can repeat run
   *  after run (no key, an RPC that does not answer, a send the node refused,
   *  a receipt not seen, a transaction of this keeper's still unmined). Null
   *  for an ordinary stop (the send budget or the run's deadline, which the
   *  next run continues from) and for a pause, which is said apart. */
  stall: string | null = null;
  /** Writes that went out and may have landed: landed, or sent with no
   *  receipt seen. A write known to have reverted is not counted. */
  maybeSent = 0;
  /** The receipt of the last call, when it landed (null otherwise). */
  receipt: TransactionReceipt | null = null;
  /** The contract's refusal of the last call's simulation, by its decoded
   *  name and arguments (null otherwise), for a step whose next move depends
   *  on what the refusal carries, such as when a wait ends. */
  refusal: { name: string; args: readonly unknown[] } | null = null;
  /** `step:subject` → why, for calls refused this run (by the contract, or
   *  declined by the step before sending). */
  readonly refused: Map<string, string> = new DeclineMap((key, why) => this.decide(key, 'skipped', why));
  /** `step:subject` keys whose call landed this run. */
  readonly landed = new Set<string>();
  /** Steps that used their whole `stepBudgets` share this run. */
  readonly budgetReached = new Set<string>();
  private readonly stepSends = new Map<string, number>();
  /** `step:subject` → what could not be read, for steps a failed read kept
   *  from being tried this run. Every step that skips on an unknown says so
   *  here, so nothing is held by a read silently. */
  readonly unread = new Map<string, string>();

  constructor(
    private readonly config: StepSenderConfig,
    private readonly deps: StepSenderDeps,
  ) {
    const shares = Object.values(config.stepBudgets ?? {});
    const sum = shares.reduce((a, b) => a + b, 0);
    if (shares.some((n) => !Number.isInteger(n) || n < 1) || sum > config.maxSends) {
      throw new Error(`${config.pass}: step budgets must be positive whole numbers summing to at most maxSends (${config.maxSends})`);
    }
  }

  /** Record that `what` could not be read, keeping `step:subject` from being
   *  worked this run. Several reads for one step are all named. */
  noteUnread(key: string, what: string): void {
    this.decide(key, 'unread', what);
    const had = this.unread.get(key);
    if (had === undefined) this.unread.set(key, what);
    else if (!had.split('; ').includes(what)) this.unread.set(key, `${had}; ${what}`);
  }

  /** Record one decision about `key` in the run's decision record. */
  private decide(key: string, outcome: DecisionOutcome, reason: string, tx?: string): void {
    const { step, subject } = splitKey(key);
    recordDecision({ chainId: this.deps.chainId, step, subject, outcome, reason, tx: tx ?? null });
  }

  /** A contract refusal, as the record keeps it: the decoded name, its
   *  selector when known and its values (addresses withheld by the record). */
  private static refusalText(name: string, args: readonly unknown[]): string {
    if (args.length === 0) return name;
    const shown = args.map((a) => (typeof a === 'bigint' ? a.toString() : typeof a === 'string' ? a : JSON.stringify(a, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))));
    return `${name}(${shown.join(', ')})`;
  }

  /** The run was stopped by a paused protocol. */
  get paused(): boolean {
    return this.stopReason === this.config.pausedRefusal;
  }

  /** Sends this run has made so far. */
  get sent(): number {
    return this.sends;
  }

  /** Stop the run, recording why the call on `key` was not made. */
  private stopAt(key: string, why: string, reason: string, stall: string | null = null): 'skipped' {
    this.decide(key, 'skipped', reason);
    return this.stop(why, stall);
  }

  private stop(why: string, stall: string | null = null): 'skipped' {
    this.stopped = true;
    this.stopReason = why;
    this.stall = stall;
    return 'skipped';
  }

  /**
   * Whether the contract would take `functionName(args)` from this keeper on
   * the current state, by simulation alone: nothing is sent, no budget is
   * spent and nothing is recorded against a step. Null when that cannot be
   * told: no signing key for the chain, or the RPC did not answer.
   */
  async wouldTake(functionName: string, args: readonly unknown[]): Promise<boolean | null> {
    if (this.ctx === undefined) this.ctx = this.deps.context();
    const ctx = this.ctx;
    if (!ctx) return null;
    try {
      await ctx.client.simulateContract({ address: this.config.target ?? ctx.diamond, abi: this.config.abi, functionName, args, account: ctx.wallet.account! });
      return true;
    } catch (err) {
      if (err instanceof PastRunDeadline) throw err;
      return 'unread' in classify(err) ? null : false;
    }
  }

  /**
   * Simulate `functionName` on the current state and, unless that refuses it,
   * send it and wait for its receipt. `worth`, when given, reads the
   * simulation's return value and says whether the call would do anything; a
   * call it judges idle is not sent (an always-succeeding continuation that
   * would only burn gas). `to`, when given, is the contract this one call goes
   * to instead of the pass's `target` (a user's vault, #3379 B2).
   */
  async call(
    step: string,
    subject: number | string,
    functionName: string,
    args: readonly unknown[],
    value: bigint = 0n,
    worth?: (simulated: unknown) => boolean,
    to?: Address,
  ): Promise<CallResult> {
    this.receipt = null;
    this.refusal = null;
    const { abi, pass, describe } = this.config;
    const key = `${step}:${subject}`;
    if (this.stopped) {
      this.decide(key, 'skipped', `the run stopped sending earlier (${this.stopReason}); next run`);
      return 'skipped';
    }
    // The fee ceiling is checked before anything else is read: a send that
    // would pay more than it, or a ceiling that cannot be read, goes nowhere.
    if (value > 0n) {
      const cap = this.deps.feeCeiling ?? { unread: 'no fee ceiling is configured for this pass' };
      if ('unread' in cap) {
        this.noteUnread(key, cap.unread);
        return 'skipped';
      }
      if (value > cap.wei) {
        const why = `its quoted CCIP fee of ${value} wei is above this keeper's ceiling of ${cap.wei} wei on this chain (${cap.from}), so nothing was paid or sent; it goes out once the quote is at or under the ceiling, or the ceiling is raised`;
        (this.refused as DeclineMap).setQuiet(key, why);
        this.decide(key, 'skipped', why);
        return why;
      }
    }
    const share = this.config.stepBudgets === undefined ? undefined : this.config.stepBudgets[step];
    if (this.config.stepBudgets !== undefined && share === undefined) {
      throw new Error(`${pass}: step '${step}' has no send budget`);
    }
    if (share !== undefined && (this.stepSends.get(step) ?? 0) >= share) {
      this.budgetReached.add(step);
      this.decide(key, 'skipped', `this step's send budget for the run (${share}) is used; next run`);
      return 'skipped';
    }
    if (this.sends >= this.config.maxSends) return this.stopAt(key, 'send-budget', `the run's send budget (${this.config.maxSends}) is used; next run`);
    if (Date.now() >= this.deps.sendDeadline) return this.stopAt(key, 'deadline', "past the run's send deadline; next run");
    if (this.ctx === undefined) this.ctx = this.deps.context();
    const ctx = this.ctx;
    if (!ctx) return this.stopAt(key, 'no-signing-key', 'no signing key for this chain', 'it has no signing key for this chain, so it sent nothing');
    // A transaction of this keeper's still unmined (an earlier run's whose
    // receipt was not seen, or another pass's) may be this very step: the
    // state reads as before it, and a second send would queue behind it only
    // to revert once it lands. Nothing persists between runs, so the chain is
    // asked, once per run, before the first send.
    if (!this.pendingChecked) {
      let pending: string | null;
      this.lateAtCheck = lateHandovers(ctx.chainId, ctx.wallet.account!.address);
      try {
        pending = await keeperTxPending(ctx.client as PublicClient, ctx.wallet.account!.address, ctx.chainId);
      } catch (err) {
        if (err instanceof PastRunDeadline) return this.stopAt(key, 'deadline', "past the run's read cutoff; next run");
        console.error(`[keeper] ${pass} chain=${ctx.chainId} the keeper's pending transactions could not be read: ${shortErr(err)}`);
        this.decide(key, 'unread', `whether a transaction of the keeper's own is still unmined (${shortErr(err)})`);
        return this.stop('rpc-unavailable', `it could not read whether a transaction of its own is still unmined (${shortErr(err)}), so it sent nothing`);
      }
      if (pending !== null) return this.stopAt(key, pending, `a transaction of the keeper's own is still unmined on this chain (${pending})`, `a transaction of its own is still unmined on this chain (${pending}), so it sent nothing behind it`);
      this.pendingChecked = true;
    }
    // One provider for the simulation and the send it leads to (#4921). The
    // simulation is the last check: it is one decision, and `worth` reads its
    // result. What follows, the gas estimate and the send, judges nothing.
    const made = await sendSimulated(
      ctx,
      { address: to ?? this.config.target ?? ctx.diamond, abi, functionName, args, value },
      {
        worth,
        opening: (on) => noteLateBaseline(on.client, on.chainId, on.wallet.account!.address, this.lateAtCheck),
        // The send is made with its subject named, so the broadcast path
        // records it against this pass, step and subject (#3920).
        around: (send) => withSubject(ctx.chainId, step, subject, send),
      },
    );
    if (made.at === 'simulation') {
      const { err } = made;
      if (err instanceof PastRunDeadline) return this.stopAt(key, 'deadline', "past the run's read cutoff; next run");
      const c = classify(err);
      if ('unread' in c) {
        // No answer from the contract is not its refusal: say nothing about
        // the subject, and stop sending on this RPC for the run.
        console.error(`[keeper] ${pass} chain=${ctx.chainId} ${functionName}(${subject}) not simulated, the RPC did not answer: ${c.unread}`);
        this.noteUnread(key, 'the simulation of the call (the RPC did not answer)');
        return this.stop('rpc-unavailable', `the RPC did not answer the simulation of ${functionName} for ${describe(subject)}, so it sent nothing more`);
      }
      const reason = c.refused;
      this.refusal = { name: reason, args: revertArgs(err) };
      const said = StepSender.refusalText(reason, this.refusal.args);
      const selector = revertSelector(err);
      const refusal = selector === undefined ? said : `${said} [${selector}]`;
      if (reason === this.config.pausedRefusal) {
        this.decide(key, 'refused', refusal);
        return this.stop(reason);
      }
      if (this.config.races.has(reason)) {
        this.decide(key, 'skipped', `another caller got there first: ${refusal}`);
        return 'skipped';
      }
      // An expected wait the step reports in its own words is the contract's
      // answer all the same, so the record keeps it as a refusal.
      this.decide(key, 'refused', refusal);
      if (!this.config.unrecorded?.has(reason)) (this.refused as DeclineMap).setQuiet(key, reason);
      return reason;
    }
    if (made.at === 'idle') {
      this.decide(key, 'skipped', `the simulation shows ${functionName} would do nothing now`);
      return 'idle';
    }
    this.sends += 1;
    this.stepSends.set(step, (this.stepSends.get(step) ?? 0) + 1);
    const label = `[keeper] ${pass} chain=${ctx.chainId} ${functionName}(${subject})`;
    if (made.at === 'send') {
      const { err } = made;
      // A deferral sent nothing, and says so.
      const deferral = sendDeferral(err);
      reportSendError(label, err, `send failed: ${shortErr(err)}`);
      if (deferral) return this.stopAt(key, deferral.slug, `${deferral.because}; nothing sent, next run`);
      // Only a send the node did not answer may have gone out (a timeout, a
      // lost response, a nonce already taken): one the node refused outright
      // (insufficient funds, a coded RPC refusal) left nothing.
      const refused = isDefinitiveRejection(err);
      if (!refused) this.maybeSent += 1;
      this.decide(key, 'failed', `the node ${refused ? 'refused' : 'did not answer'} the send of ${functionName} (${shortErr(err)})${refused ? '; nothing went out' : '; it may still have gone out'}`);
      return this.stop(
        'send-failed',
        `the node ${refused ? 'refused' : 'did not answer'} its send of ${functionName} for ${describe(subject)} (${shortErr(err)})${refused ? ', so nothing went out' : ', which may still have gone out'}; a refusal like insufficient funds for ${this.config.spends} repeats every run until it is fixed`,
      );
    }
    const { hash } = made;
    console.log(`${label} value=${value} tx=${hash}`);
    try {
      const receipt = await ownReceipt(made.client, { hash, timeout: this.config.receiptTimeoutMs });
      if (receipt.status !== 'success') {
        (this.refused as DeclineMap).setQuiet(key, `reverted on chain (tx ${hash})`);
        this.decide(key, 'failed', `${functionName} reverted on chain`, hash);
        return `reverted on chain (tx ${hash})`;
      }
      this.receipt = receipt;
    } catch (err) {
      console.error(`${label} receipt not seen in time: ${shortErr(err)}`);
      this.maybeSent += 1;
      this.decide(key, 'unread', `${functionName} was sent, and its receipt was not seen in time; it may still land`, hash);
      return this.stop('receipt-timeout', `it saw no receipt for ${functionName} for ${describe(subject)} (tx ${hash}) in time; it may still land`);
    }
    this.maybeSent += 1;
    this.landed.add(key);
    this.decide(key, 'acted', functionName, hash);
    return 'landed';
  }
}
