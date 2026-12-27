/**
 * The events a protected account's own vault emits (VLT-600, VLT-602,
 * VLT-641, VLT-420; keeper #3797 / #4028 root fix).
 *
 * Every `VaultProtection` / `VaultRecovery` event — a signer or allowlist
 * change requested, a setting requested, a recovery claim, a lock, a
 * replacement proposed, a manager or recovery change (#3719) — is emitted by
 * the account's VAULT, not by the Diamond, so the chain scan, which reads
 * only the platform's own contracts, never saw them. This module reads them:
 *
 *  - one `eth_getLogs` per range, by the events' TOPICS, with no address
 *    filter (a vault is created per account, so there is no address list to
 *    give the node);
 *  - each log decoded against the vault protection ABI, with its EMITTER and
 *    its ACCOUNT (every one of these events names the account as its first
 *    indexed topic).
 *
 * Nothing here decides whether a log is kept. Anyone can emit the same topics
 * from a contract of their own, so the scan checks each block's logs against
 * the vault the Diamond's factory recorded for the account
 * (`userVaults.checkVaultEmitters`), with no chain read and no cap, and only a
 * kept log is written (to `activity_events`, marked with its emitter) or
 * reaches the inbox.
 *
 * A node that refuses the address-less read is recorded where
 * `/health/ingest` reads it. The scan still advances on such a node: holding
 * the cursor would stop the chain's whole ledger for the sake of these
 * events. The refused range is written down with the cursor that passes it
 * and read again later (`vaultEventGaps.ts`).
 */
import { decodeEventLog, type Abi, type AbiEvent, type PublicClient } from 'viem';
import { VaultProtectionABI } from '@vaipakam/contracts/abis';
import { redactedError } from '@vaipakam/lib/errorDescription';
import type { DecodedLog } from './chainIndexer';
import type { VaultEmittedLog } from './userVaults';

/** `indexer_cursor.kind` recording the last range a node refused to read by
 *  topic alone (`last_block` = the range's last block, `updated_at` = when). */
export const VAULT_EVENT_REFUSED_KIND = 'vault-event-refused';
/** `indexer_cursor.kind` recording the last block holding a vault-event log
 *  that was rejected: its emitter is not the account's recorded vault. */
export const VAULT_EVENT_REJECTED_KIND = 'vault-event-rejected';

/** Every event of the vault protection ABI (the recovery ABI carries the same set). */
export const VAULT_EVENTS: readonly AbiEvent[] = (VaultProtectionABI as Abi).filter(
  (i): i is AbiEvent => i.type === 'event',
);
const VAULT_EVENT_ABI = VAULT_EVENTS as unknown as Abi;

/** The kinds this scan can write, by event name. */
export const VAULT_EVENT_NAMES: ReadonlySet<string> = new Set(VAULT_EVENTS.map((e) => e.name));

/** One decoded vault-emitted log: a scan log plus what the emitter check reads. */
export type VaultEventLog = DecodedLog & VaultEmittedLog;

export interface VaultScanResult {
  logs: VaultEventLog[];
  /** The node refused the address-less read. */
  refused: boolean;
}

interface RawLog {
  address: string;
  topics: readonly `0x${string}`[];
  data: `0x${string}`;
  blockNumber: bigint | null;
  blockHash?: string | null;
  transactionHash: string | null;
  transactionIndex?: number | null;
  logIndex: number | null;
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** Decode one raw log; null when it is not a well-formed instance of a vault event. */
export function decodeVaultEventLog(raw: RawLog): VaultEventLog | null {
  if (raw.blockNumber === null || raw.transactionHash === null || raw.logIndex === null) return null;
  let d: { eventName: string; args: Record<string, unknown> };
  try {
    d = decodeEventLog({
      abi: VAULT_EVENT_ABI,
      topics: raw.topics as [`0x${string}`, ...`0x${string}`[]],
      data: raw.data,
    }) as unknown as { eventName: string; args: Record<string, unknown> };
  } catch {
    return null;
  }
  const account = d.args.account;
  if (typeof account !== 'string' || !ADDRESS.test(account)) return null;
  return {
    eventName: d.eventName,
    args: d.args,
    blockNumber: raw.blockNumber,
    blockHash: raw.blockHash ?? null,
    transactionHash: raw.transactionHash,
    transactionIndex: raw.transactionIndex ?? null,
    logIndex: raw.logIndex,
    account: account.toLowerCase(),
    emitter: raw.address.toLowerCase(),
  };
}

/**
 * Read the range's vault-event logs by topic alone and decode them, unchecked.
 * Never throws: a refused read comes back as `refused`, with no logs.
 */
export async function scanVaultEventLogs(
  client: PublicClient,
  chainId: number,
  fromBlock: bigint,
  toBlock: bigint,
): Promise<VaultScanResult> {
  let raws: RawLog[];
  try {
    raws = (await client.getLogs({ events: VAULT_EVENTS as never, fromBlock, toBlock })) as unknown as RawLog[];
  } catch (err) {
    console.warn(`[vaultEventScan] chain ${chainId}: address-less read ${fromBlock}-${toBlock} refused`, redactedError(err));
    return { logs: [], refused: true };
  }
  const logs: VaultEventLog[] = [];
  for (const raw of raws) {
    const log = decodeVaultEventLog(raw);
    if (log) logs.push(log);
  }
  return { logs, refused: false };
}

/** Record a refusal or the last rejected block where the health route reads
 *  it. Never throws. */
export async function recordVaultScanState(
  db: D1Database,
  chainId: number,
  state: { refusedThrough: bigint | null; lastRejectedBlock: bigint | null },
  nowSec: number,
): Promise<void> {
  const writes: [string, bigint][] = [];
  if (state.refusedThrough !== null) writes.push([VAULT_EVENT_REFUSED_KIND, state.refusedThrough]);
  if (state.lastRejectedBlock !== null) writes.push([VAULT_EVENT_REJECTED_KIND, state.lastRejectedBlock]);
  for (const [kind, block] of writes) {
    try {
      await db
        .prepare(
          `INSERT INTO indexer_cursor (chain_id, kind, last_block, updated_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (chain_id, kind) DO UPDATE SET last_block = excluded.last_block, updated_at = excluded.updated_at`,
        )
        .bind(chainId, kind, Number(block), nowSec)
        .run();
    } catch (err) {
      console.warn(`[vaultEventScan] chain ${chainId}: ${kind} not recorded`, redactedError(err));
    }
  }
}
