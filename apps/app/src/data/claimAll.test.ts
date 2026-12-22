/**
 * #1268 / E-10 — the pure Claim-All assembly: item list + `Call[]`
 * encoding. These are the correctness-load-bearing parts (which
 * functions the batch calls, with which args, and which items are
 * opt-in), so they're unit-tested away from React/wagmi.
 */
import { describe, expect, it } from 'vitest';
import { decodeFunctionData } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { AssetType } from '../lib/types';
import {
  buildClaimAllItems,
  defaultSelectedKeys,
  encodeClaimAllCalls,
  isLoanItem,
  MAX_CLAIM_ALL,
} from './claimAll';
import type { ClaimableLoan } from './claimables';
import { copySource } from '../content/copy';

/** Minimal claimable-loan fixture — the builder only reads loanId,
 *  role, and assetType, so the rest is filler to satisfy the type. */
function loan(
  loanId: number,
  role: 'lender' | 'borrower',
  assetType: number = AssetType.ERC20,
  status: string = 'repaid',
): ClaimableLoan {
  return {
    loanId,
    role,
    assetType,
    status,
    lendingAsset: '0x0000000000000000000000000000000000000001',
    collateralAsset: '0x0000000000000000000000000000000000000002',
    tokenId: 0,
    principal: 0n,
    collateralAmount: 0n,
    lenderTokenId: 0,
    borrowerTokenId: 0,
    claim: {
      asset: null,
      amount: 0n,
      heldForLender: 0n,
      hasRentalNftReturn: false,
    },
  } as unknown as ClaimableLoan;
}

describe('buildClaimAllItems', () => {
  it('maps lender/borrower loans to the right claim selectors', () => {
    const items = buildClaimAllItems({
      loans: [loan(7, 'lender'), loan(9, 'borrower')],
      rewardsPending: 0n,
      vpfiFree: 0n,
    });
    expect(items.map((i) => i.functionName)).toEqual([
      'claimAsLender',
      'claimAsBorrower',
    ]);
    expect(items[0].args).toEqual([7n]);
    expect(items[1].args).toEqual([9n]);
    // Loan proceeds are money owed → checked by default.
    expect(items.every((i) => i.defaultSelected)).toBe(true);
  });

  it('collects refused basket slices with the retry, never a second lender claim (#4537 C4, Codex #4824 r7)', () => {
    const l = loan(11, 'lender', AssetType.ERC20, 'defaulted');
    (l.claim as { slicesOnly?: boolean }).slicesOnly = true;
    const [item] = buildClaimAllItems({ loans: [l], rewardsPending: 0n, vpfiFree: 0n });
    expect(item.functionName).toBe('claimBasketSlices');
    expect(item.args).toEqual([11n]);
    expect(item.kind).toBe('loan-lender');
    expect(item.label).toContain(copySource.claimAll.lenderBasketSlices);
  });

  it('appends rewards + vault VPFI after the loans, in that order', () => {
    const items = buildClaimAllItems({
      loans: [loan(1, 'lender')],
      rewardsPending: 5n * 10n ** 18n,
      vpfiFree: 3n * 10n ** 18n,
    });
    expect(items.map((i) => i.kind)).toEqual([
      'loan-lender',
      'rewards',
      'vpfi-vault',
    ]);
    const rewards = items.find((i) => i.kind === 'rewards')!;
    expect(rewards.functionName).toBe('claimInteractionRewards');
    expect(rewards.args).toEqual([]);
    const vault = items.find((i) => i.kind === 'vpfi-vault')!;
    expect(vault.functionName).toBe('withdrawVPFIFromVault');
    // Withdraws the WHOLE free balance.
    expect(vault.args).toEqual([3n * 10n ** 18n]);
  });

  it('makes vault VPFI opt-IN (default off) — it backs the discount tier', () => {
    const items = buildClaimAllItems({
      loans: [],
      rewardsPending: 0n,
      vpfiFree: 1n,
    });
    const vault = items.find((i) => i.kind === 'vpfi-vault')!;
    expect(vault.defaultSelected).toBe(false);
  });

  it('binds the vault opt-in to the exact amount via its key', () => {
    // A different free balance yields a different key, so a stale
    // "checked once" override can't carry over to a later/larger
    // withdrawal (Codex #1291 r2 — the fee-tier footgun).
    const a = buildClaimAllItems({ loans: [], rewardsPending: 0n, vpfiFree: 3n });
    const b = buildClaimAllItems({ loans: [], rewardsPending: 0n, vpfiFree: 4n });
    const keyA = a.find((i) => i.kind === 'vpfi-vault')!.key;
    const keyB = b.find((i) => i.kind === 'vpfi-vault')!.key;
    expect(keyA).not.toBe(keyB);
    // Same balance → stable key (a no-op refresh keeps the choice).
    const a2 = buildClaimAllItems({ loans: [], rewardsPending: 0n, vpfiFree: 3n });
    expect(a2.find((i) => i.kind === 'vpfi-vault')!.key).toBe(keyA);
  });

  it('omits zero-value rewards and vault legs', () => {
    const items = buildClaimAllItems({
      loans: [loan(1, 'lender')],
      rewardsPending: 0n,
      vpfiFree: 0n,
    });
    expect(items).toHaveLength(1);
    expect(items[0].kind).toBe('loan-lender');
  });

  it('does not label a defaulted/matched borrower residual as collateral back', () => {
    const [repaid] = buildClaimAllItems({
      loans: [loan(1, 'borrower', AssetType.ERC20, 'repaid')],
      rewardsPending: 0n,
      vpfiFree: 0n,
    });
    expect(repaid.label).toContain('collateral back');

    const [defaulted] = buildClaimAllItems({
      loans: [loan(2, 'borrower', AssetType.ERC20, 'defaulted')],
      rewardsPending: 0n,
      vpfiFree: 0n,
    });
    expect(defaulted.label).not.toContain('collateral back');
    expect(defaulted.label.toLowerCase()).toContain('surplus');

    const [matched] = buildClaimAllItems({
      loans: [loan(3, 'borrower', AssetType.ERC20, 'internal_matched')],
      rewardsPending: 0n,
      vpfiFree: 0n,
    });
    expect(matched.label).not.toContain('collateral back');
    expect(matched.label.toLowerCase()).toContain('residual');
  });

  it('labels a rental lender leg with the NFT return, not a fee number', () => {
    const items = buildClaimAllItems({
      loans: [loan(4, 'lender', AssetType.ERC721)],
      rewardsPending: 0n,
      vpfiFree: 0n,
    });
    expect(items[0].label).toContain('NFT');
  });

  it('gives every item a stable, unique key', () => {
    const items = buildClaimAllItems({
      loans: [loan(1, 'lender'), loan(1, 'borrower')],
      rewardsPending: 1n,
      vpfiFree: 1n,
    });
    const keys = items.map((i) => i.key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('defaultSelectedKeys', () => {
  it('checks every default-on item under the cap', () => {
    const items = buildClaimAllItems({
      loans: [loan(1, 'lender'), loan(2, 'borrower')],
      rewardsPending: 1n,
      vpfiFree: 1n,
    });
    const keys = defaultSelectedKeys(items);
    const vaultKey = items.find((i) => i.kind === 'vpfi-vault')!.key;
    // Both loans + rewards on; vault VPFI off.
    expect(keys.has('loan-lender-1')).toBe(true);
    expect(keys.has('loan-borrower-2')).toBe(true);
    expect(keys.has('rewards')).toBe(true);
    expect(keys.has(vaultKey)).toBe(false);
  });

  it('never pre-checks more than the cap (whale lands submittable)', () => {
    const loans = Array.from({ length: 90 }, (_, i) => loan(i + 1, 'lender'));
    const items = buildClaimAllItems({ loans, rewardsPending: 0n, vpfiFree: 0n });
    const keys = defaultSelectedKeys(items);
    expect(keys.size).toBe(MAX_CLAIM_ALL);
    // The cap slices the FIRST N default-on items — a deterministic,
    // submittable starting selection, not 90 checked boxes.
    expect(keys.has('loan-lender-1')).toBe(true);
    expect(keys.has('loan-lender-90')).toBe(false);
  });
});

describe('isLoanItem', () => {
  it('separates loan legs from rewards / vault legs', () => {
    const items = buildClaimAllItems({
      loans: [loan(1, 'lender')],
      rewardsPending: 1n,
      vpfiFree: 1n,
    });
    expect(items.filter(isLoanItem).map((i) => i.kind)).toEqual([
      'loan-lender',
    ]);
  });
});

describe('encodeClaimAllCalls', () => {
  it('encodes each item to a decodable Diamond call, all allowFailure', () => {
    const items = buildClaimAllItems({
      loans: [loan(7, 'lender'), loan(9, 'borrower')],
      rewardsPending: 2n * 10n ** 18n,
      vpfiFree: 0n,
    });
    const calls = encodeClaimAllCalls(items);
    expect(calls).toHaveLength(3);
    expect(calls.every((c) => c.allowFailure === true)).toBe(true);

    const first = decodeFunctionData({
      abi: DIAMOND_ABI_VIEM,
      data: calls[0].callData,
    });
    expect(first.functionName).toBe('claimAsLender');
    expect(first.args).toEqual([7n]);

    const third = decodeFunctionData({
      abi: DIAMOND_ABI_VIEM,
      data: calls[2].callData,
    });
    expect(third.functionName).toBe('claimInteractionRewards');
  });

  it('MAX_CLAIM_ALL mirrors the on-chain batch bound', () => {
    // MulticallFacet.MAX_MULTICALL_CALLS — kept in lockstep.
    expect(MAX_CLAIM_ALL).toBe(30);
  });
});
