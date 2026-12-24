/**
 * Signed safety steps (#4201): the fee relayer.
 *
 * Design: `docs/DesignsAndPlans/SignedSafetyStepDesign.md` §5. A position
 * holder signs one typed message for one step on one loan (repay, add
 * collateral, claim into the vault). The agent checks it and writes it to the
 * shared queue (`safety_step_queue`); this module, run by its own unit beside
 * the keeper with its own key (`keeper-host.mjs --safety-relayer`), sends it
 * and pays the network fee.
 *
 * Every queued row is untrusted. Before it sends, the relayer:
 *   1. reads the stored message back and confirms the row's columns are the
 *      message's own (network, Diamond, signer, nonce, digest);
 *   2. applies the one admission rule the agent applied
 *      (`@vaipakam/lib/safetyStepAdmission`): Diamond, deadline, signature
 *      (a contract wallet's through a read call), unused nonce;
 *   3. applies its own limits, from the keeper's PRIVATE database, which no
 *      other Worker can write: the most one send may cost, the most a day's
 *      sends may cost, the most sends for one signer in a day, and the
 *      balance it keeps;
 *   4. simulates the real call from its own address, and sends only a call
 *      that would run.
 * A row stopped at any step is marked with the reason in words, which the app
 * reads back. Every send is reserved in the private ledger at its worst-case
 * fee BEFORE it goes out, and the signed transaction's hash and nonce are
 * recorded there before it is broadcast. The row's lifecycle, and so what the
 * relayer counts against its money, is one model (`ledgerFee`, below); the
 * day's spend, the fees still owed for the balance floor and settlement all
 * derive from it. Settlement reads the hash from the private ledger only,
 * never from the shared queue row, which any writer of the shared database
 * could change.
 *
 * Disarmed by default: without `SAFETY_RELAYER_ENABLED` nothing is read from
 * the queue and nothing is sent; the relayer still writes its display copy,
 * marked not armed, so the agent refuses to queue and the app offers "send it
 * yourself". The entries are open to anyone, so a holder never depends on it.
 *
 * The send needs SafetyStepFacet's ABI, which is bound from the compiled
 * facet once it exists (never typed by hand). Until then the chain client is
 * unbound, and the relayer says so in its display copy and sends nothing.
 */
import { redactedError, summarizeFailure } from '@vaipakam/lib/errorDescription';
import type { Address, Hex } from 'viem';
import { parseSafetyStep, safetyStepDigest, type SafetyStep } from '@vaipakam/lib/safetyStep';
import { admitSafetyStep, describeSafetyRefusal, type SafetyStepReader } from '@vaipakam/lib/safetyStepAdmission';
import { assertGuardedWriteLanded, epochWriteGuard } from './epochFence';

/** Queued rows read per network per run. */
export const QUEUE_PAGE = 20;
/** How long one run keeps taking rows on one network. A row's checks can each
 *  wait out a read's time limit; what is not taken by then has the next run's
 *  first turns, and the networks after this one are not held up. */
export const TAKE_WINDOW_SEC = 40;
/** Sends per network per run: a burst is spread over minutes, so a fee
 *  spike or a bad batch cannot spend a day's limit in one run. */
export const MAX_SENDS_PER_RUN = 5;
/** A reservation with no transaction recorded this long ago is released:
 *  the run that made it stopped before signing (or lost the lease), and the
 *  conditional hash record below means it can no longer send. */
export const STALE_SENDING_SEC = 10 * 60;

/*
 * The ledger row lifecycle (`safety_relayer_send.outcome`, Codex #4260 r4).
 * One model; `ledgerFee` is its only reading of money.
 *
 *   reserved  LIABLE at reserved_fee_wei. Written before signing. No hash, and
 *             so nothing broadcast: the hash is recorded (the step to `sent`)
 *             BEFORE the broadcast, and only from `reserved`.
 *   sent      LIABLE at reserved_fee_wei. tx_hash and tx_nonce recorded; the
 *             transaction may be in flight. It stays liable for as long as it
 *             could still be mined, past the step's deadline too, because a
 *             mined transaction that reverts still pays gas.
 *   landed / reverted
 *             PAID fee_wei, from the transaction's receipt.
 *   not-sent  RELEASED, 0. Leaves only `reserved`: signing failed in the run
 *             itself, or the reservation is older than STALE_SENDING_SEC.
 *   dropped   RELEASED, 0. Leaves only `sent`: the relayer account's
 *             FINALIZED nonce has passed tx_nonce and this hash has no
 *             receipt (the nonce is read first, then the receipt), so another
 *             transaction took that nonce and this one can never be mined.
 *
 * So a liability is released only by a receipt or by the account's own nonce,
 * never by a clock or a deadline alone. Liability is the relayer ACCOUNT's, one per
 * network, so it is counted and settled per network whatever the row's
 * Diamond; a row keeps its own Diamond when it moves (Codex #4260 r5). Every move is a conditional UPDATE
 * from the one state it leaves, so two runs can never both move a row: in
 * particular a run whose reservation another run released finds its hash
 * record refused and broadcasts nothing.
 *
 * Who may move rows: the holder of the `safety-relayer` lease. The run claims
 * it before starting, renews it before every send (`holdLease`, and stops when
 * it is lost), and the tick runner renews it while a run outlasts a minute.
 */
export const LIABLE_OUTCOMES = ['reserved', 'sent'] as const;
export const PAID_OUTCOMES = ['landed', 'reverted'] as const;
export const RELEASED_OUTCOMES = ['not-sent', 'dropped'] as const;
const LIABLE_SQL = `outcome IN (${LIABLE_OUTCOMES.map((o) => `'${o}'`).join(', ')})`;

/** What one ledger row counts against the relayer's money: its reservation
 *  while liable, the fee its receipt shows once paid, nothing once released.
 *  An outcome this build does not know counts as liable, the safe side. */
export function ledgerFee(row: { outcome: string; reserved_fee_wei: string; fee_wei: string | null }): bigint {
  if ((RELEASED_OUTCOMES as readonly string[]).includes(row.outcome)) return 0n;
  if ((PAID_OUTCOMES as readonly string[]).includes(row.outcome) && row.fee_wei !== null) return BigInt(row.fee_wei);
  return BigInt(row.reserved_fee_wei);
}

/** The operator's limits for one network, from the private database. */
export interface RelayerLimits {
  maxFeePerSendWei: bigint;
  maxSpendPerDayWei: bigint;
  maxSendsPerSigner: number;
  minBalanceWei: bigint;
}

/** What one send would cost, or why the call would not run. */
/** `otherFeeWei` is the most the send pays outside `gas x maxFeePerGas` (an
 *  OP-stack network's L1 data fee and operator fee; 0 elsewhere), so the
 *  limits and the reservation see the whole fee (Codex #4260 r2). */
export type RelayerQuote = { ok: true; gas: bigint; maxFeePerGas: bigint; otherFeeWei: bigint } | { ok: false; reason: string };

/** The chain side of one network. The real one (`host/safetyRelayerChain.ts`)
 *  binds SafetyStepFacet's ABI; tests use a fake. */
export interface RelayerChain {
  chainId: number;
  diamond: Address;
  relayer: Address;
  reader: SafetyStepReader;
  /** Null when this build cannot send yet, with the reason. */
  unbound: string | null;
  balance(): Promise<bigint>;
  /** Simulate the step's entry from the relayer; the gas it needs and the
   *  max fee per gas a send would offer, or the refusal decoded in words. */
  quote(step: SafetyStep): Promise<RelayerQuote>;
  /** Sign the step's transaction locally: nothing reaches the network, so a
   *  failure here means nothing went out. */
  sign(step: SafetyStep, gas: bigint, maxFeePerGas: bigint): Promise<{ hash: Hex; raw: Hex; nonce: number }>;
  /** The relayer account's nonce at the finalized block: a send of its own at
   *  a lower nonce with no receipt can never be mined. */
  finalizedNonce(): Promise<number>;
  /** Broadcast a signed transaction. A failure here is ambiguous: the node
   *  may have taken it before its answer was lost. */
  broadcast(raw: Hex): Promise<void>;
  /** 'pending' while not mined. */
  receipt(hash: Hex): Promise<'pending' | { status: 'success' | 'reverted'; feeWei: bigint }>;
}

export interface SafetyRelayerDeps {
  /** The shared database: the queue and the display copy. */
  db: D1Database;
  /** The keeper's private database: the limits and the spend ledger. */
  keeperDb: D1Database;
  chains: RelayerChain[];
  armed: boolean;
  /** Renew the `safety-relayer` lease; false when it is held by another
   *  runner, and the run then sends nothing more. */
  holdLease(): Promise<boolean>;
  nowSec(): number;
  log(line: string): void;
}

interface QueueRow {
  id: number;
  chain_id: number;
  diamond: string;
  kind: string;
  signer: string;
  nonce: string;
  digest: string;
  wire: string;
  status: string;
  tx_hash: string | null;
  updated_at: number;
}

export function utcDay(sec: number): string {
  return new Date(sec * 1000).toISOString().slice(0, 10);
}

/** One relayer run over every network. */
export async function runSafetyRelayer(deps: SafetyRelayerDeps): Promise<void> {
  for (const chain of deps.chains) {
    try {
      await runChain(deps, chain);
    } catch (err) {
      deps.log(`[safety-relayer] network ${chain.chainId}: run stopped: ${redactedError(err, { stack: false })}`);
    }
  }
}

/** The operator's limits for this network AND this Diamond. A fresh Diamond
 *  starts with none, so the relayer sends nothing to it until the operator
 *  sets them again: limits approved for one deployment never carry over. */
async function readLimits(keeperDb: D1Database, chainId: number, diamond: Address): Promise<RelayerLimits | null> {
  const row = await keeperDb
    .prepare(
      `SELECT max_fee_per_send_wei, max_spend_per_day_wei, max_sends_per_signer, min_balance_wei
         FROM safety_relayer_limits WHERE chain_id = ? AND diamond = ?`,
    )
    .bind(chainId, diamond.toLowerCase())
    .first<{ max_fee_per_send_wei: string; max_spend_per_day_wei: string; max_sends_per_signer: number; min_balance_wei: string }>();
  if (!row) return null;
  try {
    return {
      maxFeePerSendWei: BigInt(row.max_fee_per_send_wei),
      maxSpendPerDayWei: BigInt(row.max_spend_per_day_wei),
      maxSendsPerSigner: Number(row.max_sends_per_signer),
      minBalanceWei: BigInt(row.min_balance_wei),
    };
  } catch {
    return null;
  }
}

/** Today's spend on one network and each signer's sends today. */
async function readSpend(keeperDb: D1Database, chainId: number, day: string): Promise<{ spent: bigint; bySigner: Map<string, number> }> {
  const { results } = await keeperDb
    .prepare(`SELECT signer, reserved_fee_wei, fee_wei, outcome FROM safety_relayer_send WHERE chain_id = ? AND day = ?`)
    .bind(chainId, day)
    .all<{ signer: string; reserved_fee_wei: string; fee_wei: string | null; outcome: string }>();
  let spent = 0n;
  const bySigner = new Map<string, number>();
  for (const r of results ?? []) {
    if ((RELEASED_OUTCOMES as readonly string[]).includes(r.outcome)) continue;
    spent += ledgerFee(r);
    bySigner.set(r.signer, (bySigner.get(r.signer) ?? 0) + 1);
  }
  return { spent, bySigner };
}

/** Every fee the relayer may still owe on this network: the liable rows of
 *  the ledger model above, on any day and any Diamond, since they all pay
 *  from the one relayer account. The balance read at `latest` does not yet
 *  show these, so the floor is checked against the balance less them
 *  (Codex #4260 r3, r4). Run after settlement, so a send whose receipt or
 *  nonce has settled it no longer counts. */
export async function readOutstanding(keeperDb: D1Database, chainId: number): Promise<bigint> {
  const { results } = await keeperDb
    .prepare(`SELECT outcome, reserved_fee_wei, fee_wei FROM safety_relayer_send WHERE chain_id = ? AND ${LIABLE_SQL}`)
    .bind(chainId)
    .all<{ outcome: string; reserved_fee_wei: string; fee_wei: string | null }>();
  let out = 0n;
  for (const r of results ?? []) out += ledgerFee(r);
  return out;
}

async function writeDisplay(
  deps: SafetyRelayerDeps,
  chain: RelayerChain,
  shown: { armed: boolean; balance: bigint | null; spent: bigint; day: string; limits: RelayerLimits | null; note: string | null },
): Promise<void> {
  const limits = shown.limits
    ? {
        maxFeePerSendWei: shown.limits.maxFeePerSendWei.toString(),
        maxSpendPerDayWei: shown.limits.maxSpendPerDayWei.toString(),
        maxSendsPerSigner: shown.limits.maxSendsPerSigner,
        minBalanceWei: shown.limits.minBalanceWei.toString(),
      }
    : null;
  // Guarded in the statement (epochFence.ts): the indexer resets this
  // chain's rows when its Diamond changes, so the copy is written only while
  // the indexer is settled on the Diamond this relayer was started for.
  const guard = epochWriteGuard(chain.chainId);
  const result = await deps.db
    .prepare(
      `INSERT INTO safety_relayer_status
         (chain_id, relayer, armed, balance_wei, spent_today_wei, spend_day, limits_json, note, updated_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${guard.where}
       ON CONFLICT (chain_id) DO UPDATE SET
         relayer = excluded.relayer, armed = excluded.armed, balance_wei = excluded.balance_wei,
         spent_today_wei = excluded.spent_today_wei, spend_day = excluded.spend_day,
         limits_json = excluded.limits_json, note = excluded.note, updated_at = excluded.updated_at`,
    )
    .bind(
      chain.chainId,
      chain.relayer.toLowerCase(),
      shown.armed ? 1 : 0,
      shown.balance === null ? null : shown.balance.toString(),
      shown.spent.toString(),
      shown.day,
      JSON.stringify(limits),
      shown.note,
      deps.nowSec(),
      ...guard.binds,
    )
    .run();
  assertGuardedWriteLanded(result, `safety_relayer_status for chain ${chain.chainId}`);
}

/** Move one queue row from `from` to `to`. False when the row was not in
 *  `from`, or when the statement's epoch guard refused it (the indexer is no
 *  longer settled on this chain's Diamond): either way nothing changed, and a
 *  row that could not be taken for sending is never sent. */
async function markRow(
  db: D1Database,
  chainId: number,
  id: number,
  from: string,
  to: string,
  reason: string | null,
  now: number,
  txHash?: Hex,
): Promise<boolean> {
  const guard = epochWriteGuard(chainId);
  const r = await db
    .prepare(
      `UPDATE safety_step_queue SET status = ?, reason = ?, tx_hash = COALESCE(?, tx_hash), updated_at = ?
        WHERE id = ? AND status = ? AND ${guard.where}`,
    )
    .bind(to, reason, txHash ?? null, now, id, from, ...guard.binds)
    .run();
  return (r.meta?.changes ?? 0) > 0;
}

/** Rows taken on each network's Diamond since the relayer started: which of the
 *  two lines the next row comes from. A restart costs one turn. */
const rowsTaken = new Map<string, number>();
const takenKey = (chain: Pick<RelayerChain, 'chainId' | 'diamond'>) => `${chain.chainId}:${chain.diamond.toLowerCase()}`;

/** Forget whose turn it is (tests). */
export function forgetRowsTaken(): void {
  rowsTaken.clear();
}

/**
 * The rows this run works, in turn. Two lines share the page one for one:
 * rows no run has taken yet, oldest first, and rows an earlier run took and
 * could not finish (a check that could not run), the least recently taken
 * first. So a row that cannot be checked waits behind the others instead of
 * keeping its place at the front, a new step is not held back by rows being
 * tried again, and a row being tried again is not held back by new ones.
 * `takeRow` is what moves a row from the first line to the second: a queued
 * row's `updated_at` is its arrival until a run takes it.
 */
async function queuePage(deps: SafetyRelayerDeps, chain: RelayerChain): Promise<QueueRow[]> {
  const line = async (which: string, order: string): Promise<QueueRow[]> => {
    const { results } = await deps.db
      .prepare(
        `SELECT id, chain_id, diamond, kind, signer, nonce, digest, wire, status, tx_hash, updated_at
           FROM safety_step_queue
          WHERE chain_id = ? AND diamond = ? AND status = 'queued' AND ${which}
          ORDER BY ${order} LIMIT ?`,
      )
      .bind(chain.chainId, chain.diamond.toLowerCase(), QUEUE_PAGE)
      .all<QueueRow>();
    return results ?? [];
  };
  const fresh = await line('updated_at <= received_at', 'id');
  const again = await line('updated_at > received_at', 'updated_at, id');
  // The line whose turn it is goes first: a run that has time for one row
  // only still alternates, because the count runs on between runs.
  const lines = (rowsTaken.get(takenKey(chain)) ?? 0) % 2 === 0 ? [fresh, again] : [again, fresh];
  const page: QueueRow[] = [];
  for (let i = 0; i < Math.max(fresh.length, again.length); i += 1) {
    for (const l of lines) if (i < l.length) page.push(l[i]);
  }
  return page.slice(0, QUEUE_PAGE);
}

/** Take one queued row's turn: recorded before its checks, so a run that
 *  stops inside them still leaves the row behind the ones it kept waiting.
 *  False when the row is no longer queued, or the epoch guard refused it. */
async function takeRow(db: D1Database, chainId: number, id: number, now: number): Promise<boolean> {
  const guard = epochWriteGuard(chainId);
  const r = await db
    .prepare(`UPDATE safety_step_queue SET updated_at = MAX(?, received_at + 1) WHERE id = ? AND status = 'queued' AND ${guard.where}`)
    .bind(now, id, ...guard.binds)
    .run();
  return (r.meta?.changes ?? 0) > 0;
}

/** Close every queued row whose deadline has passed, wherever it stands in
 *  the queue: a row the page does not reach must not read as still waiting. */
async function expireQueued(db: D1Database, chain: RelayerChain, now: number): Promise<void> {
  const guard = epochWriteGuard(chain.chainId);
  await db
    .prepare(
      `UPDATE safety_step_queue
          SET status = 'expired', reason = 'the deadline ' || deadline || ' passed before it was sent', updated_at = ?
        WHERE chain_id = ? AND diamond = ? AND status = 'queued' AND deadline < ? AND ${guard.where}`,
    )
    .bind(now, chain.chainId, chain.diamond.toLowerCase(), now, ...guard.binds)
    .run();
}

async function runChain(deps: SafetyRelayerDeps, chain: RelayerChain): Promise<void> {
  const now = deps.nowSec();
  const day = utcDay(now);
  const limits = await readLimits(deps.keeperDb, chain.chainId, chain.diamond);
  const { spent: spentAtStart } = await readSpend(deps.keeperDb, chain.chainId, day);
  const balanceRead = async () => {
    try {
      return await chain.balance();
    } catch {
      return null;
    }
  };

  const idle = async (note: string) => {
    await writeDisplay(deps, chain, { armed: false, balance: await balanceRead(), spent: spentAtStart, day, limits, note });
  };
  if (!deps.armed) return idle('not armed (SAFETY_RELAYER_ENABLED is unset)');
  if (chain.unbound !== null) return idle(chain.unbound);
  // Settlement before the limits: what the relayer account may still owe on
  // this network is reconciled even while a fresh Diamond has no limits yet.
  await settleSending(deps, chain, now);
  if (limits === null) return idle('no limits are set for this network and Diamond, so nothing is sent');

  let balance = await balanceRead();
  if (balance === null) return idle('the relayer balance could not be read');
  let { spent, bySigner } = await readSpend(deps.keeperDb, chain.chainId, day);
  // What the balance can still pay: the balance less every fee reserved by
  // an earlier run and not yet settled. This run's sends come off it as they
  // are reserved.
  let available = balance - (await readOutstanding(deps.keeperDb, chain.chainId));

  await expireQueued(deps.db, chain, now);
  let sends = 0;
  for (const row of await queuePage(deps, chain)) {
    if (sends >= MAX_SENDS_PER_RUN || deps.nowSec() - now >= TAKE_WINDOW_SEC) break;
    if (!(await takeRow(deps.db, chain.chainId, row.id, now))) continue;
    rowsTaken.set(takenKey(chain), (rowsTaken.get(takenKey(chain)) ?? 0) + 1);
    const refuse = (reason: string) => markRow(deps.db, chain.chainId, row.id, 'queued', 'refused', reason, now);

    // 1. The row is the message's own.
    let parsedWire: unknown;
    try {
      parsedWire = JSON.parse(row.wire);
    } catch {
      parsedWire = null;
    }
    const parsed = parseSafetyStep(parsedWire);
    if ('refused' in parsed) {
      await refuse(`the stored message does not read as a safety step (${parsed.refused.field} ${parsed.refused.problem})`);
      continue;
    }
    const step = parsed.step;
    if (
      step.chainId !== row.chain_id ||
      step.diamond.toLowerCase() !== row.diamond ||
      step.kind !== row.kind ||
      step.message.signer.toLowerCase() !== row.signer ||
      step.message.nonce.toString() !== row.nonce ||
      safetyStepDigest(step) !== row.digest
    ) {
      await refuse('the queue row does not match its own message');
      continue;
    }
    if (step.message.deadline < BigInt(now)) {
      await markRow(deps.db, chain.chainId, row.id, 'queued', 'expired', `the deadline ${step.message.deadline} passed before it was sent`, now);
      continue;
    }

    // 2. The admission rule, again.
    const admission = await admitSafetyStep(step, {
      nowSec: BigInt(now),
      diamondFor: (id) => (id === chain.chainId ? chain.diamond : undefined),
      reader: chain.reader,
      // The agent took the message when its deadline was at most an hour
      // ahead; the relayer re-checks only that it has not passed.
      maxDeadlineAheadSec: Number.MAX_SAFE_INTEGER,
    });
    if (!admission.ok) {
      const r = admission.refused;
      if (r.code === 'unavailable' || r.code === 'limited') {
        deps.log(`[safety-relayer] network ${chain.chainId}: row ${row.id} left queued: ${describeSafetyRefusal(r)}`);
        continue;
      }
      if (r.code === 'expired') {
        await markRow(deps.db, chain.chainId, row.id, 'queued', 'expired', describeSafetyRefusal(r), now);
      } else {
        await refuse(describeSafetyRefusal(r));
      }
      continue;
    }

    // 3. The relayer's limits.
    const signer = row.signer;
    if ((bySigner.get(signer) ?? 0) >= limits.maxSendsPerSigner) {
      await refuse(`this holder has had ${limits.maxSendsPerSigner} sponsored steps today on this network, the relayer's limit; the step can be sent directly`);
      continue;
    }

    // 4. The real call, simulated from the relayer.
    let quote: RelayerQuote;
    try {
      quote = await chain.quote(step);
    } catch (err) {
      deps.log(`[safety-relayer] network ${chain.chainId}: row ${row.id} left queued: the simulation could not run (${redactedError(err, { stack: false })})`);
      continue;
    }
    if (!quote.ok) {
      await refuse(`the step would not run now: ${quote.reason}`);
      continue;
    }
    const fee = quote.gas * quote.maxFeePerGas + quote.otherFeeWei;
    if (fee > limits.maxFeePerSendWei) {
      await refuse(`the network fee now (up to ${fee} wei) is above the relayer's limit for one step (${limits.maxFeePerSendWei} wei); the step can be sent directly`);
      continue;
    }
    if (spent + fee > limits.maxSpendPerDayWei) {
      await refuse(`the relayer has reached its daily spending limit on this network (${limits.maxSpendPerDayWei} wei); the step can be sent directly`);
      continue;
    }
    if (available - fee < limits.minBalanceWei) {
      await refuse('the relayer balance is too low to send this step; the step can be sent directly');
      continue;
    }

    // Hold the lease, reserve, take the row, send.
    if (!(await deps.holdLease())) {
      deps.log(`[safety-relayer] network ${chain.chainId}: the lease is held by another runner; this run sends nothing more`);
      break;
    }
    const reserved = await deps.keeperDb
      .prepare(
        `INSERT INTO safety_relayer_send
           (chain_id, diamond, day, queue_id, digest, signer, kind, reserved_fee_wei, outcome, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'reserved', ?)
         ON CONFLICT (chain_id, diamond, digest) DO NOTHING`,
      )
      .bind(chain.chainId, row.diamond, day, row.id, row.digest, signer, row.kind, fee.toString(), now)
      .run();
    if ((reserved.meta?.changes ?? 0) === 0) {
      await refuse('this message was already sent once by the relayer');
      continue;
    }
    if (!(await markRow(deps.db, chain.chainId, row.id, 'queued', 'sending', null, now))) {
      await moveLedger(deps.keeperDb, chain.chainId, row.diamond, row.digest, 'reserved', 'not-sent', 0n, now);
      continue;
    }
    let signedTx: { hash: Hex; raw: Hex; nonce: number };
    try {
      signedTx = await chain.sign(step, quote.gas, quote.maxFeePerGas);
    } catch (err) {
      // Signed locally: a failure here sent nothing.
      await moveLedger(deps.keeperDb, chain.chainId, row.diamond, row.digest, 'reserved', 'not-sent', 0n, now);
      await markRow(deps.db, chain.chainId, row.id, 'sending', 'refused', `the transaction could not be prepared and nothing went out (${summarizeFailure(err)})`, now);
      continue;
    }
    const hash = signedTx.hash;
    // The hash and nonce go into the private ledger BEFORE the broadcast, so
    // whatever the broadcast's answer, settlement knows which transaction to
    // read. Only from `reserved`: if another run released this reservation
    // (this one stalled past the lease), nothing is broadcast.
    const recorded = await deps.keeperDb
      .prepare(
        `UPDATE safety_relayer_send SET tx_hash = ?, tx_nonce = ?, outcome = 'sent'
          WHERE chain_id = ? AND diamond = ? AND digest = ? AND outcome = 'reserved'`,
      )
      .bind(hash, signedTx.nonce, chain.chainId, row.diamond, row.digest)
      .run();
    if ((recorded.meta?.changes ?? 0) === 0) {
      deps.log(`[safety-relayer] network ${chain.chainId}: row ${row.id} was released by another run before it was sent; nothing was broadcast`);
      break;
    }
    try {
      await chain.broadcast(signedTx.raw);
    } catch (err) {
      // Ambiguous: the node may have taken it before its answer was lost. The
      // reservation stays counted and the row stays taken until the receipt,
      // or the step's deadline and nonce, settle it.
      deps.log(
        `[safety-relayer] network ${chain.chainId}: row ${row.id} broadcast unanswered (${hash}); its fee stays reserved until its receipt or deadline settles it: ${redactedError(err, { stack: false })}`,
      );
    }
    {
      // The transaction is out: the ledger above holds its hash whatever
      // happens here. A refused guard means the indexer moved off this
      // Diamond, whose rows it is about to reset, so it is logged, not thrown.
      const guard = epochWriteGuard(chain.chainId);
      const r = await deps.db
        .prepare(`UPDATE safety_step_queue SET tx_hash = ?, updated_at = ? WHERE id = ? AND ${guard.where}`)
        .bind(hash, now, row.id, ...guard.binds)
        .run();
      if ((r.meta?.changes ?? 0) === 0) deps.log(`[safety-relayer] network ${chain.chainId}: row ${row.id} sent (${hash}) but not marked: the indexer's epoch moved`);
      // The shared copy is for the app to show; settlement never reads it.
    }
    deps.log(`[safety-relayer] network ${chain.chainId}: sent ${row.kind} for row ${row.id} (${hash}, up to ${fee} wei)`);
    sends += 1;
    spent += fee;
    balance -= fee;
    available -= fee;
    bySigner.set(signer, (bySigner.get(signer) ?? 0) + 1);
  }

  await writeDisplay(deps, chain, { armed: true, balance, spent, day, limits, note: null });
}

/** One move of the ledger model: from the state the row is in to the one it
 *  settles to, with the fee that state counts. Keyed by the row's OWN
 *  deployment (network, Diamond, digest), which may be a Diamond the relayer
 *  no longer serves. Conditional on `from`, so a row already moved by another
 *  run is left alone; true when this call moved it. */
async function moveLedger(
  keeperDb: D1Database,
  chainId: number,
  diamond: string,
  digest: string,
  from: (typeof LIABLE_OUTCOMES)[number],
  to: (typeof PAID_OUTCOMES)[number] | (typeof RELEASED_OUTCOMES)[number],
  feeWei: bigint,
  now: number,
): Promise<boolean> {
  const r = await keeperDb
    .prepare(
      `UPDATE safety_relayer_send SET outcome = ?, fee_wei = ?, settled_at = ?
        WHERE chain_id = ? AND diamond = ? AND digest = ? AND outcome = ?`,
    )
    .bind(to, feeWei.toString(), now, chainId, diamond, digest, from)
    .run();
  return (r.meta?.changes ?? 0) > 0;
}

/** The queue row's message, only when it is the one the private ledger
 *  reserved for (its digest is the ledger's own). The shared row is
 *  untrusted, so anything else is not read. */
async function ledgeredStep(db: D1Database, chain: RelayerChain, queueId: number, digest: string): Promise<SafetyStep | null> {
  const row = await db
    .prepare(`SELECT wire FROM safety_step_queue WHERE id = ? AND chain_id = ? AND diamond = ?`)
    .bind(queueId, chain.chainId, chain.diamond.toLowerCase())
    .first<{ wire: string }>();
  if (!row) return null;
  let wire: unknown;
  try {
    wire = JSON.parse(row.wire);
  } catch {
    return null;
  }
  const parsed = parseSafetyStep(wire);
  if (!('step' in parsed)) return null;
  const step = parsed.step;
  if (step.chainId !== chain.chainId || step.diamond.toLowerCase() !== chain.diamond.toLowerCase()) return null;
  return safetyStepDigest(step) === digest ? step : null;
}

/** Settle every liable row of the ledger model on this NETWORK, whatever its
 *  Diamond (Codex #4260 r5). The liability is the relayer account's, which
 *  is one per network, and `readOutstanding` counts it network-wide; a row
 *  left by a retired Diamond is settled the same way, from its receipt or the
 *  account's nonce, and keeps its own Diamond when it moves. Only the queue
 *  row of the CURRENT Diamond is updated: an older Diamond's queue rows are
 *  the indexer's to reset, and its nonce cannot be read through this
 *  Diamond.
 *  The ledger, which no other Worker can write, says which transaction each
 *  send is (hash and nonce, recorded before the broadcast) and which queue
 *  row it took; the shared queue row's own `tx_hash` is never read.
 *   - `sent`: settled from its receipt (landed or reverted, with the fee
 *     paid), else released as `dropped` once the account's finalized nonce
 *     has passed its nonce; otherwise it stays liable, whatever the clock.
 *     The finalized nonce is read once, before any receipt, so a transaction
 *     mined at that nonce already shows its receipt.
 *   - `reserved`: released as `not-sent` once older than STALE_SENDING_SEC.
 *     Nothing went out (no hash was recorded), and the conditional hash
 *     record means nothing can go out after this. */
async function settleSending(deps: SafetyRelayerDeps, chain: RelayerChain, now: number): Promise<void> {
  const diamond = chain.diamond.toLowerCase();
  const { results } = await deps.keeperDb
    .prepare(
      `SELECT diamond, queue_id, digest, tx_hash, tx_nonce, outcome, created_at FROM safety_relayer_send
        WHERE chain_id = ? AND ${LIABLE_SQL} ORDER BY id`,
    )
    .bind(chain.chainId)
    .all<{ diamond: string; queue_id: number; digest: string; tx_hash: string | null; tx_nonce: number | null; outcome: string; created_at: number }>();
  let finalized: number | null | undefined;
  for (const send of results ?? []) {
    const current = send.diamond === diamond;
    const conclude = async () => {
      if (current) await concludeUnsent(deps, chain, send.queue_id, send.digest, now);
      else deps.log(`[safety-relayer] network ${chain.chainId}: released a send of the retired Diamond ${send.diamond} (queue row ${send.queue_id})`);
    };
    if (send.outcome === 'sent') {
      if (send.tx_hash === null || send.tx_nonce === null) {
        deps.log(`[safety-relayer] network ${chain.chainId}: a sent row (queue row ${send.queue_id}) has no hash or nonce; its fee stays reserved`);
        continue;
      }
      if (finalized === undefined) {
        try {
          finalized = await chain.finalizedNonce();
        } catch (err) {
          finalized = null;
          deps.log(`[safety-relayer] network ${chain.chainId}: the finalized nonce could not be read (${redactedError(err, { stack: false })}); unanswered sends stay reserved`);
        }
      }
      let r: Awaited<ReturnType<RelayerChain['receipt']>>;
      try {
        r = await chain.receipt(send.tx_hash as Hex);
      } catch (err) {
        deps.log(`[safety-relayer] network ${chain.chainId}: the receipt of ${send.tx_hash} could not be read (${redactedError(err, { stack: false })}); its fee stays reserved`);
        continue;
      }
      if (r !== 'pending') {
        if (!(await moveLedger(deps.keeperDb, chain.chainId, send.diamond, send.digest, 'sent', r.status === 'success' ? 'landed' : 'reverted', r.feeWei, now))) continue;
        if (!current) {
          deps.log(`[safety-relayer] network ${chain.chainId}: settled a send of the retired Diamond ${send.diamond} from its receipt (${r.status})`);
        } else if (r.status === 'success') {
          await markRow(deps.db, chain.chainId, send.queue_id, 'sending', 'landed', null, now);
        } else {
          await markRow(deps.db, chain.chainId, send.queue_id, 'sending', 'failed', 'the transaction was sent and reverted; the step did not run', now);
        }
        continue;
      }
      if (finalized === null || finalized <= Number(send.tx_nonce)) continue;
      if (!(await moveLedger(deps.keeperDb, chain.chainId, send.diamond, send.digest, 'sent', 'dropped', 0n, now))) continue;
      await conclude();
      continue;
    }
    if (now - send.created_at < STALE_SENDING_SEC) continue;
    if (!(await moveLedger(deps.keeperDb, chain.chainId, send.diamond, send.digest, 'reserved', 'not-sent', 0n, now))) continue;
    await conclude();
  }
}

/** The queue row of a send the ledger released (`not-sent` or `dropped`):
 *  the relayer's transaction did not run. What the step itself did is read
 *  from its own nonce and deadline. The digest stays reserved in the ledger,
 *  so the relayer does not take the message again; the holder can send it. */
async function concludeUnsent(deps: SafetyRelayerDeps, chain: RelayerChain, queueId: number, digest: string, now: number): Promise<void> {
  const step = await ledgeredStep(deps.db, chain, queueId, digest);
  let used: boolean | null = null;
  if (step !== null) {
    try {
      used = await chain.reader.nonceUsed(step.message.signer, step.message.nonce);
    } catch {
      used = null;
    }
  }
  const [status, reason] =
    used === true
      ? ['unknown', "the relayer's transaction did not run, but the step's nonce is spent, so it ran or was cancelled by another transaction"]
      : used === null
        ? ['refused', "the relayer's transaction did not run, and whether the step ran by another transaction could not be read; check the loan before sending it again"]
        : step !== null && step.message.deadline < BigInt(now)
        ? ['expired', "the relayer's transaction did not run before the deadline passed; the step did not run"]
        : ['refused', "the relayer's transaction did not run; the step did not run and can be sent directly"];
  if (!(await markRow(deps.db, chain.chainId, queueId, 'sending', status, reason, now))) {
    await markRow(deps.db, chain.chainId, queueId, 'queued', status, reason, now);
  }
}
