import { encodeAbiParameters, encodeEventTopics, parseAbi, type Abi, type Log } from 'viem';
import { describe, expect, it } from 'vitest';
import { StandingInstructionFacetABI, VaultOutflowFacetABI } from '@vaipakam/contracts/abis';
import { OPEN } from '../eligibility/types';
import type { LoanDetails } from '../positions/loanView';
import { discoverReserveBorrowings, RESERVE_COLLATERAL, RESERVE_KINDS, RESERVE_PAYMENT, reserveDrawable, reserveOfKind, reserveLogs, reserveRowKey, reserveRowShown, reserveVerdict, type BorrowingLoan, type ReserveRow } from './reserve';
import { measureReserve, reserveBlockers, reserveCall, reserveCopyKey, reserveReceipt, type ReserveReview } from './reserveReview';
import { reserveKey } from './ReserveWithdraw';

type Hex = `0x${string}`;
const DIAMOND = '0x00000000000000000000000000000000000000d1' as Hex;
const ME = '0x00000000000000000000000000000000000000aa' as Hex;
const OTHER = '0x00000000000000000000000000000000000000bb' as Hex;
const WETH = '0x00000000000000000000000000000000000000e1' as Hex;

const copy = { text: (k: string) => k, format: (k: string, v?: Record<string, string>) => `${k}${v ? JSON.stringify(v) : ''}` } as never;
const words = { amount: (_a: Hex, v: bigint) => `${v}` };

function loan(over: Partial<LoanDetails> = {}, counts: boolean | null = true, loanId = 7n): BorrowingLoan {
  return { loanId, loan: { status: 0, assetType: 0, periodicInterestCadence: 0, principalAsset: WETH, borrowerTokenId: 2n, ...over } as LoanDetails, counts };
}
function row(over: Partial<ReserveRow> = {}): ReserveRow {
  return { borrowingId: 3n, kind: RESERVE_PAYMENT, reserve: { owner: ME, asset: WETH, reserved: 500n }, loans: [loan()], ownerHeld: false, ...over };
}
const reserve = (reserved: bigint, owner: Hex = ME) => ({ owner, asset: WETH, reserved });
const code = (v: ReturnType<typeof reserveVerdict>) => (v.state === 'open' ? 'open' : v.state === 'unknown' ? 'unknown' : v.refusals[0]!.code);

describe('borrowing reserve rules', () => {
  it('lets an extension draw only for the borrowing’s owner, while a running ERC-20 loan with no cadence counts in it', () => {
    expect(reserveDrawable(row(), ME)).toBe(true);
    // Another wallet owns the borrowing: an extension charges only its owner.
    expect(reserveDrawable(row({ reserve: reserve(500n, OTHER) }), ME)).toBe(false);
    expect(reserveDrawable(row({ loans: [loan({ status: 1 })] }), ME)).toBe(false);
    expect(reserveDrawable(row({ loans: [loan({ assetType: 1 })] }), ME)).toBe(false);
    expect(reserveDrawable(row({ loans: [loan({ periodicInterestCadence: 1 })] }), ME)).toBe(false);
    // Its token moved: the loan no longer counts in the borrowing.
    expect(reserveDrawable(row({ loans: [loan({}, false)] }), ME)).toBe(false);
    expect(reserveDrawable(row({ loans: [] }), ME)).toBe(false);
    // One counting running loan is enough, whatever the others.
    expect(reserveDrawable(row({ loans: [loan({ status: 1 }, true, 6n), loan({}, null, 8n), loan()] }), ME)).toBe(true);
    // Nothing found to draw, with a loan unread: not shown as safe.
    expect(reserveDrawable(row({ loans: [loan({ status: 1 }), loan({}, null, 8n)] }), ME)).toBeNull();
    expect(reserveDrawable(row({ loans: null }), ME)).toBeNull();
    expect(reserveDrawable(row({ reserve: null }), ME)).toBeNull();
  });

  it('lists a reserve left, and a row that could not be read, never an empty reserve', () => {
    expect(reserveRowShown(row())).toBe(true);
    expect(reserveRowShown(row({ reserve: null }))).toBe(true);
    expect(reserveRowShown(row({ reserve: reserve(0n) }))).toBe(false);
  });

  it('checks the pause first, then a flagged wallet, then what is reserved', () => {
    expect(code(reserveVerdict(row(), false, 'self', copy, 1))).toBe('open');
    expect(code(reserveVerdict(row(), null, 'self', copy, 1))).toBe('unknown');
    const paused = reserveVerdict(row(), true, 'self', copy, 1);
    expect(code(paused)).toBe('EnforcedPause');
    expect(paused.state !== 'open' && paused.switchClass).toBe('2');
    expect(code(reserveVerdict(row(), false, 'self', copy, 1, 'flagged'))).toBe('SanctionedAddress');
    // Flagged before, while the screen cannot be read: refused the same way.
    expect(code(reserveVerdict(row(), false, 'self', copy, 1, 'outage'))).toBe('SanctionedAddress');
    expect(code(reserveVerdict(row(), false, 'self', copy, 1, 'unknown'))).toBe('open');
    expect(code(reserveVerdict(row({ reserve: null }), false, 'self', copy, 1))).toBe('unknown');
    expect(code(reserveVerdict(row({ reserve: reserve(0n) }), false, 'self', copy, 1))).toBe('LoanReserveZeroAmount');
    // Open whatever its loans' states, and whoever owns the borrowing now.
    expect(code(reserveVerdict(row({ reserve: reserve(500n, OTHER), loans: [loan({ status: 1 }, false)] }), false, 'self', copy, 1))).toBe('open');
  });

  it('stays for an open loan while its owner is locked, and comes back once none is open', () => {
    const at = (over: Partial<ReserveRow>) => code(reserveVerdict(row({ ownerHeld: true, ...over }), false, 'self', copy, 1));
    expect(at({})).toBe('LockedReservePaysOpenLoan');
    expect(at({ loans: [loan({}, false)] })).toBe('open');
    expect(at({ loans: [] })).toBe('open');
    expect(at({ loans: null })).toBe('unknown');
    expect(at({ loans: [loan({}, null)] })).toBe('unknown');
    expect(at({ ownerHeld: null })).toBe('unknown');
    expect(at({ ownerHeld: null, loans: [] })).toBe('open');
    expect(reserveRowKey(row())).not.toBe(reserveRowKey(row({ ownerHeld: true })));
  });

  it('is open only for the wallet that manages the account, after the pause and before the screen', () => {
    expect(code(reserveVerdict(row(), false, 'manager', copy, 1))).toBe('open');
    expect(code(reserveVerdict(row(), false, 'other', copy, 1, 'flagged'))).toBe('NotAccountManager');
    expect(code(reserveVerdict(row(), true, 'other', copy, 1))).toBe('EnforcedPause');
    expect(code(reserveVerdict(row(), false, 'unread', copy, 1))).toBe('unknown');
  });

  it('reads the collateral reserve from its own fields, and lets a top-up draw while a counting loan runs', () => {
    const view = { owner: ME, paymentAsset: WETH, paymentReserve: 500n, collateralAsset: OTHER, collateralReserve: 70n };
    expect(reserveOfKind(view as never, RESERVE_PAYMENT)).toEqual({ owner: ME, asset: WETH, reserved: 500n });
    expect(reserveOfKind(view as never, RESERVE_COLLATERAL)).toEqual({ owner: ME, asset: OTHER, reserved: 70n });
    const col = (over: Partial<ReserveRow> = {}) => row({ kind: RESERVE_COLLATERAL, ...over });
    expect(reserveDrawable(col(), ME)).toBe(true);
    // A cadence loan still takes a top-up.
    expect(reserveDrawable(col({ loans: [loan({ periodicInterestCadence: 1 })] }), ME)).toBe(true);
    // Every loan ended or moved: nothing can draw on it, so it is the claims list's to release.
    expect(reserveDrawable(col({ loans: [loan({ status: 1 })] }), ME)).toBe(false);
    expect(reserveDrawable(col({ loans: [loan({}, false)] }), ME)).toBe(false);
    expect(reserveDrawable(col({ loans: [loan({ status: 1 }), loan({}, null, 8n)] }), ME)).toBeNull();
    // The two kinds of one borrowing never share a review.
    expect(reserveRowKey(col())).not.toBe(reserveRowKey(row()));
    expect(reserveCopyKey(RESERVE_COLLATERAL, 'title')).toBe('reserve.collateralTitle');
    expect(reserveCopyKey(RESERVE_PAYMENT, 'kind')).toBe('reserve.paymentKind');
  });

  it('reopens a review when the reserve, the owner or a loan moves', () => {
    expect(reserveRowKey(row())).not.toBe(reserveRowKey(row({ reserve: reserve(400n) })));
    expect(reserveRowKey(row())).not.toBe(reserveRowKey(row({ reserve: reserve(500n, OTHER) })));
    expect(reserveRowKey(row())).not.toBe(reserveRowKey(row({ loans: [loan({}, false)] })));
    expect(reserveRowKey(row())).not.toBe(reserveRowKey(row({ loans: [loan({ status: 1 })] })));
  });
});

describe('reserve discovery', () => {
  it('asks the index for the two reserve steps filed under the wallet and reads each borrowing from its row', async () => {
    const asked: string[] = [];
    const events = [{ args: { borrowingId: '4' } }, { args: { borrowingId: '4' } }, { args: { borrowingId: '0' } }, { args: null }, { args: { borrowingId: 'x' } }];
    const indexer = { origin: 'x', getJson: async (p: string) => (asked.push(p), { events, nextBefore: null }) } as never;
    expect(await discoverReserveBorrowings(indexer, 84532, ME)).toEqual({ borrowingIds: [4n], complete: true });
    expect(decodeURIComponent(asked[0]!)).toContain(`kind=${RESERVE_KINDS.join(',')}`);
    expect(asked[0]).toContain('actor=' + ME);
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
const STANDING = StandingInstructionFacetABI as Abi;
const ERC20 = parseAbi(['event Transfer(address indexed from, address indexed to, uint256 value)']) as Abi;
const withdrawn = (amount: bigint, reserved = 0n, borrowingId = 3n, kind = 0) =>
  log(STANDING, DIAMOND, 'BorrowingReserveWithdrawn', { borrowingId, holder: ME, kind, asset: WETH, amount, reserved });
const transfer = (amount: bigint) => log(ERC20, WETH, 'Transfer', { from: OTHER, to: ME, value: amount });
const VAULT = '0x00000000000000000000000000000000000000f1' as Hex;
// The release into the account's own vault (`OwnRelease` = 19, ref = the borrowing).
const released = (amount: bigint, class_ = 19, ref = 3n) =>
  log(VaultOutflowFacetABI as Abi, DIAMOND, 'VaultOutflow', { owner: ME, vault: VAULT, asset: WETH, tokenId: 0n, amount, delivered: amount, to: VAULT, class_, reason: 1, ref });

function review(r: ReserveRow, over: Partial<ReserveReview> = {}): ReserveReview {
  return { identity: '1:0xaa', borrowingId: 3n, kind: r.kind, account: ME, managed: null, manager: ME, row: r, paused: false, protection: null, route: 'credit', frozen: null, dryRun: null, verdict: OPEN, readAt: 1, ...over };
}

describe('reserve withdrawal record', () => {
  it('reads only this wallet’s withdrawal for this borrowing', () => {
    expect(reserveLogs([withdrawn(500n), withdrawn(9n, 0n, 8n)], DIAMOND, 3n, ME, RESERVE_PAYMENT)).toEqual([{ asset: WETH, amount: 500n, reserved: 0n }]);
    // Each kind reads only its own withdrawal.
    expect(reserveLogs([withdrawn(3n, 0n, 3n, 1)], DIAMOND, 3n, ME, RESERVE_PAYMENT)).toEqual([]);
    expect(reserveLogs([withdrawn(500n), withdrawn(3n, 0n, 3n, 1)], DIAMOND, 3n, ME, RESERVE_COLLATERAL)).toEqual([{ asset: WETH, amount: 3n, reserved: 0n }]);
  });

  it('measures the release into the account’s own vault, and says what stays reserved', () => {
    const r = review(row());
    const done = measureReserve(r, [withdrawn(500n), released(500n)], DIAMOND, words, copy);
    expect(done.map((l) => l.status)).toEqual(['done']);
    expect(done[0]!.label).toBe('payout.legCredit{"what":"500"}');
    expect(measureReserve(r, [], DIAMOND, words, copy)[0]!.status).toBe('unknown');
    // A wallet transfer, another class or another loan is not the release.
    expect(measureReserve(r, [withdrawn(500n), transfer(500n)], DIAMOND, words, copy)[0]!.status).toBe('unknown');
    expect(measureReserve(r, [withdrawn(500n), released(500n, 20)], DIAMOND, words, copy)[0]!.status).toBe('unknown');
    expect(measureReserve(r, [withdrawn(500n), released(500n, 19, 4n)], DIAMOND, words, copy)[0]!.status).toBe('unknown');
    expect(measureReserve(r, [withdrawn(500n), released(300n)], DIAMOND, words, copy)[0]!.status).toBe('unknown');
    const left = measureReserve(r, [withdrawn(500n, 30n), released(500n)], DIAMOND, words, copy);
    expect(left.map((l) => l.label)).toContain('reserve.legLeft{"amount":"30"}');
  });

  it('returns a managed account’s reserve to that account’s vault, in its name', () => {
    const r = review(row(), { managed: ME, manager: OTHER });
    const done = measureReserve(r, [withdrawn(500n), released(500n)], DIAMOND, words, copy);
    expect(done.map((l) => l.status)).toEqual(['done']);
    expect(done[0]!.label.startsWith('payout.legCreditManaged')).toBe(true);
    const receipt = reserveReceipt(r, copy);
    expect(receipt.title).toBe('reserve.mTitle{"id":"3"}');
    expect(receipt.rows[0]!.label).toBe('reserve.mRowReserved');
    expect(receipt.consequences.some((c) => String(c).startsWith('payout.creditManagedNote'))).toBe(true);
    expect(reserveCall(3n, ME, RESERVE_PAYMENT, 500n).args).toEqual([ME, 3n, 0, 500n]);
  });

  it('keeps each account’s withdrawal under its own key, the wallet’s own without one', () => {
    const scope = { chainId: 84532, diamond: DIAMOND, account: ME };
    const at = `@84532:${DIAMOND.toLowerCase()}:${ME.toLowerCase()}`;
    expect(reserveKey(scope, 3n, RESERVE_COLLATERAL)).toBe(`claim.borrowingReserve.3-collateral${at}`);
    expect(reserveKey(scope, 3n, RESERVE_COLLATERAL, OTHER)).toBe(`claim.borrowingReserve.${OTHER.toLowerCase()}-3-collateral${at}`);
  });

  it('states the reserve and where it lands, and that a running extension loses it', () => {
    const receipt = reserveReceipt(review(row()), copy);
    expect(receipt.rows.map((x) => x.label)).toEqual(['reserve.rowReserved', 'takeBack.rowTo']);
    expect(receipt.rows[0]!.value).toEqual({ kind: 'amount', asset: WETH, amount: 500n });
    expect(receipt.consequences).toContain('reserve.afterDrawable');
    expect(reserveReceipt(review(row({ loans: [loan({ status: 1 })] })), copy).consequences).not.toContain('reserve.afterDrawable');
    const col = reserveReceipt(review(row({ kind: RESERVE_COLLATERAL })), copy);
    expect(col.title).toBe('reserve.collateralTitle{"id":"3"}');
    expect(col.consequences).toContain('reserve.collateralAfterDrawable');
  });

  it('says a dry-run refusal for a retired account in its own words', () => {
    const r = review(row(), { dryRun: { code: 'NotAccountManager', reason: 'x', reopensAt: null, remedy: null } });
    expect(reserveBlockers(r, copy)).toEqual(['reserve.notManager']);
    expect(reserveBlockers(review(row(), { dryRun: 'unread' }), copy)).toEqual(['reserve.dryRunUnread']);
  });
});
