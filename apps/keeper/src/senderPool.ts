// apps/keeper/src/senderPool.ts
//
// #4783 — the keeper's sender pool: one keeper decides, several
// wallets send.
//
// The keeper signs everything with one key (`KEEPER_PRIVATE_KEY`). Its sends
// on a chain go out one nonce after another (`submissionQueue.ts`), so a
// single transaction stuck at a low fee holds every later keeper transaction
// on that chain behind it. On a falling market that is the liquidations. The
// pool spreads the liquidation sends over extra wallets, each with its own
// nonce sequence, so one stuck send holds up only its own wallet's share.
//
// What does NOT change (owner decision 2026-12-20): ONE keeper decides, under
// the one-runner lease. The pool adds senders, never deciders, so nothing
// races: each loan always goes to the same sender, chosen from its loan id,
// and two senders never act on one loan. Every pass other than the HF
// liquidation keeps the primary key.
//
// Armed only when BOTH are set:
//   - `SENDER_POOL_ENABLED` = `true` (a plain flag, ships unset), and
//   - `KEEPER_SENDER_KEYS`, a secret: comma-separated signing keys.
// Anything else is today's single key. A pool that is armed but unusable (a
// malformed key, a repeat, the primary key listed, too many keys) also falls
// back to the primary key and says why, by position, never by value: the
// keeper is then exactly as it was before the pool, never worse.
//
// The pool's wallets are funded with gas only. Funds do reach them: the
// contract pays the liquidation incentive to whoever sends the liquidation
// (the `liquidator` named in the liquidation event), so a pool wallet
// receives, in the loan's lending asset, the incentive the primary key would
// have received for that loan. Nothing here moves it on; each wallet's
// incoming incentives are on chain, named by its address in the events.

import type { PrivateKeyAccount } from 'viem';
import type { Env } from './env';
import { describeFlagValue, resolveKeeperAccount } from './keeper';

/** The flag that arms the pool. */
export const SENDER_POOL_FLAG = 'SENDER_POOL_ENABLED';
/** The secret holding the pool's keys. */
export const SENDER_KEYS_SECRET = 'KEEPER_SENDER_KEYS';
/** The most senders a pool may have. Each one is reconciled on every lease
 *  takeover and checked for gas every tick, so the bound keeps that work
 *  bounded too. */
export const MAX_SENDERS = 8;

export type SenderPool =
  /** Not armed: every send uses the primary key. */
  | { kind: 'off'; reason: string }
  /** Armed but unusable: every send uses the primary key, and this is said. */
  | { kind: 'problem'; problem: string }
  /** Armed: liquidation sends go to `senders`, one per loan. */
  | { kind: 'on'; senders: readonly PrivateKeyAccount[] };

type PoolEnv = Pick<Env, 'SENDER_POOL_ENABLED' | 'KEEPER_SENDER_KEYS' | 'KEEPER_PRIVATE_KEY'>;

/** Read the pool. Never throws and never names a key's value. */
export function resolveSenderPool(env: PoolEnv): SenderPool {
  const flag = env.SENDER_POOL_ENABLED;
  if (flag !== 'true' && flag !== '1') {
    return { kind: 'off', reason: `${SENDER_POOL_FLAG} ${describeFlagValue(flag, false)}` };
  }
  const body = (env.KEEPER_SENDER_KEYS ?? '').trim();
  if (body === '') return { kind: 'problem', problem: `${SENDER_KEYS_SECRET} is unset` };
  const parts = body.split(',');
  if (parts.length > MAX_SENDERS) {
    return { kind: 'problem', problem: `${SENDER_KEYS_SECRET} lists ${parts.length} keys, more than ${MAX_SENDERS}` };
  }
  const primary = resolveKeeperAccount(env.KEEPER_PRIVATE_KEY ?? '');
  const primaryAddress = 'account' in primary ? primary.account.address.toLowerCase() : null;
  const senders: PrivateKeyAccount[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < parts.length; i += 1) {
    const where = `${SENDER_KEYS_SECRET} entry ${i + 1} of ${parts.length}`;
    if (parts[i].trim() === '') return { kind: 'problem', problem: `${where} is empty` };
    const resolved = resolveKeeperAccount(parts[i]);
    if ('problem' in resolved) return { kind: 'problem', problem: `${where} is ${resolved.problem}` };
    const address = resolved.account.address.toLowerCase();
    if (address === primaryAddress) {
      return { kind: 'problem', problem: `${where} is the primary keeper key; the pool holds extra wallets only` };
    }
    if (seen.has(address)) return { kind: 'problem', problem: `${where} repeats an earlier entry` };
    seen.add(address);
    senders.push(resolved.account);
  }
  return { kind: 'on', senders };
}

/** The sender for a loan: always the same one for the same loan, so two
 *  senders never act on one loan. Null when the pool is not on, meaning the
 *  primary key sends. */
export function senderForLoan(pool: SenderPool, loanId: bigint | number): PrivateKeyAccount | null {
  if (pool.kind !== 'on' || pool.senders.length === 0) return null;
  const id = typeof loanId === 'bigint' ? loanId : BigInt(loanId);
  const n = BigInt(pool.senders.length);
  // A loan id is never negative; the guard keeps the index in range anyway.
  const index = Number(((id % n) + n) % n);
  return pool.senders[index];
}

/** One line for the tick log. Names addresses (public), never keys. */
export function describeSenderPool(pool: SenderPool): string {
  switch (pool.kind) {
    case 'off':
      return `sender pool off (${pool.reason}); every send uses the primary key`;
    case 'problem':
      return `sender pool NOT used: ${pool.problem}; every send uses the primary key`;
    case 'on':
      return `sender pool on: ${pool.senders.length} sender(s) ${pool.senders.map((s) => s.address).join(', ')}; liquidations go to the sender chosen by loan id`;
  }
}

/** Every account the keeper may sign with this tick: the primary key's, then
 *  the pool's when it is on. The lease takeover reconciles each, and the fee
 *  balance alert checks each. */
export function signingAccounts(primary: PrivateKeyAccount, pool: SenderPool): PrivateKeyAccount[] {
  return pool.kind === 'on' ? [primary, ...pool.senders] : [primary];
}
