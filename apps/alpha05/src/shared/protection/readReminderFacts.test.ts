import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicClient } from 'viem';
import type { HoldingRow } from '../vault/holdings';

const valued: bigint[] = [];
vi.mock('../reads/numeraireValue', () => ({
  // Values one token unit as one numeraire unit, recording what was asked.
  readNumeraireEquivalent: async (_c: unknown, _d: unknown, _a: unknown, amount: bigint) => {
    valued.push(amount);
    return { kind: 'value', value: amount };
  },
}));
vi.mock('./payout', () => ({ readProtection: async () => ({ enabled: false }) }));

const { readReminderFacts } = await import('./protectPrompt');

const E18 = 10n ** 18n;
const row = (r: Partial<HoldingRow>): HoldingRow =>
  ({ standard: 'erc20', asset: '0x00000000000000000000000000000000000000aa', tokenId: null, inVault: 0n, listed: 0n, tracked: 0n, withdrawable: 0n, untracked: 0n, ...r }) as HoldingRow;
const c = {} as PublicClient;
const D = '0x00000000000000000000000000000000000000dd';
const A = '0x00000000000000000000000000000000000000ee';

describe('readReminderFacts', () => {
  beforeEach(() => {
    valued.length = 0;
  });
  it('values the counted holding, never more than the vault holds', async () => {
    const f = await readReminderFacts(c, D, A, [row({ inVault: 400n * E18, tracked: 2_000n * E18 })], true);
    expect(valued).toEqual([400n * E18]);
    expect(f.value).toBe(400n * E18);
  });
  it('counts a holding whose balance is unread as unknown', async () => {
    const f = await readReminderFacts(c, D, A, [row({ inVault: null, tracked: 2_000n * E18 })], true);
    expect(valued).toEqual([]);
    expect(f.value).toBeNull();
  });
  it('still proves the floor from the rows it could read', async () => {
    const f = await readReminderFacts(c, D, A, [row({ inVault: null, tracked: 5n }), row({ inVault: 1_500n * E18, tracked: 1_500n * E18 })], true);
    expect(f.value).toBe(1_500n * E18);
    expect(f.protectionOn).toBe(false);
  });
});
