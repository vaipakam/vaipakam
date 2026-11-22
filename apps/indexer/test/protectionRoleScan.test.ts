/**
 * #3719 — the vault's `ProtectionRoleChanged`, read by topic with no address
 * filter and kept only when the account's own vault emitted it (design
 * ruling 2026-11-22).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, getAbiItem, type Abi } from 'viem';
import { VaultProtectionABI } from '@vaipakam/contracts/abis';
import {
  PROTECTION_SCAN_CUT_KIND,
  PROTECTION_SCAN_REFUSED_KIND,
  PROTECTION_VERIFY_READ_CAP,
  _resetProtectionVaultCache,
  recordProtectionScanState,
  scanProtectionRoleLogs,
  withProtectionBlockTimes,
} from '../src/protectionRoleScan';
import { readProtectionScanHealth } from '../src/healthRoutes';
import { readFileSync, readdirSync } from 'node:fs';
import { createSqliteD1 } from './helpers/sqliteD1';

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);
const ALL_MIGRATIONS = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(new URL(f, MIGRATIONS_DIR), 'utf8'));

const EVENT = getAbiItem({ abi: VaultProtectionABI as Abi, name: 'ProtectionRoleChanged' })!;
const DIAMOND = '0x00000000000000000000000000000000000d1a30' as const;
const ALICE = '0x00000000000000000000000000000000000a11ce';
const BOB = '0x0000000000000000000000000000000000000b0b';
const ALICE_VAULT = '0x00000000000000000000000000000000000aa001';
const FAKE = '0x00000000000000000000000000000000000fa4e0';
const NEW = '0x0000000000000000000000000000000000000ee1';
const ZERO = '0x0000000000000000000000000000000000000000';

function rawLog(emitter: string, account: string, role: number, oldAddr: string, newAddr: string, logIndex: number, blockNumber = 10n) {
  const topics = encodeEventTopics({ abi: [EVENT] as Abi, eventName: 'ProtectionRoleChanged', args: { account, role } } as never);
  const data = encodeAbiParameters([{ type: 'address' }, { type: 'address' }], [oldAddr as `0x${string}`, newAddr as `0x${string}`]);
  return { address: emitter, topics, data, blockNumber, transactionHash: `0x${'ab'.repeat(32)}`, logIndex };
}

function client(logs: unknown[] | Error, vaults: Record<string, string>) {
  return {
    getLogs: vi.fn(async (q: Record<string, unknown>) => {
      if (logs instanceof Error) throw logs;
      expect(q.address).toBeUndefined();
      return logs;
    }),
    readContract: vi.fn(async (q: { functionName: string; args: [string] }) => {
      expect(q.functionName).toBe('getUserVaultAddress');
      return vaults[q.args[0].toLowerCase()] ?? ZERO;
    }),
    getBlock: vi.fn(async ({ blockNumber }: { blockNumber: bigint }) => {
      if (blockNumber === 99n) throw new Error('no block');
      return { timestamp: 1_000n + blockNumber };
    }),
  };
}

beforeEach(() => _resetProtectionVaultCache());

describe('scanProtectionRoleLogs', () => {
  it("keeps a log only when the account's own vault emitted it, and reads each vault once", async () => {
    const c = client(
      [
        rawLog(ALICE_VAULT, ALICE, 1, ZERO, NEW, 0),
        rawLog(FAKE, ALICE, 3, ZERO, NEW, 1), // same topic from a contract of someone's own
        rawLog(FAKE, BOB, 3, ZERO, NEW, 2), // an account with no vault
        rawLog(ALICE_VAULT, ALICE, 2, NEW, ZERO, 3),
        rawLog(FAKE, BOB, 1, ZERO, NEW, 4),
      ],
      { [ALICE]: ALICE_VAULT },
    );
    const out = await scanProtectionRoleLogs(c as never, 84532, DIAMOND, 1n, 20n);
    expect(out.refused).toBe(false);
    expect(out.rejected).toBe(3);
    expect(out.unverified).toBe(0);
    expect(out.logs.map((l) => [l.logIndex, l.args.role, l.args.oldAddr, l.args.newAddr])).toEqual([
      [0, 1, ZERO, NEW],
      [3, 2, NEW, ZERO],
    ]);
    expect(out.logs[0].args.account).toBe(ALICE);
    // Alice's vault once, Bob's (none) once in the range.
    expect(c.readContract).toHaveBeenCalledTimes(2);
    // Alice's vault is kept across ranges; "no vault" is not (Bob may create
    // one later), so a second range reads only Bob's again.
    await scanProtectionRoleLogs(c as never, 84532, DIAMOND, 21n, 30n);
    expect(c.readContract).toHaveBeenCalledTimes(3);
  });

  it('stops reading vaults at the cap and counts what it could not check, never keeping it', async () => {
    const logs = Array.from({ length: PROTECTION_VERIFY_READ_CAP + 3 }, (_, i) =>
      rawLog(FAKE, `0x${(i + 1).toString(16).padStart(40, '0')}`, 1, ZERO, NEW, i),
    );
    const c = client(logs, {});
    const out = await scanProtectionRoleLogs(c as never, 84532, DIAMOND, 1n, 20n);
    expect(c.readContract).toHaveBeenCalledTimes(PROTECTION_VERIFY_READ_CAP);
    expect(out.unverified).toBe(3);
    expect(out.logs).toHaveLength(0);
  });

  it('a node that refuses the address-less read is reported, and nothing is kept', async () => {
    const out = await scanProtectionRoleLogs(client(new Error('address required'), {}) as never, 84532, DIAMOND, 1n, 20n);
    expect(out).toEqual({ logs: [], unverified: 0, rejected: 0, refused: true });
  });

  it("dates each kept log by its block's time, and drops (and counts) one whose time cannot be read", async () => {
    const c = client([rawLog(ALICE_VAULT, ALICE, 1, ZERO, NEW, 0, 10n), rawLog(ALICE_VAULT, ALICE, 1, NEW, ZERO, 0, 99n)], {
      [ALICE]: ALICE_VAULT,
    });
    const scanned = await scanProtectionRoleLogs(c as never, 84532, DIAMOND, 1n, 100n);
    const times = new Map<bigint, number>();
    const out = await withProtectionBlockTimes(c as never, scanned.logs, times);
    expect(out.logs.map((l) => l.blockNumber)).toEqual([10n]);
    expect(out.untimed).toBe(1);
    expect(times.get(10n)).toBe(1_010);
  });
});

describe('the cut and the refusal on /health/ingest', () => {
  it('records the last cut and refusal per chain, and the health read states them', async () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    expect((await readProtectionScanHealth(h.d1 as never))?.chains).toEqual([]);
    await recordProtectionScanState(h.d1 as never, 84532, 500n, { unverified: 2, refused: false }, 1_000);
    await recordProtectionScanState(h.d1 as never, 84532, 600n, { unverified: 1, refused: true }, 1_100);
    await recordProtectionScanState(h.d1 as never, 97, 70n, { unverified: 0, refused: false }, 1_100);
    const out = await readProtectionScanHealth(h.d1 as never);
    expect(out?.verifyReadCap).toBe(PROTECTION_VERIFY_READ_CAP);
    expect(out?.chains).toEqual([
      { chainId: 84532, lastCut: { block: 600, at: 1_100 }, lastRefused: { block: 600, at: 1_100 } },
    ]);
    expect([PROTECTION_SCAN_CUT_KIND, PROTECTION_SCAN_REFUSED_KIND]).toEqual(['protection-role-cut', 'protection-role-refused']);
  });
});
