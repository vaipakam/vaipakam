/** Moving an account to a new wallet: the dates, the step its positions are at
 *  and which of them may move. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeFunctionData, encodeFunctionResult, type Abi, type PublicClient } from 'viem';
import { VaultReplacementABI } from '@vaipakam/contracts/abis';

const h = vi.hoisted(() => ({ slots: [] as unknown[], asked: [] as { functionName: string; args: unknown[] }[][], found: {} as unknown }));
vi.mock('../contracts/aggregate', async (real) => ({
  ...(await real<object>()),
  readAggregate: async (_c: unknown, calls: { functionName: string; args: unknown[] }[]) => {
    h.asked.push(calls);
    return h.slots;
  },
}));
vi.mock('./walletPositions', async (real) => ({ ...(await real<object>()), checkWalletOnNetwork: async () => h.found }));

import { movePlan, positionStage, readAccountPositions, readMoveState } from './accountMove';

const a = (n: number) => `0x${n.toString(16).padStart(2, '0').repeat(20)}` as `0x${string}`;
const client = {} as PublicClient;
const ok = (result: unknown) => ({ status: 'success', result });
const DAY = 86_400;
const NOW = 1_800_000_000n;

beforeEach(() => {
  h.asked = [];
});

describe('the dates before anybody signs', () => {
  it('counts the signers’ wait once and the account’s delay after it', () => {
    const p = movePlan(NOW, 3n * BigInt(DAY), DAY, null);
    expect([p.complete, p.settled, p.positions, p.positionsAfterUnlock].map((t) => Number(t - NOW) / DAY)).toEqual([3, 4, 5, 6]);
  });

  it('starts from the move already asked for, while that one stands', () => {
    type Proposal = NonNullable<Parameters<typeof movePlan>[3]>;
    const day = BigInt(DAY);
    const from = (readyAt: bigint, stage: Proposal['stage'], repl: object = {}) =>
      Number(movePlan(NOW, 3n * day, DAY, { repl: { nominee: a(2), readyAt, lapsesAt: readyAt + day, delaySeconds: DAY, ...repl } as unknown as Proposal['repl'], stage }).complete - NOW) / DAY;
    expect(from(NOW + day, 'scheduled')).toBe(1);
    expect(from(NOW - 10n, 'due')).toBe(0);
    // An approval lost does not start its wait again.
    expect(from(NOW + day, 'quorumLost')).toBe(1);
    // With the signers unread its date is still known.
    expect(from(NOW + day, null)).toBe(1);
    // None yet, still collecting, over, or to be named again: in full from now.
    expect(from(NOW + day, null, { nominee: a(0) })).toBe(3);
    expect(from(0n, 'collecting')).toBe(3);
    expect(from(NOW - 2n * day, 'lapsed')).toBe(3);
    expect(from(NOW + day, 'nomineeIsSigner')).toBe(3);
  });
});

describe('the step a moved account’s positions are at', () => {
  type Waiting = Parameters<typeof positionStage>[1];
  const unlockAt = (readyAt: bigint) => ({ unlock: { readyAt, lapsesAt: readyAt + 10n } }) as unknown as Waiting;
  const NONE = { unlock: null } as unknown as Waiting;
  const at = (r: object = {}, move = { open: false, readyAt: 0n }, recovered = false, waiting: Waiting = NONE) =>
    positionStage({ cooldownUntil: NOW - 1n, locked: false, delaySeconds: DAY, ...r }, waiting, recovered, move, NOW);

  it('walks the wait, the lock and the request in the order the contract asks for them', () => {
    expect(at({ cooldownUntil: NOW + 1n, locked: true })).toBe('settling');
    expect(at({ locked: true })).toBe('locked');
    expect(at({ locked: true }, undefined, false, unlockAt(NOW + 1n))).toBe('unlocking');
    expect(at({ locked: true }, undefined, false, unlockAt(NOW))).toBe('unlockDue');
    // An unlock nobody applied in time is over: it has to be asked for again.
    expect(at({ locked: true }, undefined, false, unlockAt(NOW - 11n))).toBe('locked');
    expect(at()).toBe('ask');
    expect(at({}, { open: false, readyAt: NOW + 5n })).toBe('waiting');
    expect(at({}, { open: true, readyAt: NOW - 5n })).toBe('open');
    expect(at({}, { open: false, readyAt: NOW - BigInt(DAY) - 1n })).toBe('lapsed');
  });

  it('never calls a request open or lapsed from the clock alone while the contract says it is not open', () => {
    expect(at({}, { open: false, readyAt: NOW - 1n })).toBe('waiting');
  });

  it('names no step for a locked account whose waiting changes are unread', () => {
    expect(at({ locked: true }, undefined, false, null)).toBeNull();
    expect(at({}, undefined, false, null)).toBe('ask');
  });

  it('keeps the positions of a recovered account in it, whatever else is true', () => {
    expect(at({}, { open: true, readyAt: NOW - 5n }, true)).toBe('stay');
  });
});

describe('the reads', () => {
  // As the vault answers `protect(bytes)`: the read's own result, as bytes.
  const wait = encodeFunctionResult({
    abi: VaultReplacementABI as Abi,
    functionName: 'replacementDelayState',
    result: [1, 604_800n, 0, 0n],
  } as never);

  it('reads the move and the signers’ wait in one call', async () => {
    h.slots = [ok(false), ok([true, 77n]), ok(wait)];
    expect(await readMoveState(client, a(1), a(2))).toEqual({ paused: false, open: true, readyAt: 77n, signersWait: 604_800n });
    expect(h.asked).toHaveLength(1);
    // The vault has no such read under its own name.
    const inner = encodeFunctionData({ abi: VaultReplacementABI as Abi, functionName: 'replacementDelayState' });
    expect(h.asked[0].map((q) => [q.functionName, q.args])[2]).toEqual(['protect', [inner]]);
    h.slots = [ok(false), { status: 'failure', error: '0x' }, ok(wait)];
    await expect(readMoveState(client, a(1), a(2))).rejects.toThrow();
  });

  it('asks the token contract about each position, and names the one it refuses', async () => {
    const pos = (tokenId: string) => ({ chainId: 1, tokenId, loanId: tokenId, offerId: null, isLender: true, status: 0, retired: false, route: 0 });
    h.found = { state: 'checked', positions: [pos('5'), pos('6')], unverified: 1, truncated: false };
    h.slots = [ok(undefined), { status: 'failure', error: '0x12345678' }];
    const chain = { chainId: 1, diamondAddress: a(1), positionNft: { nft: a(3) } } as Parameters<typeof readAccountPositions>[1];
    const got = await readAccountPositions(client, chain, a(4));
    expect(h.asked[0].map((q) => [q.functionName, q.args])).toEqual([['recover', [[5n]]], ['recover', [[6n]]]]);
    expect(got.rows[0].refused).toBeNull();
    expect(got.rows[1].refused).toBeTruthy();
    expect(got.incomplete).toBe(true);
    h.found = { state: 'unavailable', reason: 'failed' };
    await expect(readAccountPositions(client, chain, a(4))).rejects.toThrow();
  });
});
