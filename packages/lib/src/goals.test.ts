import { describe, expect, it } from 'vitest';
import { requestKeyHash } from './alertsMessage';
import { buildDeleteGoalMessage, buildListGoalsMessage, buildSaveGoalMessage, parseGoalInput, type GoalInput } from './goals';

const W = '0xAbC0000000000000000000000000000000000001';
const A = '0xAAAA000000000000000000000000000000000001';
const B = '0xBBBB000000000000000000000000000000000002';
const KEY_HASH = requestKeyHash(`0x${'11'.repeat(32)}`);
const TRAILER = [
  '',
  'Wallet: 0xabc0000000000000000000000000000000000001',
  'Chain id: 84532',
  'Issued at (unix): 1800000000',
  `Request key hash (only the requesting browser holds the key): ${KEY_HASH}`,
];

const checked = (raw: Record<string, unknown>): GoalInput => {
  const r = parseGoalInput(raw);
  if (!r.ok) throw new Error(r.reason);
  return r.goal;
};
const base = { name: 'School fees', asset: A, targetAmount: '1000', targetDate: 1_900_000_000 };
const onSlot = checked({ ...base, attachTo: { kind: 'slot', lendingAsset: A, collateralAsset: B, slot: 1 } });
const onLoans = checked({ ...base, attachTo: { kind: 'loans', loanIds: [9, 4, 9] } });

describe('goal signed messages (#3771)', () => {
  it('are pinned verbatim', () => {
    expect(buildSaveGoalMessage(W, 84532, null, onSlot, 1_800_000_000, KEY_HASH)).toBe(
      [
        'Vaipakam — Save a goal',
        '',
        'I request that the goal below be saved for the wallet below. A goal',
        'is a private note: it locks nothing and changes nothing on chain.',
        'Signing this message proves ownership of the wallet. It is not a',
        'transaction and costs no gas.',
        '',
        'Goal: new',
        'Name: School fees',
        `Target: 1000 (smallest unit) of ${A.toLowerCase()}`,
        'By (unix): 1900000000',
        'Attached to: auto-lend slot 1',
        `Slot lending asset: ${A.toLowerCase()}`,
        `Slot collateral asset: ${B.toLowerCase()}`,
        ...TRAILER,
      ].join('\n'),
    );
    expect(buildSaveGoalMessage(W, 84532, 3, onLoans, 1_800_000_000, KEY_HASH)).toContain('Goal: id 3\n');
    expect(buildSaveGoalMessage(W, 84532, 3, onLoans, 1_800_000_000, KEY_HASH)).toContain('Attached to: loans 4, 9\n');
    expect(buildDeleteGoalMessage(W, 84532, 3, 1_800_000_000, KEY_HASH)).toBe(
      [
        'Vaipakam — Delete a goal',
        '',
        'I request that the goal below be deleted for the wallet below.',
        'Signing this message proves ownership of the wallet. It is not a',
        'transaction and costs no gas.',
        '',
        'Goal: id 3',
        ...TRAILER,
      ].join('\n'),
    );
    expect(buildListGoalsMessage(W, 84532, 1_800_000_000, KEY_HASH)).toBe(
      [
        'Vaipakam — Show my goals',
        '',
        'I request the goals saved for the wallet below. Signing this',
        'message proves ownership of the wallet. It is not a transaction and',
        'costs no gas.',
        ...TRAILER,
      ].join('\n'),
    );
  });

  it('never let one action, goal or request stand for another', () => {
    const other = requestKeyHash(`0x${'22'.repeat(32)}`);
    const all = [
      buildSaveGoalMessage(W, 1, null, onSlot, 1, KEY_HASH),
      buildSaveGoalMessage(W, 1, null, onSlot, 1, other),
      buildSaveGoalMessage(W, 1, 3, onSlot, 1, KEY_HASH),
      buildSaveGoalMessage(W, 1, 3, onLoans, 1, KEY_HASH),
      buildDeleteGoalMessage(W, 1, 3, 1, KEY_HASH),
      buildListGoalsMessage(W, 1, 1, KEY_HASH),
    ];
    expect(new Set(all).size).toBe(all.length);
  });

  it('refuse a name that could add a line of its own', () => {
    expect(parseGoalInput({ ...base, name: 'a\nWallet: 0x', attachTo: { kind: 'loans', loanIds: [1] } }).ok).toBe(false);
  });
});
