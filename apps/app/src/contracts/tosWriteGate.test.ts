/**
 * The write-level Terms gate (#1961, review round 2 P1).
 *
 * Route exemption is an affordance; this is the enforcement. The cases
 * that matter are the two directions of getting it wrong: refusing a
 * write that would trap a user's money, and permitting one that takes on
 * new exposure from a wallet that refused the Terms.
 */
import { describe, expect, it } from 'vitest';
import { encodeFunctionData } from 'viem';
import { DIAMOND_ABI_VIEM, PositionNFTABI, VaipakamVaultImplementationABI } from '@vaipakam/contracts/abis';
import { VAULT_REFILL_ABI, endRefillCall } from '@vaipakam/lib/reserveRefillView';
import { directAuth, protectionCall, recoveryCall } from '@vaipakam/lib/protectedAccountView';
import { EXIT_WRITES, isExitWrite } from './tosWriteGate';

const call = (functionName: string, args: readonly unknown[]) => ({
  callData: encodeFunctionData({
    abi: DIAMOND_ABI_VIEM,
    functionName,
    args: args as unknown[],
  }),
});

describe('isExitWrite', () => {
  it('permits removing a position token approval, never giving one (#3721)', () => {
    expect(isExitWrite('approve', ['0x0000000000000000000000000000000000000000', 42n])).toBe(true);
    expect(isExitWrite('approve', [`0x${'5e'.repeat(20)}`, 42n])).toBe(false);
    expect(isExitWrite('approve', [])).toBe(false);
    expect(isExitWrite('approve', [0n, 42n])).toBe(false);
  });

  it('permits the writes that get a user out', () => {
    for (const fn of [
      'acceptTerms',
      'repayLoan',
      'startLastSale',
      'repayPartial',
      'precloseDirect',
      'claimAsBorrower',
      'claimAsLender',
      // #1209 — a past seller's interest claim.
      'claimAsSeller',
      // #3744 — an offer amount kept for the offer token's holder.
      'collectOfferRefund',
      // #2814 — the depositor's own unused extension reserve.
      'withdrawBorrowingReserve',
      // #5097 — a recovered account's money, on its way to the account's own
      // vault or its recovery address.
      'withdrawLendingBalance',
      'sweepRecovered',
      // #3808 — stopping a queued gather of one's own loan.
      'cancelGather',
      'withdrawVPFIFromVault',
      'cancelOffer',
      'addCollateral',
      // #2389 r1 — returns the borrower's own surplus collateral.
      'partialWithdrawCollateral',
      // #1219 — an operator's own capacity deposit, live or archived.
      'withdrawCapacityDeposit',
      'withdrawArchivedCapacityDeposit',
    ]) {
      expect(isExitWrite(fn, []), fn).toBe(true);
    }
  });

  it('refuses the writes that take on new exposure', () => {
    // Every one of these is reachable from a route the gate exempts so
    // the user can repay — which is exactly why the route list cannot be
    // the enforcement.
    for (const fn of [
      'createOffer',
      'createTakeoverOffer',
      'acceptOffer',
      'acceptOfferWithPermit',
      'acceptSignedOffer',
      'matchOffers',
      'setVPFIDiscountConsent',
      'offsetWithNewOffer',
      'createLoanSaleOffer',
      'modifyOffer',
      // #1219 — posting capacity is new business, unlike withdrawing it.
      'postCapacityDeposit',
      // #2814 — funding the reserve is new custody.
      'fundBorrowingReserve',
      // Buying a loan's collateral is a purchase, not a way out.
      'buyAtLastSale',
    ]) {
      expect(isExitWrite(fn, []), fn).toBe(false);
    }
  });

  it('permits the atomic handoffs that end the caller\u2019s position', () => {
    // Review round 11 P1, and a correction to this very file: both were
    // in the refusal list above, with a test pinning them there. Each
    // ends the caller's own position in one transaction against a
    // commitment somebody else already made — the lender is paid out,
    // the borrower's obligation moves to a replacement who offered to
    // take it — so the caller is left with nothing. That is an exit.
    expect(isExitWrite('sellLoanViaBuyOffer', [])).toBe(true);
    expect(isExitWrite('transferObligationViaOffer', [])).toBe(true);
  });

  it('still gates the routes that PUBLISH a standing commitment', () => {
    // The line is direct-and-atomic, not "aimed at an exit". Listing a
    // loan for sale or posting an offset offer creates a commitment of
    // the caller's own that outlives the transaction, which is new
    // business even when the intent is to leave.
    expect(isExitWrite('createLoanSaleOffer', [])).toBe(false);
    expect(isExitWrite('offsetWithNewOffer', [])).toBe(false);
  });

  it('permits the protected-account writes that free, release or protect', () => {
    // Protected account mode: each of these takes the user's own free
    // assets out, releases a payout the user already queued, or answers a
    // stolen key. A user who declined new Terms must still be able to do
    // all of them, including asking to unlock a vault they locked.
    for (const fn of [
      'withdrawFromVault',
      'escapeWithdraw',
      'disownUntracked',
      'releasePayout',
      'cancelPayout',
      'cosignPayout',
      'requestUnlock',
      'cancelSettingChange',
      'finalizeSettingChanges',
      'applyProtection',
      'lockPositionNfts',
    ]) {
      expect(isExitWrite(fn, []), fn).toBe(true);
    }
    // #3379 B2 — the vault's `protect(bytes)` carries them now: an exit only
    // when the VaultProtection call inside is one.
    const me = '0x00000000000000000000000000000000000000a1' as const;
    const other = '0x00000000000000000000000000000000000000b2' as const;
    for (const [fn, args] of [
      ['lock', [directAuth(me)]],
      ['requestUnlock', [directAuth(me)]],
      ['removeAllowlisted', [other, directAuth(me)]],
      ['cancelSetting', [4, directAuth(me)]],
      ['cancelAllowlisted', [other, directAuth(me)]],
      ['enable', [3 * 86_400, directAuth(me)]],
      ['applyChange', [2, '0x0000000000000000000000000000000000000000', directAuth(me)]],
      ['signerChange', [4, other, directAuth(me)]],
      ['replacement', [3, other, directAuth(me)]],
    ] as const) {
      expect(isExitWrite('protect', [protectionCall(fn, args)]), fn).toBe(true);
    }
  });

  it('permits every account safety setting through protect(), in both directions (#4242, PLT-071)', () => {
    // PLT-071: a wallet that is not current on the Terms is never asked for
    // them on its account's safety settings. The design ruling on #4242 reads
    // that as every setting, loosening as well as tightening: signers, payout
    // addresses, the delay, replacement, protection off, the recovery address,
    // a recovery claim and moving positions to the recovery account.
    const me = '0x00000000000000000000000000000000000000a1' as const;
    const other = '0x00000000000000000000000000000000000000b2' as const;
    for (const [fn, args] of [
      ['addAllowlisted', [other, directAuth(me)]],
      ['applyChange', [6, other, directAuth(me)]],
      ['setDelay', [86_400, directAuth(me)]],
      ['requestDisable', [directAuth(me)]],
      ['signerChange', [1, other, directAuth(me)]],
      ['signerChange', [2, me, directAuth(me)]],
      ['signerChange', [3, other, directAuth(me)]],
      ['requestPositionUnlock', [directAuth(me)]],
      ['replacement', [1, other, directAuth(me)]],
      ['replacement', [2, other, directAuth(me)]],
      ['completeReplacement', [directAuth(me)]],
    ] as const) {
      expect(isExitWrite('protect', [protectionCall(fn, args)]), `${fn}(${String(args[0])})`).toBe(true);
    }
    for (const [fn, args] of [
      ['cancelRecoveryAddress', [directAuth(me)]],
      ['clearRecoveryAddress', [other, directAuth(me)]],
      ['settleRecoveryAddress', []],
    ] as const) {
      expect(isExitWrite('protect', [recoveryCall(fn, args)]), fn).toBe(true);
    }
    // #5097 — sending the account's balance to its recovery address.
    expect(isExitWrite('protect', [protectionCall('clawback', [other, [], directAuth(me)])])).toBe(true);
  });

  it('permits ending a refill rule through ledger(), and nothing else that entry carries (#4534)', () => {
    const vault = '0x00000000000000000000000000000000000000aa';
    expect(isExitWrite('ledger', endRefillCall(vault, 7n).args)).toBe(true);
    expect(isExitWrite('ledger', [encodeFunctionData({ abi: VAULT_REFILL_ABI, functionName: 'refillRoomOf', args: [7n] })])).toBe(false);
    expect(isExitWrite('ledger', [call('cancelOffer', [1n]).callData])).toBe(false);
    expect(isExitWrite('ledger', ['0xdeadbeef'])).toBe(false);
    expect(isExitWrite('ledger', [])).toBe(false);
    expect(isExitWrite('setRefillRule', [])).toBe(false);
  });

  it('still refuses a protect() it cannot read', () => {
    expect(isExitWrite('protect', [])).toBe(false);
    expect(isExitWrite('protect', ['0xdeadbeef'])).toBe(false);
    // A Diamond call smuggled into protect() is not a safety setting.
    expect(isExitWrite('protect', [call('cancelOffer', [1n]).callData])).toBe(false);
  });

  it('never asks for the Terms on a deposit or a vault (#4242, PLT-071)', () => {
    for (const fn of [
      'getOrCreateUserVault',
      'depositToVault',
      // The wallet's own send of an NFT to its vault.
      'safeTransferFrom',
      'depositVPFIToVault',
      'depositVPFIToVaultWithPermit',
      'depositToReady',
      'setLockDelay',
    ]) {
      expect(isExitWrite(fn, []), fn).toBe(true);
    }
  });

  it('still gates opening a position (PLT-070)', () => {
    for (const fn of ['createOffer', 'acceptOffer', 'acceptSignedOffer', 'matchOffers', 'fundBorrowingReserve']) {
      expect(isExitWrite(fn, []), fn).toBe(false);
    }
  });

  it('permits a batch whose every call is an exit', () => {
    // What `ClaimAllCard` actually sends.
    const batch = [
      call('claimAsLender', [1n]),
      call('claimAsBorrower', [2n]),
      call('withdrawVPFIFromVault', [10n, `0x${'aa'.repeat(20)}`, 10n]),
    ];
    expect(isExitWrite('multicall', [batch])).toBe(true);
  });

  it('refuses a batch that smuggles a non-exit call', () => {
    // The whole reason `multicall` needs its arguments read: permitting
    // the wrapper on its name alone would permit anything anyone chose
    // to batch behind it.
    const batch = [
      call('claimAsLender', [1n]),
      call('setVPFIDiscountConsent', [true]),
    ];
    expect(isExitWrite('multicall', [batch])).toBe(false);
  });

  it('refuses a batch it cannot read', () => {
    // Unreadable is not harmless. An empty batch, a non-array, a short
    // or absent callData: each is refused rather than assumed.
    expect(isExitWrite('multicall', [[]])).toBe(false);
    expect(isExitWrite('multicall', [undefined])).toBe(false);
    expect(isExitWrite('multicall', [[{ callData: '0x' }]])).toBe(false);
    expect(isExitWrite('multicall', [[{}]])).toBe(false);
    expect(isExitWrite('multicall', [])).toBe(false);
  });

  it('permits withdrawing a keeper\u2019s authority, and only that direction', () => {
    // Review round 4 P1: a user who declines new Terms must still be
    // able to take back a third party's power over their positions.
    // Otherwise the gate protects the delegate, not the user.
    expect(isExitWrite('revokeKeeper', ['0xabc'])).toBe(true);
    expect(isExitWrite('setKeeperAccess', [false])).toBe(true);
    expect(isExitWrite('setLoanKeeperEnabled', [1n, '0xabc', false])).toBe(true);
    // ...but a GRANT is new authority and stays gated.
    expect(isExitWrite('setKeeperAccess', [true])).toBe(false);
    expect(isExitWrite('setLoanKeeperEnabled', [1n, '0xabc', true])).toBe(false);
    expect(isExitWrite('approveKeeper', ['0xabc', 7])).toBe(false);
    expect(isExitWrite('setKeeperActions', ['0xabc', 7])).toBe(false);
  });

  it('refuses a disable-only write whose flag it cannot read', () => {
    // A missing or non-boolean argument is refused rather than assumed
    // to be the harmless direction — the flag's POSITION differs per
    // function, so a wrong index would silently permit a grant.
    expect(isExitWrite('setKeeperAccess', [])).toBe(false);
    expect(isExitWrite('setKeeperAccess', ['false'])).toBe(false);
    expect(isExitWrite('setLoanKeeperEnabled', [1n, '0xabc'])).toBe(false);
  });

  it('permits withdrawing fee-deduction consent, and its cache clear', () => {
    // Review round 7 P1: the consent flag authorises AUTOMATIC
    // deductions of vaulted VPFI. Refusing its revocation leaves open
    // positions consuming the user's funds under a permission they are
    // no longer allowed to withdraw.
    expect(isExitWrite('setVPFIDiscountConsent', [false])).toBe(true);
    expect(isExitWrite('pokeMyTier', [])).toBe(true);
    // Granting it is new authority.
    expect(isExitWrite('setVPFIDiscountConsent', [true])).toBe(false);
  });

  it('permits turning a shared top-up off, never on or changing it (#4534, PLT-071)', () => {
    expect(isExitWrite('clearSharedTopUp', [1n])).toBe(true);
    expect(isExitWrite('setSharedTopUp', [1n, 1_300_000_000_000_000_000n])).toBe(false);
  });

  it('permits taking back an agreement to new loan terms, never giving or completing one (#4192)', () => {
    expect(isExitWrite('withdrawLoanChange', [1n, false])).toBe(true);
    expect(isExitWrite('agreeLoanChange', [1n, false])).toBe(false);
    expect(isExitWrite('runLoanChange', [1n])).toBe(false);
  });

  it('permits turning auto-extend limits off, never on', () => {
    // #2814 — the lender's flag is the second argument: (loanId, enabled, …).
    expect(isExitWrite('setAutoExtendLenderCaps', [1n, false, 0, 0, 0n])).toBe(true);
    expect(isExitWrite('setAutoExtendLenderCaps', [1n, true, 0, 500, 2_000_000_000n])).toBe(false);
    expect(isExitWrite('setAutoExtendLenderCaps', [false])).toBe(false);
    // #3808 — the borrower's limits are a borrowing's, and the flag is the
    // third argument: (borrowingId, loanId, enabled, …).
    expect(isExitWrite('setAutoExtendBorrowerCaps', [0n, 1n, false, 0, 0, 0n, 0n])).toBe(true);
    expect(isExitWrite('setAutoExtendBorrowerCaps', [0n, 1n, true, 0, 500, 2_000_000_000n, 0n])).toBe(false);
    // The old shape, with the flag second, is refused rather than misread.
    expect(isExitWrite('setAutoExtendBorrowerCaps', [1n, false, 0, 0, 0n])).toBe(false);
  });

  it('permits withdrawing paid-Push billing consent, and only with a zero cap', () => {
    // #2723 — the consent authorises VPFI to leave the vault per loan side;
    // withdrawing it is an exit, agreeing to pay or raising the cap is not.
    expect(isExitWrite('setNotificationFeeConsent', [0n])).toBe(true);
    expect(isExitWrite('setNotificationFeeConsent', [5n * 10n ** 17n])).toBe(false);
    // An unreadable amount is refused, never read as zero.
    expect(isExitWrite('setNotificationFeeConsent', [])).toBe(false);
    expect(isExitWrite('setNotificationFeeConsent', [0])).toBe(false);
    expect(isExitWrite('setNotificationFeeConsent', ['0'])).toBe(false);
    // Inside a batch the amount is decoded and read the same way.
    expect(isExitWrite('multicall', [[call('setNotificationFeeConsent', [0n])]])).toBe(true);
    expect(isExitWrite('multicall', [[call('setNotificationFeeConsent', [1n])]])).toBe(false);
  });

  it('reads disable-only ARGUMENTS inside a batch, not just selectors', () => {
    // Review round 7 P2: an allowlisted selector doing the opposite of
    // what earned it the allowlist. `MulticallFacet` delegatecalls it
    // either way, so a selector-only check would have permitted a GRANT
    // that is correctly refused when submitted directly.
    expect(isExitWrite('multicall', [[call('setKeeperAccess', [false])]])).toBe(true);
    expect(isExitWrite('multicall', [[call('setKeeperAccess', [true])]])).toBe(false);
    expect(
      isExitWrite('multicall', [[call('setVPFIDiscountConsent', [true])]]),
    ).toBe(false);
    // ...and one enabling call spoils an otherwise clean batch.
    expect(
      isExitWrite('multicall', [
        [call('claimAsLender', [1n]), call('setKeeperAccess', [true])],
      ]),
    ).toBe(false);
  });

  it('keeps acceptTerms on the list', () => {
    // Omitting it would make the gate unpassable — the one defect with
    // no workaround, since the remedy is itself the blocked write.
    expect(EXIT_WRITES.has('acceptTerms')).toBe(true);
  });

  it('names only writes the ABI actually has', () => {
    // A typo here fails open in the worst way: the intended write stops
    // being exempt, and nothing says so. A name resolves against the
    // generated Diamond ABI, the PositionNFT (its holder lock) or the vault.
    const names = (abi: unknown) =>
      (abi as readonly { type?: string; name?: string }[]).filter((i) => i.type === 'function').map((i) => i.name);
    const abiNames = new Set([
      ...names(DIAMOND_ABI_VIEM),
      ...names(PositionNFTABI),
      // #3379 B2 — the vault's `protect(bytes)`.
      ...names(VaipakamVaultImplementationABI),
    ]);
    for (const fn of EXIT_WRITES) {
      expect(abiNames.has(fn), fn).toBe(true);
    }
  });

  it('permits the PositionNFT holder-lock writes that protect or free the holder (#3205)', () => {
    for (const fn of ['lock', 'requestUnlock', 'cancelUnlock', 'executeUnlock', 'executeLockDelay', 'recover']) {
      expect(isExitWrite(fn, []), fn).toBe(true);
    }
    // #4242 — the lock delay is a safety setting: never asked, either way.
    expect(isExitWrite('setLockDelay', [0n])).toBe(true);
  });
});
