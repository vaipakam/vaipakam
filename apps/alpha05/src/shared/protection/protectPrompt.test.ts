import { describe, expect, it } from 'vitest';
import { markReminderShown, PROTECTION_REMINDER_THRESHOLD_NUMERAIRE as T, reminderKey, reminderShown, vaultValueForReminder } from './protectPrompt';

const A = '0x00000000000000000000000000000000000000aa' as const;
const v = (value: bigint) => ({ kind: 'value' as const, value });

describe('vaultValueForReminder', () => {
  it('sums every known value when the list is complete; an unpriced token counts as nothing', () => {
    expect(vaultValueForReminder([v(T / 2n), v(T / 4n), { kind: 'unpriced' }], true)).toBe((T * 3n) / 4n);
  });
  it('is unknown below the threshold when a part is unread, distrusted or the list is partial', () => {
    expect(vaultValueForReminder([v(T / 2n), null], true)).toBeNull();
    expect(vaultValueForReminder([v(T / 2n), { kind: 'distrusted' }], true)).toBeNull();
    expect(vaultValueForReminder([v(T / 2n)], false)).toBeNull();
  });
  it('keeps a partial sum that already reaches the threshold: it is a proven floor', () => {
    expect(vaultValueForReminder([v(T), null], false)).toBe(T);
  });
});

describe('the reminder record', () => {
  it('is kept per wallet and network, and counts as shown when storage cannot be read', () => {
    const store = new Map<string, string>();
    const s = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, x: string) => void store.set(k, x) };
    expect(reminderShown(s, 84532, A)).toBe(false);
    markReminderShown(s, 84532, A, 1);
    expect(reminderShown(s, 84532, A)).toBe(true);
    expect(reminderShown(s, 421614, A)).toBe(false);
    expect(reminderKey(84532, A)).toBe(reminderKey(84532, A.toUpperCase().replace('0X', '0x') as `0x${string}`));
    expect(reminderShown(null, 84532, A)).toBe(true);
    expect(reminderShown({ getItem: () => { throw new Error('blocked'); } }, 84532, A)).toBe(true);
  });
});
