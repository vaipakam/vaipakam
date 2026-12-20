import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, type Abi, type Log } from 'viem';
import { describe, expect, it } from 'vitest';
import { MulticallFacetABI, StandingInstructionFacetABI } from '@vaipakam/contracts/abis';
import { OPEN } from '../eligibility/types';
import { assumedProof } from '../post/vaultCommit';
import { moveCall, moveLogs, moveTypedData, moveVerdict, type MoveFacts } from './reserveMove';
import { measureMove, moveBlockers, moveReceipt, type MoveReview } from './reserveMoveReview';

type Hex = `0x${string}`;
const DIAMOND = '0x00000000000000000000000000000000000000d1' as Hex;
const ME = '0x00000000000000000000000000000000000000aa' as Hex;
const OTHER = '0x00000000000000000000000000000000000000bb' as Hex;
const WETH = '0x00000000000000000000000000000000000000e1' as Hex;
const WBTC = '0x00000000000000000000000000000000000000e2' as Hex;
const VAULT = '0x00000000000000000000000000000000000000f1' as Hex;
const STANDING = StandingInstructionFacetABI as Abi;

const copy = { text: (k: string) => k, format: (k: string, v?: Record<string, string>) => `${k}${v ? JSON.stringify(v) : ''}` } as never;
const words = { amount: (_a: Hex, v: bigint) => `${v}` };

function facts(over: Partial<MoveFacts> = {}): MoveFacts {
  return { from: 3n, source: { asset: WETH, reserved: 500n }, target: { borrowingId: 4n, owner: ME, asset: WETH, reserved: 10n }, amount: 200n, paused: false, frozen: null, ...over };
}
const code = (v: ReturnType<typeof moveVerdict>) => (v.state === 'open' ? 'open' : v.state === 'unknown' ? 'unknown' : v.refusals[0]!.code);

describe('collateral reserve move rule (#4534)', () => {
  it('opens for an amount within the reserve, to another borrowing the wallet owns on the same token', () => {
    expect(code(moveVerdict(facts(), ME, copy, 1))).toBe('open');
    expect(code(moveVerdict(facts({ amount: 500n }), ME, copy, 1))).toBe('open');
  });

  it('refuses in the order the steps check, and says unread as unread', () => {
    expect(code(moveVerdict(facts({ paused: null }), ME, copy, 1))).toBe('unknown');
    expect(code(moveVerdict(facts({ paused: true }), ME, copy, 1))).toBe('EnforcedPause');
    expect(code(moveVerdict(facts({ source: null }), ME, copy, 1))).toBe('unknown');
    expect(code(moveVerdict(facts({ source: { asset: WETH, reserved: 0n } }), ME, copy, 1))).toBe('LoanReserveZeroAmount');
    expect(code(moveVerdict(facts({ target: null }), ME, copy, 1))).toBe('unknown');
    expect(code(moveVerdict(facts({ target: { borrowingId: 3n, owner: ME, asset: WETH, reserved: 0n } }), ME, copy, 1))).toBe('ReserveMoveSameBorrowing');
    expect(code(moveVerdict(facts({ target: { borrowingId: 4n, owner: '0x0000000000000000000000000000000000000000', asset: WETH, reserved: 0n } }), ME, copy, 1))).toBe('BorrowingNotFound');
    expect(code(moveVerdict(facts({ target: { borrowingId: 4n, owner: OTHER, asset: WETH, reserved: 0n } }), ME, copy, 1))).toBe('BorrowingNotOwner');
    expect(code(moveVerdict(facts({ target: { borrowingId: 4n, owner: ME, asset: WBTC, reserved: 0n } }), ME, copy, 1))).toBe('ReserveMoveOtherToken');
    expect(code(moveVerdict(facts({ amount: 0n }), ME, copy, 1))).toBe('LoanReserveZeroAmount');
    expect(code(moveVerdict(facts({ amount: 501n }), ME, copy, 1))).toBe('ReserveMoveAboveReserve');
  });

  it('compares owners and tokens without regard to letter case', () => {
    const upper = (a: Hex) => a.toUpperCase().replace('0X', '0x') as Hex;
    expect(code(moveVerdict(facts({ target: { borrowingId: 4n, owner: upper(ME), asset: upper(WETH), reserved: 0n } }), ME, copy, 1))).toBe('open');
  });
});

describe('collateral reserve move steps', () => {
  it('batches the release from the source and the reservation for the destination, in that order', () => {
    const proof = assumedProof(99n);
    const call = moveCall(ME, 3n, 4n, 200n, proof);
    expect(call.functionName).toBe('multicall');
    const [calls] = call.args;
    expect(calls).toHaveLength(2);
    expect(calls.every((c) => c.allowFailure === false)).toBe(true);
    const first = decodeFunctionData({ abi: STANDING, data: calls[0]!.callData });
    const second = decodeFunctionData({ abi: STANDING, data: calls[1]!.callData });
    expect(first.functionName).toBe('withdrawBorrowingReserve');
    const [who, ...rest] = first.args as readonly unknown[];
    expect(String(who).toLowerCase()).toBe(ME);
    expect(rest).toEqual([3n, 1, 200n]);
    expect(second.functionName).toBe('fundCollateralReserveFromVault');
    expect((second.args as readonly unknown[]).slice(0, 3)).toEqual([4n, 0n, 200n]);
    // The batch ABI names both steps' errors, so a refusal is decoded.
    expect((call.abi as Abi).some((e) => e.type === 'error' && e.name === 'ReserveFromVaultTakesNoPermit')).toBe(true);
    expect((MulticallFacetABI as Abi).some((e) => e.type === 'function' && e.name === 'multicall')).toBe(true);
  });

  it('signs the destination’s Reserve commitment: collateral kind, the borrowing named, no loan', () => {
    const typed = moveTypedData(84532, VAULT, WETH, 4n, 200n, 7n, 99n);
    expect(typed.domain.verifyingContract).toBe(VAULT);
    const json = JSON.stringify(typed, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
    expect(json).toContain('"reserveKind":1');
    expect(json).toContain('"borrowingId":"4"');
    expect(json).toContain('"loanId":"0"');
    expect(json).toContain('"setAsideAmount":"200"');
  });
});

function log(abi: Abi, address: Hex, eventName: string, args: Record<string, unknown>): Log {
  const event = abi.find((e) => e.type === 'event' && e.name === eventName) as unknown as { inputs: { name: string; type: string; indexed?: boolean }[] };
  const topics = encodeEventTopics({ abi, eventName, args } as never) as Hex[];
  const nonIndexed = event.inputs.filter((i) => !i.indexed);
  const data = encodeAbiParameters(
    nonIndexed,
    nonIndexed.map((i) => args[i.name]),
  );
  return { address, topics: topics as [Hex, ...Hex[]], data } as unknown as Log;
}
const out = (amount: bigint, reserved = 300n, borrowingId = 3n, kind = 1) => log(STANDING, DIAMOND, 'BorrowingReserveWithdrawn', { borrowingId, holder: ME, kind, asset: WETH, amount, reserved });
const into = (amount: bigint, reserved = 210n, borrowingId = 4n) => log(STANDING, DIAMOND, 'BorrowingReserveFundedFromVault', { borrowingId, holder: ME, kind: 1, asset: WETH, amount, reserved });

function review(over: Partial<MoveReview> = {}): MoveReview {
  return {
    identity: '1:0xaa',
    from: 3n,
    to: 4n,
    amount: 200n,
    source: { asset: WETH, reserved: 500n },
    target: { borrowingId: 4n, owner: ME, asset: WETH, reserved: 10n },
    paused: false,
    frozen: null,
    dryRun: null,
    verdict: OPEN,
    readAt: 1,
    ...over,
  };
}

describe('collateral reserve move record', () => {
  it('reads only this wallet’s collateral release from the source and reservation for the destination', () => {
    expect(moveLogs([out(9n, 0n, 3n, 0), out(200n), into(200n), into(5n, 5n, 8n)], DIAMOND, 3n, 4n, ME)).toEqual({
      released: { asset: WETH, amount: 200n, left: 300n },
      reserved: { asset: WETH, amount: 200n, total: 210n },
    });
  });

  it('measures both legs, and says a missing or different one', () => {
    expect(measureMove(review(), [out(200n), into(200n)], DIAMOND, ME, words, copy).map((l) => l.status)).toEqual(['done', 'done']);
    expect(measureMove(review(), [], DIAMOND, ME, words, copy).map((l) => l.status)).toEqual(['not-done', 'not-done']);
    expect(measureMove(review(), [out(150n), into(150n)], DIAMOND, ME, words, copy).map((l) => l.status)).toEqual(['unknown', 'unknown']);
  });

  it('states both reserves and the amount, and names a dry-run refusal', () => {
    const r = moveReceipt(review(), copy);
    expect(r.rows).toHaveLength(3);
    expect(r.prompts).toBe(2);
    expect(moveBlockers(review(), copy)).toEqual([]);
    expect(moveBlockers(review({ dryRun: 'unread' }), copy)).toEqual(['reserveMove.dryRunUnread']);
    expect(moveBlockers(review({ dryRun: { code: 'NotAccountManager', reason: 'x', reopensAt: null, remedy: null } }), copy)).toEqual(['reserve.notManager']);
  });
});
