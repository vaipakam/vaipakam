import { describe, expect, it, vi } from 'vitest';
import type { PublicClient } from 'viem';
import {
  markReminderShown,
  PROTECTION_REMINDER_THRESHOLD_NUMERAIRE as T,
  readRowValue,
  reminderKey,
  reminderShown,
  vaultValueForReminder,
} from './protectionPrompt';

const A = '0x00000000000000000000000000000000000000aA' as const;
const TOKEN = '0x00000000000000000000000000000000000000bB' as const;

describe('vaultValueForReminder (#4064)', () => {
  it('sums a complete list', () => {
    expect(vaultValueForReminder([1n, 2n], true)).toBe(3n);
  });
  it('is unknown when a part is unread and the floor is below the threshold', () => {
    expect(vaultValueForReminder([1n, null], true)).toBeNull();
    expect(vaultValueForReminder([1n], false)).toBeNull();
  });
  it('keeps a proven floor at or above the threshold', () => {
    expect(vaultValueForReminder([T, null], false)).toBe(T);
  });
});

describe('reminder storage', () => {
  it('keys per network and wallet under the vaipakam prefix', () => {
    expect(reminderKey(84532, A)).toBe(`vaipakam.protectionReminderShown:84532:${A.toLowerCase()}`);
  });
  it('counts an unreadable storage as shown', () => {
    expect(reminderShown(null, 1, A)).toBe(true);
    expect(reminderShown({ getItem: () => { throw new Error('blocked'); } }, 1, A)).toBe(true);
  });
  it('records and reads back', () => {
    const m = new Map<string, string>();
    const s = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
    expect(reminderShown(s, 1, A)).toBe(false);
    markReminderShown(s, 1, A, 5);
    expect(reminderShown(s, 1, A)).toBe(true);
    expect(reminderShown(s, 2, A)).toBe(false);
  });
});

function client(answers: Record<string, unknown>): PublicClient {
  return {
    readContract: vi.fn(async ({ functionName }: { functionName: string }) => {
      const a = answers[functionName];
      if (a instanceof Error) throw a;
      return a;
    }),
  } as unknown as PublicClient;
}

describe('readRowValue', () => {
  it('values a liquid token by the collateral leg', async () => {
    const c = client({ getAssetPriceStatus: [0, 1n, 8], liquidityAnswer: [0, '0x0000000000000000000000000000000000000000'], getNumeraireValue: 7n });
    expect(await readRowValue(c, A, TOKEN, 10n)).toBe(7n);
    expect((c.readContract as ReturnType<typeof vi.fn>).mock.calls[2][0].args).toEqual([TOKEN, 10n, false]);
  });
  it('counts an illiquid token as nothing', async () => {
    expect(await readRowValue(client({ getAssetPriceStatus: [1, 0n, 0], liquidityAnswer: [1, '0x0000000000000000000000000000000000000000'] }), A, TOKEN, 10n)).toBe(0n);
  });
  it('is unknown while a price it needs cannot be used', async () => {
    expect(await readRowValue(client({ getAssetPriceStatus: [0, 1n, 8], liquidityAnswer: [1, TOKEN] }), A, TOKEN, 10n)).toBeNull();
  });
  it('is unknown for a distrusted price or a failed read', async () => {
    expect(await readRowValue(client({ getAssetPriceStatus: [2, 0n, 0] }), A, TOKEN, 10n)).toBeNull();
    expect(
      await readRowValue(client({ getAssetPriceStatus: [0, 1n, 8], liquidityAnswer: new Error('x') }), A, TOKEN, 10n),
    ).toBeNull();
  });
});

describe('the copy states the shared threshold', () => {
  it('names 1,000 whole numeraire units', async () => {
    const { copy } = await import('../content/copy');
    expect(T).toBe(1_000n * 10n ** 18n);
    expect(copy.protectOffer.reminder('USD')).toContain('1,000 USD');
    expect(copy.protectOffer.laterNote('USD')).toContain('1,000 USD');
  });
});
