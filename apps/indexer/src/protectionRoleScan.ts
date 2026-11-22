/**
 * #3719 — a protected account's manager or recovery change, for the inbox.
 *
 * `ProtectionRoleChanged(account, role, oldAddr, newAddr)` is emitted by the
 * account's own VAULT (`VaultProtectionBase`), not by the Diamond, so the
 * chain scan, which reads only the Diamond's and the position token's logs,
 * never sees it. This module reads it on its own (design ruling 2026-11-22,
 * `alert-inbox-3719-three-points-ruling-2026-11-22.md`):
 *
 *  - one `eth_getLogs` per range by the event's TOPIC, with no address
 *    filter;
 *  - a log is kept only when its emitter is the vault the factory records for
 *    the log's account (`getUserVaultAddress`). Anyone can emit the same topic
 *    from a contract of their own, so the emitter check IS the rule, not a
 *    courtesy;
 *  - each account's vault is read once and kept (a vault address never
 *    changes once created; "no vault yet" is not kept, so a vault created
 *    later is found);
 *  - at most {@link PROTECTION_VERIFY_READ_CAP} vault reads per range. Logs
 *    from accounts past the cap are not kept, and the cut is recorded where
 *    `/health/ingest` reads it, never silently.
 *
 * A node that refuses the address-less read is recorded the same way. The
 * fallback the ruling names for such a network (a periodic read of the roles,
 * with the row saying its block is unknown) is not built; the refusal on the
 * health route is what says the network has no manager or recovery rows.
 *
 * The kept logs go to the inbox planner only. They are not written to
 * `activity_events` (the vault's events are not in the Diamond ABI that
 * ledger decodes against), so the archive replay that re-mints inbox rows
 * after a failed insert does not cover them: a failed insert loses that
 * range's manager or recovery rows. The scan's own failure never fails the
 * chain pass.
 */
import { decodeEventLog, getAbiItem, type Abi, type PublicClient } from 'viem';
import { VaultProtectionABI, DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { redactedError } from '@vaipakam/lib/errorDescription';

/** The most vault reads one range may make to check emitters. */
export const PROTECTION_VERIFY_READ_CAP = 25;

/** `indexer_cursor.kind` recording the last range whose protection rows
 *  were cut (`last_block` = the range's last block, `updated_at` = when). */
export const PROTECTION_SCAN_CUT_KIND = 'protection-role-cut';
/** `indexer_cursor.kind` recording the last range a node refused to read by
 *  topic alone. */
export const PROTECTION_SCAN_REFUSED_KIND = 'protection-role-refused';

const EVENT = getAbiItem({ abi: VaultProtectionABI as Abi, name: 'ProtectionRoleChanged' });
if (!EVENT || EVENT.type !== 'event') throw new Error('ProtectionRoleChanged is not in the vault protection ABI');
const EVENT_ABI = [EVENT] as Abi;

const ZERO = '0x0000000000000000000000000000000000000000';

/** One verified log, in the shape the inbox planner reads. */
export interface ProtectionRoleLog {
  eventName: 'ProtectionRoleChanged';
  args: { account: string; role: number; oldAddr: string; newAddr: string };
  blockNumber: bigint;
  transactionHash: string;
  logIndex: number;
  /** The vault that emitted it (checked against the factory's record). */
  emitter: string;
}

export interface ProtectionScanResult {
  logs: ProtectionRoleLog[];
  /** Logs not kept because their account's vault could not be read within
   *  the cap (or the read failed). */
  unverified: number;
  /** Logs whose emitter is not the account's vault (or the account has none). */
  rejected: number;
  /** The node refused the address-less read. */
  refused: boolean;
}

/** Vault per `chainId:account`, kept for the isolate's life. */
const vaultCache = new Map<string, string>();

/** For tests. */
export function _resetProtectionVaultCache(): void {
  vaultCache.clear();
}

interface RawLog {
  address: string;
  topics: readonly `0x${string}`[];
  data: `0x${string}`;
  blockNumber: bigint | null;
  transactionHash: string | null;
  logIndex: number | null;
}

/** Decode one raw log; null when it is not a well-formed instance of the event. */
export function decodeProtectionRoleLog(raw: RawLog): Omit<ProtectionRoleLog, 'emitter'> | null {
  if (raw.blockNumber === null || raw.transactionHash === null || raw.logIndex === null) return null;
  try {
    const d = decodeEventLog({ abi: EVENT_ABI, topics: raw.topics as [`0x${string}`, ...`0x${string}`[]], data: raw.data });
    const a = d.args as unknown as { account: string; role: number | bigint; oldAddr: string; newAddr: string };
    return {
      eventName: 'ProtectionRoleChanged',
      args: {
        account: a.account.toLowerCase(),
        role: Number(a.role),
        oldAddr: a.oldAddr.toLowerCase(),
        newAddr: a.newAddr.toLowerCase(),
      },
      blockNumber: raw.blockNumber,
      transactionHash: raw.transactionHash.toLowerCase(),
      logIndex: raw.logIndex,
    };
  } catch {
    return null;
  }
}

/**
 * Read the range's `ProtectionRoleChanged` logs and keep those a vault the
 * factory records emitted for its own account. Never throws.
 */
export async function scanProtectionRoleLogs(
  client: PublicClient,
  chainId: number,
  diamond: `0x${string}`,
  fromBlock: bigint,
  toBlock: bigint,
): Promise<ProtectionScanResult> {
  const out: ProtectionScanResult = { logs: [], unverified: 0, rejected: 0, refused: false };
  let raws: RawLog[];
  try {
    raws = (await client.getLogs({ event: EVENT as never, fromBlock, toBlock })) as unknown as RawLog[];
  } catch (err) {
    console.warn(`[protectionRoleScan] chain ${chainId}: address-less read ${fromBlock}-${toBlock} refused`, redactedError(err));
    out.refused = true;
    return out;
  }
  const decoded = raws
    .map((r) => ({ raw: r, log: decodeProtectionRoleLog(r) }))
    .filter((x): x is { raw: RawLog; log: Omit<ProtectionRoleLog, 'emitter'> } => x.log !== null);
  let reads = 0;
  const unreadable = new Set<string>();
  /** This range's reads, "no vault" included (not kept past the range). */
  const readHere = new Map<string, string>();
  for (const { raw, log } of decoded) {
    const key = `${chainId}:${log.args.account}`;
    let vault = vaultCache.get(key) ?? readHere.get(key);
    if (vault === undefined && !unreadable.has(key)) {
      if (reads >= PROTECTION_VERIFY_READ_CAP) {
        out.unverified++;
        continue;
      }
      reads++;
      try {
        const v = (await client.readContract({
          address: diamond,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'getUserVaultAddress',
          args: [log.args.account as `0x${string}`],
        })) as string;
        vault = v.toLowerCase();
        readHere.set(key, vault);
        if (vault !== ZERO) vaultCache.set(key, vault);
      } catch (err) {
        console.warn(`[protectionRoleScan] chain ${chainId}: vault read failed`, redactedError(err));
        unreadable.add(key);
      }
    }
    if (vault === undefined) {
      out.unverified++;
      continue;
    }
    if (vault === ZERO || vault !== raw.address.toLowerCase()) {
      out.rejected++;
      continue;
    }
    out.logs.push({ ...log, emitter: vault });
  }
  return out;
}

/**
 * Give each kept log its block's time, read once per block not already
 * known, into `blockTimestamps` (the planner dates a row by it). A log whose
 * block time cannot be read is not kept and is counted with the cut, never
 * dated by the clock.
 */
export async function withProtectionBlockTimes(
  client: PublicClient,
  logs: readonly ProtectionRoleLog[],
  blockTimestamps: Map<bigint, number>,
): Promise<{ logs: ProtectionRoleLog[]; untimed: number }> {
  const kept: ProtectionRoleLog[] = [];
  let untimed = 0;
  const failed = new Set<bigint>();
  for (const log of logs) {
    if (!blockTimestamps.has(log.blockNumber) && !failed.has(log.blockNumber)) {
      try {
        const block = await client.getBlock({ blockNumber: log.blockNumber });
        blockTimestamps.set(log.blockNumber, Number(block.timestamp));
      } catch (err) {
        console.warn(`[protectionRoleScan] block ${log.blockNumber} time not read`, redactedError(err));
        failed.add(log.blockNumber);
      }
    }
    if (blockTimestamps.has(log.blockNumber)) kept.push(log);
    else untimed++;
  }
  return { logs: kept, untimed };
}

/** Record a cut or a refusal where the health route reads it. Never throws. */
export async function recordProtectionScanState(
  db: D1Database,
  chainId: number,
  through: bigint,
  result: Pick<ProtectionScanResult, 'unverified' | 'refused'>,
  nowSec: number,
): Promise<void> {
  const kinds: string[] = [];
  if (result.unverified > 0) kinds.push(PROTECTION_SCAN_CUT_KIND);
  if (result.refused) kinds.push(PROTECTION_SCAN_REFUSED_KIND);
  for (const kind of kinds) {
    try {
      await db
        .prepare(
          `INSERT INTO indexer_cursor (chain_id, kind, last_block, updated_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (chain_id, kind) DO UPDATE SET last_block = excluded.last_block, updated_at = excluded.updated_at`,
        )
        .bind(chainId, kind, Number(through), nowSec)
        .run();
    } catch (err) {
      console.warn(`[protectionRoleScan] chain ${chainId}: ${kind} not recorded`, redactedError(err));
    }
  }
}
