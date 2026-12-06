/**
 * #3734 — the one read of a wallet's commitments: every source paged to its
 * end, each kind found, and a read that fails in any part named, never read
 * as "no commitments".
 */
import type { Address } from 'viem';
import { describe, expect, it } from 'vitest';
import { carriesInstruction, d1SignedOfferSigners, LOAN_BATCH, PAGE, readWalletCommitments, waitsForExtendPlan } from '../src/walletCommitments';
import { addr, borrowing, fakeClient, NOW, type FakeChain } from './helpers/fakeCommitmentChain';
import { createSharedD1 } from './helpers/schemas';

const DIAMOND = addr(0xd1) as Address;
const A = addr(0xa);

const read = (chain: FakeChain, signed: Set<string> | null = new Set()) => {
  const client = fakeClient(chain);
  return { client, result: readWalletCommitments({ client: client as never, diamond: DIAMOND, signedOffers: signed }, A as Address) };
};
const none = { offers: false, autoLend: false, instructions: false, plans: false };

describe('carriesInstruction', () => {
  it('reads each borrower instruction, a live exit instruction and a waiting exit change', () => {
    expect(carriesInstruction(borrowing(A, [1]))).toBe(false);
    expect(carriesInstruction(borrowing(A, [1], { topUp: true }))).toBe(true);
    expect(carriesInstruction(borrowing(A, [1], { payInterest: true }))).toBe(true);
    expect(carriesInstruction(borrowing(A, [1], { repayAtDue: true }))).toBe(true);
    expect(carriesInstruction(borrowing(A, [1], { exit: 1 }))).toBe(true);
    expect(carriesInstruction(borrowing(A, [1], { pendingExit: 2 }))).toBe(true);
  });
});

describe('readWalletCommitments', () => {
  it('reads nothing standing as none, with every source read', async () => {
    expect(await read({ wallets: { [A]: { accepted: [] } } }).result).toEqual({ commitments: none });
  });

  it('counts an open offer on the book, or a live signed offer off it', async () => {
    expect(await read({ wallets: { [A]: { accepted: [], offers: 1 } } }).result).toEqual({ commitments: { ...none, offers: true } });
    expect(await read({ wallets: { [A]: { accepted: [] } } }, new Set([A])).result).toEqual({ commitments: { ...none, offers: true } });
  });

  it('pages the Auto-lend slots to their total', async () => {
    const slots = Array.from({ length: PAGE * 2 + 3 }, (_, i) => i === PAGE * 2 + 1);
    const { client, result } = read({ wallets: { [A]: { accepted: [], slots } } });
    expect(await result).toEqual({ commitments: { ...none, autoLend: true } });
    expect(client.calls.filter((c) => c.functionName === 'getLenderIntentsByOwner').map((c) => Number(c.args[1]))).toEqual([0, PAGE, PAGE * 2]);
  });

  it('pages every position, retired tokens included in the count, and finds a plan past the first page', async () => {
    // 150 positions: retired tokens throughout, and one plan at the end.
    const positions: [number | null, number][] = Array.from({ length: 150 }, (_, i) => [i % 7 === 0 ? null : 1000 + i, 5000 + i]);
    const loans: FakeChain['loans'] = {};
    for (const [l, tk] of positions) if (l !== null) loans[String(l)] = { status: 0, lenderTokenId: tk, borrowerTokenId: tk + 100_000 };
    loans['1149'] = { status: 0, lenderTokenId: 5149, borrowerTokenId: 9, extendL: true };
    const { client, result } = read({ wallets: { [A]: { accepted: [], positions } }, loans });
    expect(await result).toEqual({ commitments: { ...none, plans: true } });
    expect(client.calls.filter((c) => c.functionName === 'getUserPositionLoansPaginated').map((c) => Number(c.args[1]))).toEqual([0, PAGE, PAGE * 2]);
    // Every listed loan is read, in batches.
    const listed = positions.filter(([l]) => l !== null).length;
    expect(client.calls.filter((c) => c.functionName === 'getLoanDetails')).toHaveLength(listed);
    expect(LOAN_BATCH).toBeLessThan(listed);
  });

  it('reads a due-date plan only on the wallet own side of an active loan', async () => {
    const plan = (loan: FakeChain['loans'] extends infer L ? L : never) =>
      read({ wallets: { [A]: { accepted: [], positions: [[7, 70]] } }, loans: loan }).result;
    expect(await plan({ '7': { status: 0, lenderTokenId: 71, borrowerTokenId: 70, refinance: true } })).toEqual({ commitments: { ...none, plans: true } });
    expect(await plan({ '7': { status: 0, lenderTokenId: 71, borrowerTokenId: 70, extendB: true } })).toEqual({ commitments: { ...none, plans: true } });
    expect(await plan({ '7': { status: 0, lenderTokenId: 70, borrowerTokenId: 71, extendL: true } })).toEqual({ commitments: { ...none, plans: true } });
    // The lender holding a loan whose BORROWER caps are on: no plan of its own.
    expect(await plan({ '7': { status: 0, lenderTokenId: 70, borrowerTokenId: 71, extendB: true, refinance: true } })).toEqual({ commitments: none });
    // A repaid loan.
    expect(await plan({ '7': { status: 1, lenderTokenId: 71, borrowerTokenId: 70, refinance: true } })).toEqual({ commitments: none });
  });

  it.each([
    ['a borrower instruction', { payInterest: true }],
    ['a live exit instruction', { exit: 1 }],
    ['a waiting exit change', { pendingExit: 2 }],
  ] as const)('finds %s through the borrowing its borrower position counts in', async (_label, set) => {
    const loans = { '7': { status: 0, lenderTokenId: 71, borrowerTokenId: 70, borrowing: 3 } };
    expect(await read({ wallets: { [A]: { accepted: [], positions: [[7, 70]] } }, loans, borrowings: { '3': borrowing(A, [7], set) } }).result).toEqual({
      commitments: { ...none, instructions: true },
    });
  });

  it('counts extension limits waiting out the owner delay as a due-date plan, not limits in force alone', async () => {
    expect(waitsForExtendPlan(borrowing(A, [7]))).toBe(false);
    expect(waitsForExtendPlan(borrowing(A, [7], { pendingExtend: true }))).toBe(true);
    // A waiting change that switches the limits OFF is no plan.
    expect(waitsForExtendPlan({ ...borrowing(A, [7]), extendCapsPendingAt: BigInt(NOW + 3600) })).toBe(false);
    expect(carriesInstruction(borrowing(A, [7], { pendingExtend: true }))).toBe(false);
    // The loan's caps in force are off, so only the borrowing says so.
    const loans = { '7': { status: 0, lenderTokenId: 71, borrowerTokenId: 70, borrowing: 3 } };
    const w = { [A]: { accepted: [], positions: [[7, 70]] as [number, number][] } };
    expect(await read({ wallets: w, loans, borrowings: { '3': borrowing(A, [7], { pendingExtend: true }) } }).result).toEqual({
      commitments: { ...none, plans: true },
    });
    // Not the owner's borrowing, or one counting no loan: nothing.
    expect(await read({ wallets: w, loans, borrowings: { '3': borrowing(addr(9), [7], { pendingExtend: true }) } }).result).toEqual({ commitments: none });
    expect(await read({ wallets: w, loans, borrowings: { '3': borrowing(A, [], { pendingExtend: true }) } }).result).toEqual({ commitments: none });
  });

  it('does not count a borrowing it does not own, one with no counted loan, or one reached as the lender', async () => {
    const asBorrower = { '7': { status: 0, lenderTokenId: 71, borrowerTokenId: 70, borrowing: 3 } };
    const asLender = { '7': { status: 0, lenderTokenId: 70, borrowerTokenId: 71, borrowing: 3 } };
    const w = { [A]: { accepted: [], positions: [[7, 70]] as [number, number][] } };
    expect(await read({ wallets: w, loans: asBorrower, borrowings: { '3': borrowing(addr(9), [7], { exit: 1 }) } }).result).toEqual({ commitments: none });
    expect(await read({ wallets: w, loans: asBorrower, borrowings: { '3': borrowing(A, [], { exit: 1 }) } }).result).toEqual({ commitments: none });
    const { client, result } = read({ wallets: w, loans: asLender, borrowings: { '3': borrowing(A, [7], { exit: 1 }) } });
    expect(await result).toEqual({ commitments: none });
    expect(client.calls.some((c) => c.functionName === 'getBorrowing')).toBe(false);
  });

  it('names the source it could not read and never reads a part as none', async () => {
    const loans = { '7': { status: 0, lenderTokenId: 71, borrowerTokenId: 70, borrowing: 3 } };
    // Offers read (one is open), but a loan's caps fail: unread, not "offers only".
    const caps = await read({ wallets: { [A]: { accepted: [], offers: 1, positions: [[7, 70]] } }, loans: { '7': { ...loans['7'], failCaps: true } } }).result;
    expect(caps).toEqual({ unread: expect.stringContaining("its loans' due-date plans and borrowings") });
    const b = await read({ wallets: { [A]: { accepted: [], positions: [[7, 70]] } }, loans }).result;
    expect(b).toEqual({ unread: expect.stringContaining('its borrowings') });
    expect(await read({ wallets: { [A]: { accepted: [], fail: true } } }).result).toEqual({ unread: expect.stringContaining('its open offers') });
    expect(await read({ wallets: { [A]: { accepted: [], offers: 1 } } }, null).result).toEqual({ unread: 'the signed offers off the book' });
  });
});

describe('d1SignedOfferSigners', () => {
  it('names the signers with an offer that can still fill, reading a long list in chunks', async () => {
    const { d1 } = createSharedD1();
    const put = (n: number, status: string, expiresAt: number, deadline: number) =>
      d1
        .prepare(
          `INSERT INTO signed_offers (chain_id, order_hash, signer, order_json, signature, offer_type, lending_asset, collateral_asset,
             duration_days, asset_type, collateral_asset_type, interest_rate_bps, interest_rate_bps_max, amount, amount_max,
             collateral_amount, collateral_amount_max, fill_mode, expires_at, deadline, nonce, status, created_at, updated_at)
           VALUES (1, ?1, ?2, '{}', '0x', 0, '0x1', '0x2', 30, 0, 0, 100, 0, '1', '0', '1', '0', 0, ?3, ?4, '0', ?5, 0, 0)`,
        )
        .bind(`0x${n.toString(16).padStart(64, '0')}`, addr(n), expiresAt, deadline, status)
        .run();
    await put(1, 'active', 0, 0);
    await put(2, 'active', NOW - 1, 0); // expired
    await put(3, 'active', 0, NOW - 1); // signature past its deadline
    await put(4, 'filled', 0, 0);
    await put(150, 'active', NOW + 10, NOW + 10);
    const wallets = Array.from({ length: 200 }, (_, i) => addr(i + 1).toUpperCase().replace('0X', '0x'));
    expect([...(await d1SignedOfferSigners(d1 as never, 1, wallets, NOW))!].sort()).toEqual([addr(1), addr(150)]);
  });
});
