/**
 * #4890 — the protection-step classifier: every protection event, every
 * phase, and the role-change duplicate.
 */
import { describe, expect, it } from 'vitest';
import type { Abi, AbiEvent } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { VAULT_PROTECT_EVENTS_ABI } from './protectedAccountView';
import {
  PROTECTION_EVENTS_NOT_STEPS,
  PROTECTION_PHASES,
  PROTECTION_STEP_EVENTS,
  PROTECTION_STEP_KINDS,
  classifyProtectionStep,
  classifyProtectionSteps,
  protectionExitTerms,
  protectionStepAddresses,
  protectionStepFigure,
  protectionStepUntil,
  withoutDuplicateRoleChanges,
  type ProtectionSourceLog,
} from './protectionSteps.mjs';

const ACC = '0x00000000000000000000000000000000000000a1';
const BY = '0x00000000000000000000000000000000000000b2';
const SUB = '0x00000000000000000000000000000000000000c3';
const ZERO = '0x0000000000000000000000000000000000000000';
const OTHER = '0x00000000000000000000000000000000000000d4';
const TX = `0x${'ab'.repeat(32)}`;
const TX2 = `0x${'cd'.repeat(32)}`;
const T = 1_900_000_000n;

let li = 0;
function log(eventName: string, args: Record<string, unknown>, tx: string | null = TX): ProtectionSourceLog {
  return { eventName, args, blockNumber: 10n, logIndex: li++, transactionHash: tx };
}

/** Each protection event: its args, and the step it must give (null: none). */
const CASES: [string, Record<string, unknown>, Record<string, unknown> | null][] = [
  ['SignerAddRequested', { account: ACC, signer: SUB, readyAt: T, by: BY }, { kind: 'signerAdd', phase: 'requested', subject: SUB, effectiveAt: Number(T), by: BY }],
  ['SignerRemoveRequested', { account: ACC, signer: SUB, readyAt: T, by: BY }, { kind: 'signerRemove', phase: 'requested', subject: SUB, effectiveAt: Number(T) }],
  ['SignerChangeCancelled', { account: ACC, signer: SUB, by: BY }, { kind: 'signerChange', phase: 'cancelled', subject: SUB, by: BY, effectiveAt: null }],
  ['SignerAdded', { account: ACC, signer: SUB }, { kind: 'signerAdd', phase: 'completed', subject: SUB, by: null }],
  ['SignerRemoved', { account: ACC, signer: SUB }, { kind: 'signerRemove', phase: 'completed', subject: SUB }],
  ['AllowlistAddRequested', { account: ACC, destination: SUB, readyAt: T, by: BY }, { kind: 'allowlistAdd', phase: 'requested', subject: SUB, effectiveAt: Number(T) }],
  ['AllowlistAddCancelled', { account: ACC, destination: SUB, by: BY }, { kind: 'allowlistAdd', phase: 'cancelled', subject: SUB, by: BY }],
  ['AllowlistAdded', { account: ACC, destination: SUB }, { kind: 'allowlistAdd', phase: 'completed', subject: SUB }],
  ['AllowlistRemoved', { account: ACC, destination: SUB, by: BY }, { kind: 'allowlistRemove', phase: 'completed', subject: SUB, by: BY }],
  ['ProtectionSettingRequested', { account: ACC, action: 2, value: 86_400n, at: T, by: BY }, { kind: 'delayLower', phase: 'requested', value: '86400', effectiveAt: Number(T) }],
  ['ProtectionSettingCancelled', { account: ACC, action: 3, by: BY }, { kind: 'protectionOff', phase: 'cancelled', by: BY }],
  ['ProtectionSettingApplied', { account: ACC, action: 4, value: 0n }, { kind: 'unlock', phase: 'completed' }],
  ['ProtectionSettingRequested', { account: ACC, action: 10, value: 0n, at: T, by: BY }, { kind: 'positionUnlock', phase: 'requested', effectiveAt: Number(T), by: BY }],
  ['ProtectionSettingApplied', { account: ACC, action: 10, value: 0n }, { kind: 'positionUnlock', phase: 'completed' }],
  // Ended with nobody cancelling it: it was not applied in time.
  ['ProtectionSettingCancelled', { account: ACC, action: 4, by: ZERO }, { kind: 'unlock', phase: 'removed', by: null }],
  ['SignerChangeCancelled', { account: ACC, signer: SUB, by: ZERO }, { kind: 'signerChange', phase: 'removed', subject: SUB, by: null }],
  ['AllowlistAddCancelled', { account: ACC, destination: SUB, by: ZERO }, { kind: 'allowlistAdd', phase: 'removed', subject: SUB, by: null }],
  ['RecoveryClaimSettingCancelled', { account: ACC, at: T, by: ZERO }, { kind: 'claimSetting', phase: 'removed', by: null }],
  ['OwnLimitTightened', { account: ACC, kind: 0, number: 1n, value: 5n, by: BY }, { kind: 'ownLimit', phase: 'completed', by: BY }],
  ['OwnLimitLoosening', { account: ACC, kind: 0, number: 2n, value: 9n, from: T, platformFrom: T, by: BY }, { kind: 'ownLimit', phase: 'requested', effectiveAt: Number(T), by: BY }],
  ['OwnLimitCancelled', { account: ACC, kind: 0, number: 2n, by: BY }, { kind: 'ownLimit', phase: 'cancelled', by: BY }],
  ['TrustedAddressNamed', { account: ACC, who: SUB, number: 1n, from: T, platformFrom: T, by: BY }, { kind: 'trustedAdd', phase: 'requested', subject: SUB, effectiveAt: Number(T), by: BY }],
  ['TrustedAddressRemoved', { account: ACC, who: SUB, number: 1n, by: BY }, { kind: 'trustedRemove', phase: 'completed', subject: SUB, by: BY }],
  ['ProtectionDisabled', { account: ACC }, { kind: 'protectionOff', phase: 'completed' }],
  ['ProtectionEnabled', { account: ACC, delay: 172_800, by: BY }, { kind: 'protectionOn', phase: 'completed', value: '172800', by: BY }],
  ['VaultLocked', { account: ACC, by: BY }, { kind: 'lock', phase: 'completed', by: BY }],
  ['RecoveryAddressRequested', { account: ACC, recovery: SUB, at: T, by: BY }, { kind: 'recoveryAddress', phase: 'requested', subject: SUB, effectiveAt: Number(T) }],
  ['RecoveryAddressCancelled', { account: ACC, recovery: SUB, by: BY }, { kind: 'recoveryAddress', phase: 'cancelled', subject: SUB, by: BY }],
  ['RecoveryAddressCleared', { account: ACC, recovery: SUB, by: BY }, { kind: 'recoveryClear', phase: 'completed', subject: SUB, by: BY }],
  ['RecoveryAddressDropped', { account: ACC, recovery: SUB }, { kind: 'recoveryAddress', phase: 'removed', subject: SUB }],
  ['RecoveryAddressSet', { account: ACC, previous: OTHER, recovery: SUB }, { kind: 'recoveryAddress', phase: 'completed', subject: SUB }],
  ['RecoveryClaimSettingRequested', { account: ACC, wait: 604_800, at: T, by: BY }, { kind: 'claimSetting', phase: 'requested', value: '604800', effectiveAt: Number(T) }],
  ['RecoveryClaimSettingCancelled', { account: ACC, at: T, by: BY }, { kind: 'claimSetting', phase: 'cancelled', by: BY, effectiveAt: null }],
  ['RecoveryClaimSettingChanged', { account: ACC, allowed: true, wait: 604_800 }, { kind: 'claimSetting', phase: 'completed', value: '604800' }],
  ['RecoveryClaimRequested', { account: ACC, recovery: SUB, requestedAt: T - 10n, runnableAt: T, lapsesAt: T + 10n }, { kind: 'recoveryClaim', phase: 'requested', subject: SUB, by: SUB, effectiveAt: Number(T), until: { label: 'claimLapses', at: Number(T + 10n) } }],
  ['RecoveryClaimEnded', { account: ACC, requestedAt: T, by: BY, reason: 0, newRequestAt: T + 1n }, { kind: 'recoveryClaim', phase: 'cancelled', by: BY, reason: 0, until: { label: 'newClaimFrom', at: Number(T + 1n) } }],
  ['AccountRecovered', { account: ACC, recovery: SUB, by: BY, role: 0 }, { kind: 'clawback', phase: 'completed', subject: SUB, by: BY }],
  ['PositionMoveRequested', { account: ACC, to: SUB, readyAt: T, by: BY }, { kind: 'positionMove', phase: 'requested', subject: SUB, effectiveAt: Number(T) }],
  ['PositionMoveCancelled', { account: ACC, readyAt: T, by: BY }, { kind: 'positionMove', phase: 'cancelled', by: BY, effectiveAt: null }],
  ['PositionMoveDropped', { account: ACC, readyAt: T }, { kind: 'positionMove', phase: 'removed', effectiveAt: null }],
  ['ReplacementProposed', { account: ACC, nominee: SUB, by: BY, round: 1 }, { kind: 'replacement', phase: 'requested', subject: SUB, by: BY, effectiveAt: null }],
  ['ReplacementScheduled', { account: ACC, nominee: SUB, readyAt: T }, { kind: 'replacement', phase: 'requested', subject: SUB, effectiveAt: Number(T) }],
  ['ReplacementCancelled', { account: ACC, nominee: SUB, by: BY }, { kind: 'replacement', phase: 'cancelled', subject: SUB, by: BY }],
  ['PrimaryReplaced', { account: ACC, previousOwner: OTHER, newOwner: SUB, cooldownUntil: T }, { kind: 'replacement', phase: 'completed', subject: SUB, until: { label: 'cooldownEnds', at: Number(T) } }],
  ['ReplacementDelayRequested', { account: ACC, delay: 3_600, at: T }, { kind: 'replacementDelay', phase: 'requested', value: '3600', effectiveAt: Number(T) }],
  ['ReplacementDelayLoweringDropped', { account: ACC, delay: 3_600 }, { kind: 'replacementDelay', phase: 'removed', value: '3600' }],
  ['ReplacementDelaySet', { account: ACC, previous: 7_200, delay: 3_600 }, { kind: 'replacementDelay', phase: 'completed', value: '3600' }],
  ['ProtectionRoleChanged', { account: ACC, role: 3, oldAddr: OTHER, newAddr: SUB }, { kind: 'role', phase: 'completed', subject: SUB, other: OTHER, value: '3' }],
  ['SettingChangeRequested', { account: ACC, kind: 4, value: 0n, effectiveAt: T }, { kind: 'cosignOff', phase: 'requested', effectiveAt: Number(T), by: null }],
  ['SettingChangeCancelled', { account: ACC, kind: 4, by: BY }, { kind: 'cosignOff', phase: 'cancelled', by: BY }],
  // No wallet named: the change ended by itself (it lapsed, or a lock ended it).
  ['SettingChangeCancelled', { account: ACC, kind: 4, by: `0x${'0'.repeat(40)}` }, { kind: 'cosignOff', phase: 'removed', by: null }],
  ['SettingChangeApplied', { account: ACC, kind: 4 }, { kind: 'cosignOff', phase: 'completed' }],
  ['ReadyTopUpRequested', { account: ACC, asset: SUB, amount: 5n, liveAt: T }, { kind: 'readyTopUp', phase: 'requested', subject: SUB, value: '5', by: ACC, effectiveAt: Number(T) }],
  ['ReadyTopUpCancelled', { account: ACC, asset: SUB, amount: 5n, by: BY }, { kind: 'readyTopUp', phase: 'cancelled', subject: SUB, value: '5', by: BY }],
  // A matured top-up folded into Ready completes it; the other directions are not steps.
  ['ReadyTopUpCancelled', { account: ACC, asset: SUB, amount: 5n, by: `0x${'0'.repeat(40)}` }, { kind: 'readyTopUp', phase: 'removed', subject: SUB, by: null }],
  ['ReadyMoved', { account: ACC, asset: SUB, direction: 1, amount: 5n, at: T }, { kind: 'readyTopUp', phase: 'completed', subject: SUB, value: '5' }],
  ['ReadyIdlePeriodChangeRequested', { account: ACC, idle: 0, liveAt: T }, { kind: 'readyIdle', phase: 'requested', value: '0', effectiveAt: Number(T) }],
  ['ReadyIdlePeriodChangeCancelled', { account: ACC, idle: 0, by: BY, at: T }, { kind: 'readyIdle', phase: 'cancelled', value: '0', by: BY }],
  // Ended by a lock, a switch-off or a new wallet.
  ['ReadyIdlePeriodChangeCancelled', { account: ACC, idle: 0, by: ZERO, at: T }, { kind: 'readyIdle', phase: 'removed', value: '0', by: null }],
  ['ReadyIdlePeriodSet', { account: ACC, idle: 86_400 }, { kind: 'readyIdleSet', phase: 'completed', value: '86400' }],
  ['ExitInstructionChangeQueued', { borrowingId: 7n, owner: ACC, setBy: BY, settings: { form: 2, actInFastMarket: true, toleranceBps: 150, levelHf: 1100000000000000000n, targetHf: 1250000000000000000n }, effectiveAt: T, settingsVersion: 2n }, { kind: 'exitLoosen', phase: 'requested', value: '7', by: BY, effectiveAt: Number(T), exit: { form: 2, actInFastMarket: true, toleranceBps: 150, levelHf: '1100000000000000000', targetHf: '1250000000000000000' } }],
  ['ExitInstructionChangeCancelled', { borrowingId: 7n, owner: ACC, by: BY, settingsVersion: 2n }, { kind: 'exitLoosen', phase: 'cancelled', value: '7', by: BY }],
  ['ExitInstructionChangeApplied', { borrowingId: 7n, owner: ACC, settings: { form: 2, actInFastMarket: true, toleranceBps: 150, levelHf: 1100000000000000000n, targetHf: 1250000000000000000n }, settingsVersion: 2n }, { kind: 'exitLoosen', phase: 'completed', value: '7', exit: { form: 2, actInFastMarket: true, toleranceBps: 150, levelHf: '1100000000000000000', targetHf: '1250000000000000000' } }],
  ['PayoutQueued', { account: ACC, id: 3n, asset: OTHER, kind: 0, tokenId: 0n, amount: 9n, recipient: SUB, releaseAt: T }, { kind: 'payout', phase: 'requested', subject: SUB, value: '3', effectiveAt: Number(T), payout: { asset: OTHER.toLowerCase(), assetKind: 0, tokenId: '0', amount: '9', delivered: null, remaining: null } }],
  ['PayoutCancelled', { account: ACC, id: 3n, by: BY }, { kind: 'payout', phase: 'cancelled', value: '3', by: BY }],
  ['PayoutReleased', { account: ACC, id: 3n, asset: OTHER, amount: 9n, delivered: 8n, recipient: SUB }, { kind: 'payout', phase: 'completed', subject: SUB, value: '3', payout: { asset: OTHER.toLowerCase(), assetKind: null, tokenId: null, amount: '9', delivered: '8', remaining: null } }],
  ['PayoutPartlyReleased', { account: ACC, id: 3n, asset: OTHER, amount: 4n, delivered: 4n, remaining: 5n, recipient: SUB }, { kind: 'payoutPart', phase: 'completed', subject: SUB, value: '3', payout: { asset: OTHER.toLowerCase(), assetKind: null, tokenId: null, amount: '4', delivered: '4', remaining: '5' } }],
  ['BorrowingGatherQueued', { borrowingId: 2n, loanId: 41n, setBy: BY, effectiveAt: T }, { kind: 'gather', phase: 'requested', account: null, value: '2', ref: '41', by: BY, effectiveAt: Number(T) }],
  ['BorrowingGatherCancelled', { borrowingId: 2n, loanId: 41n, by: BY }, { kind: 'gather', phase: 'cancelled', account: null, value: '2', ref: '41', by: BY }],
  ['VaultRiskTierSet', { vault: ACC, level: 2, previousLevel: 1, usableFrom: T }, { kind: 'riskTier', phase: 'requested', value: '2', effectiveAt: Number(T) }],
  ['IlliquidPairConsentSet', { vault: ACC, pairKey: `0x${'00'.repeat(32)}`, consent: true, lendAsset: SUB, collAsset: OTHER, usableFrom: T }, { kind: 'pairConsent', phase: 'requested', subject: SUB, other: OTHER, effectiveAt: Number(T) }],
];

describe('classifyProtectionStep', () => {
  it('reads every listed event, and names every other vault event as not a step', () => {
    expect(new Set(CASES.map((c) => c[0]))).toEqual(new Set(PROTECTION_STEP_EVENTS));
    const vaultEvents = (VAULT_PROTECT_EVENTS_ABI as readonly AbiEvent[]).map((e) => e.name);
    for (const name of vaultEvents) {
      expect(PROTECTION_STEP_EVENTS.includes(name) || name in PROTECTION_EVENTS_NOT_STEPS, name).toBe(true);
    }
  });

  it('lists only events the contracts emit, with the argument names it reads', () => {
    const known = new Map<string, Set<string>>();
    for (const abi of [VAULT_PROTECT_EVENTS_ABI, DIAMOND_ABI_VIEM as Abi]) {
      for (const i of abi) if (i.type === 'event') known.set(i.name, new Set(i.inputs.map((p) => p.name ?? '')));
    }
    for (const [name, args] of CASES) {
      const inputs = known.get(name);
      expect(inputs, name).toBeDefined();
      for (const k of Object.keys(args)) expect(inputs!.has(k), `${name}.${k}`).toBe(true);
    }
  });

  it.each(CASES)('%s', (name, args, want) => {
    const step = classifyProtectionStep(log(name, args));
    if (want === null) return expect(step).toBeNull();
    expect(step).not.toBeNull();
    expect(step).toMatchObject({ account: 'account' in want ? want.account : ACC, tx: TX, eventName: name, ...want });
    expect(PROTECTION_STEP_KINDS).toContain(step!.kind);
  });

  it('a payout states what it moves; a cancel names no figure (#4890)', () => {
    const cancel = classifyProtectionStep(log('PayoutCancelled', { account: ACC, id: 3n, by: BY }));
    expect(cancel).not.toBeNull();
    expect('payout' in cancel!).toBe(false);
    const nft = classifyProtectionStep(log('PayoutQueued', { account: ACC, id: 4n, asset: OTHER, kind: 1, tokenId: 77n, amount: 1n, recipient: SUB, releaseAt: T }));
    expect(nft?.payout).toEqual({ asset: OTHER.toLowerCase(), assetKind: 1, tokenId: '77', amount: '1', delivered: null, remaining: null });
    // Another step carries no payout.
    expect('payout' in classifyProtectionStep(log('ReadyIdlePeriodSet', { account: ACC, idle: 60 }))!).toBe(false);
  });

  it('covers every phase', () => {
    const phases = new Set(CASES.flatMap(([n, a]) => classifyProtectionStep(log(n, a))?.phase ?? []));
    phases.add(classifyProtectionSteps([
      log('ProtectionRoleChanged', { account: ACC, role: 2, oldAddr: OTHER, newAddr: SUB }),
      log('ReplacementProposed', { account: ACC, nominee: SUB, by: BY, round: 2 }),
    ])[0]!.step.phase);
    expect(phases).toEqual(new Set(PROTECTION_PHASES));
  });

  it('tells each setting action apart, and reports none it does not know', () => {
    const req = (action: number) => classifyProtectionStep(log('ProtectionSettingRequested', { account: ACC, action, value: 0n, at: T, by: BY }));
    expect(req(3)?.kind).toBe('protectionOff');
    expect(req(4)?.kind).toBe('unlock');
    expect(req(1)).toBeNull();
    expect(classifyProtectionStep(log('ProtectionSettingCancelled', { account: ACC, action: 2, by: BY }))?.kind).toBe('delayLower');
    expect(classifyProtectionStep(log('ProtectionSettingCancelled', { account: ACC, action: 9, by: BY }))).toBeNull();
    // A delay applied may be a raise or a lowering: it states the delay set.
    expect(classifyProtectionStep(log('ProtectionSettingApplied', { account: ACC, action: 2, value: 600n }))).toMatchObject({ kind: 'delaySet', value: '600' });
    expect(classifyProtectionStep(log('ProtectionSettingApplied', { account: ACC, action: 3, value: 0n }))).toBeNull();
    for (const e of ['SettingChangeRequested', 'SettingChangeCancelled', 'SettingChangeApplied']) {
      expect(classifyProtectionStep(log(e, { account: ACC, kind: 1, value: 0n, effectiveAt: T, by: BY }))).toBeNull();
    }
  });

  it('tells a claim a key ended from one another step dropped', () => {
    const ended = (reason: number) => classifyProtectionStep(log('RecoveryClaimEnded', { account: ACC, requestedAt: T, by: BY, reason, newRequestAt: T }))?.phase;
    expect([0, 1, 2].map(ended)).toEqual(['cancelled', 'cancelled', 'cancelled']);
    expect([3, 4, 5, 6, 7].map(ended)).toEqual(['removed', 'removed', 'removed', 'removed', 'removed']);
  });

  it('tells the recovery address\'s claim from a direct clawback by who triggered it', () => {
    const recovered = (role: unknown) => classifyProtectionStep(log('AccountRecovered', { account: ACC, recovery: SUB, by: BY, role }));
    // TRIGGER_OWNER 0 and TRIGGER_SIGNER 1 claw back directly; no claim was made.
    expect(recovered(0)).toMatchObject({ kind: 'clawback', phase: 'completed', subject: SUB, by: BY });
    expect(recovered(1)).toMatchObject({ kind: 'clawback', phase: 'completed' });
    // TRIGGER_RECOVERY_CLAIM 3: the recovery address ran its matured claim.
    expect(recovered(3)).toMatchObject({ kind: 'recoveryClaim', phase: 'completed', subject: SUB, by: BY });
    // An unreadable trigger names no step rather than guessing one.
    expect(recovered('x')).toBeNull();
  });

  it('reads the claim setting and pair consent switched off', () => {
    expect(classifyProtectionStep(log('RecoveryClaimSettingChanged', { account: ACC, allowed: false, wait: 0 }))).toMatchObject({ kind: 'claimSettingOff', phase: 'completed' });
    expect(
      classifyProtectionStep(log('IlliquidPairConsentSet', { vault: ACC, pairKey: '0x', consent: false, lendAsset: SUB, collAsset: OTHER, usableFrom: 0n })),
    ).toMatchObject({ kind: 'pairConsentOff', phase: 'completed', subject: SUB, other: OTHER, effectiveAt: null });
  });

  it('reports only a raise of the asset access level', () => {
    expect(classifyProtectionStep(log('VaultRiskTierSet', { vault: ACC, level: 1, previousLevel: 2, usableFrom: T }))).toBeNull();
    expect(classifyProtectionStep(log('VaultRiskTierSet', { vault: ACC, level: 2, previousLevel: 2, usableFrom: T }))).toBeNull();
  });

  it('reads a requested step whose time the block already reached as completed', () => {
    const raise = log('VaultRiskTierSet', { vault: ACC, level: 3, previousLevel: 0, usableFrom: T });
    expect(classifyProtectionStep(raise, Number(T))).toMatchObject({ phase: 'completed', effectiveAt: null });
    expect(classifyProtectionStep(raise, Number(T) - 1)).toMatchObject({ phase: 'requested', effectiveAt: Number(T) });
  });

  it('states no time it cannot read, and no transaction it was not given', () => {
    const step = classifyProtectionStep(log('SignerAddRequested', { account: ACC, signer: SUB, readyAt: 0n, by: BY }, null));
    expect(step).toMatchObject({ phase: 'requested', effectiveAt: null, tx: null });
    expect(classifyProtectionStep(log('SignerAdded', { account: 'not an address', signer: SUB }))?.account).toBeNull();
    expect(classifyProtectionStep(log('Transfer', { from: ACC }))).toBeNull();
  });
});

describe('protectionStepFigure (#4890)', () => {
  it('reads every span kind as seconds, labelled as what it is', () => {
    expect(protectionStepFigure({ kind: 'delayLower', value: '60' })).toEqual({ kind: 'span', label: 'delay', seconds: 60 });
    expect(protectionStepFigure({ kind: 'protectionOn', value: '0' })).toEqual({ kind: 'span', label: 'delay', seconds: 0 });
    expect(protectionStepFigure({ kind: 'claimSetting', value: '86400' })).toEqual({ kind: 'span', label: 'claimWait', seconds: 86_400 });
    expect(protectionStepFigure({ kind: 'readyIdleSet', value: '3600' })).toEqual({ kind: 'span', label: 'idle', seconds: 3_600 });
  });

  it('gives 0 its own meaning where it is not a span: no expiry, and an unset replacement delay', () => {
    expect(protectionStepFigure({ kind: 'readyIdle', value: '0' })).toEqual({ kind: 'noExpiry' });
    expect(protectionStepFigure({ kind: 'replacementDelay', value: '0' })).toEqual({ kind: 'payoutDelayApplies' });
    expect(protectionStepFigure({ kind: 'replacementDelay', value: '7200' })).toEqual({ kind: 'span', label: 'delay', seconds: 7_200 });
  });

  it('reads an amount of its token, a borrowing and a payout; nothing else, and no non-decimal', () => {
    expect(protectionStepFigure({ kind: 'readyTopUp', value: '5', subject: ACC })).toEqual({ kind: 'amount', raw: '5', asset: ACC });
    expect(protectionStepFigure({ kind: 'readyTopUp', value: '5', subject: null })).toBeNull();
    expect(protectionStepFigure({ kind: 'exitLoosen', value: '3' })).toEqual({ kind: 'borrowing', id: '3' });
    expect(protectionStepFigure({ kind: 'payoutPart', value: '9' })).toEqual({ kind: 'payout', id: '9' });
    expect(protectionStepFigure({ kind: 'signerAdd', value: '1' })).toBeNull();
    expect(protectionStepFigure({ kind: 'delaySet', value: '01' })).toBeNull();
    expect(protectionStepFigure({ kind: 'delaySet', value: '1e3' })).toBeNull();
    expect(protectionStepFigure({ kind: 'delaySet', value: null })).toBeNull();
  });
});

describe('protectionStepFigure: every figure the classifier carries (#4890)', () => {
  it('reads a gather, a risk level and a role', () => {
    expect(protectionStepFigure({ kind: 'gather', value: '2', ref: '7' })).toEqual({ kind: 'gather', borrowing: '2', loan: '7' });
    expect(protectionStepFigure({ kind: 'gather', value: '2' })).toEqual({ kind: 'gather', borrowing: '2', loan: null });
    expect(protectionStepFigure({ kind: 'riskTier', value: '3' })).toEqual({ kind: 'riskLevel', level: 3 });
    expect(protectionStepFigure({ kind: 'role', value: '1' })).toEqual({ kind: 'role', role: 'signer', code: 1 });
    // Role 2 is the owner replacement's nominee, never the recovery address (role 3).
    expect(protectionStepFigure({ kind: 'role', value: '2' })).toEqual({ kind: 'role', role: 'ownerNominee', code: 2 });
    expect(protectionStepFigure({ kind: 'role', value: '9' })).toEqual({ kind: 'role', role: null, code: 9 });
  });

  it('every value the classifier writes is read by the figure rule', () => {
    for (const [eventName, args, expected] of CASES) {
      const step = classifyProtectionStep(log(eventName, args));
      if (step === null || step.value === null) continue;
      expect(protectionStepFigure(step), `${eventName} -> ${(expected as { kind: string }).kind}`).not.toBeNull();
    }
  });
});

describe('protectionExitTerms (#4890)', () => {
  it('states the form, the levels, the tolerance and the fast-market switch', () => {
    expect(protectionExitTerms({ form: 2, levelHf: '1100000000000000000', targetHf: '1250000000000000000', toleranceBps: 150, actInFastMarket: true })).toEqual({
      form: 'reduce', formCode: 2, levelHf: '1.1', targetHf: '1.25', tolerancePercent: '1.5', fastMarket: true,
    });
    expect(protectionExitTerms({ form: 1, levelHf: '1000000000000000000', targetHf: '0', toleranceBps: 50, actInFastMarket: false })).toEqual({
      form: 'close', formCode: 1, levelHf: '1', targetHf: null, tolerancePercent: '0.5', fastMarket: false,
    });
    expect(protectionExitTerms({ form: 9, levelHf: null, targetHf: null, toleranceBps: null, actInFastMarket: null })).toEqual({
      form: null, formCode: 9, levelHf: null, targetHf: null, tolerancePercent: null, fastMarket: null,
    });
    expect(protectionExitTerms(null)).toBeNull();
  });
});

describe('protectionStepAddresses (#4890)', () => {
  it('names each address a step carries with what it is', () => {
    expect(protectionStepAddresses({ kind: 'pairConsentOff', subject: SUB, other: OTHER })).toEqual([
      { role: 'lendAsset', address: SUB },
      { role: 'collateralAsset', address: OTHER },
    ]);
    expect(protectionStepAddresses({ kind: 'role', subject: SUB, other: null })).toEqual([{ role: 'newHolder', address: SUB }]);
    expect(protectionStepAddresses({ kind: 'signerAdd', subject: SUB })).toEqual([{ role: 'address', address: SUB }]);
    expect(protectionStepAddresses({ kind: 'readyTopUp', subject: SUB })).toEqual([]);
  });

  it('every address the classifier writes is read by the address rule', () => {
    for (const [eventName, args] of CASES) {
      const step = classifyProtectionStep(log(eventName, args));
      if (step === null) continue;
      const named = protectionStepAddresses(step).map((a) => a.address);
      if (step.other !== null) expect(named, eventName).toContain(step.other);
      if (step.subject !== null && step.kind !== 'readyTopUp') expect(named, eventName).toContain(step.subject);
    }
  });
});

describe('the role-change duplicate', () => {
  it('drops a role change beside a specific step of the same account and transaction', () => {
    const logs = [
      log('RecoveryAddressCancelled', { account: ACC, recovery: SUB, by: BY }),
      log('ProtectionRoleChanged', { account: ACC, role: 3, oldAddr: SUB, newAddr: OTHER }),
    ];
    const steps = classifyProtectionSteps(logs);
    expect(steps.map((s) => s.step.kind)).toEqual(['recoveryAddress']);
  });

  it('keeps a role change alone, in another transaction, or of another account', () => {
    const role = (acc: string, tx: string | null) => log('ProtectionRoleChanged', { account: acc, role: 1, oldAddr: SUB, newAddr: '0x0000000000000000000000000000000000000000' }, tx);
    const logs = [
      log('SignerRemoved', { account: ACC, signer: SUB }, TX),
      role(ACC, TX2),
      role(OTHER, TX),
      role(ACC, null),
    ];
    expect(withoutDuplicateRoleChanges(logs).logs).toHaveLength(4);
  });

  it('says a switch-off once: the Diamond restatement beside the vault event is dropped, alone it stands (#4890)', () => {
    const applied = (tx: string | null) => log('ProtectionApplied', { account: ACC, enabled: false, locked: false, retired: false, delaySeconds: 0 }, tx);
    const both = withoutDuplicateRoleChanges([log('ProtectionDisabled', { account: ACC }, TX), applied(TX)]).logs;
    expect(both.map((l) => l.eventName)).toEqual(['ProtectionDisabled']);
    expect(withoutDuplicateRoleChanges([applied(TX)]).logs).toHaveLength(1);
    expect(withoutDuplicateRoleChanges([log('ProtectionDisabled', { account: ACC }, TX), applied(TX2)]).logs).toHaveLength(2);
  });

  it('reads only a folded top-up from a Ready move (#4890)', () => {
    for (const direction of [0, 2, 3]) {
      expect(classifyProtectionStep(log('ReadyMoved', { account: ACC, asset: SUB, direction, amount: 5n, at: T }))).toBeNull();
    }
  });

  it('marks a proposal that replaced a waiting one', () => {
    const first = classifyProtectionSteps([
      log('ProtectionRoleChanged', { account: ACC, role: 2, oldAddr: '0x0000000000000000000000000000000000000000', newAddr: SUB }),
      log('ReplacementProposed', { account: ACC, nominee: SUB, by: BY, round: 1 }),
    ]);
    expect(first.map((s) => [s.step.kind, s.step.phase])).toEqual([['replacement', 'requested']]);
    const again = classifyProtectionSteps([
      log('ProtectionRoleChanged', { account: ACC, role: 2, oldAddr: OTHER, newAddr: SUB }, TX2),
      log('ReplacementProposed', { account: ACC, nominee: SUB, by: BY, round: 2 }, TX2),
      log('ReplacementScheduled', { account: ACC, nominee: SUB, readyAt: T }, TX2),
    ]);
    expect(again.map((s) => [s.step.kind, s.step.phase])).toEqual([
      ['replacement', 'replaced'],
      ['replacement', 'requested'],
    ]);
  });
});

describe('#4890 protectionStepUntil', () => {
  it('reads a known label and a time, and nothing else', () => {
    expect(protectionStepUntil({ label: 'claimLapses', at: 2_000 })).toEqual({ label: 'claimLapses', at: 2_000 });
    expect(protectionStepUntil({ label: 'later', at: 2_000 })).toBeNull();
    expect(protectionStepUntil({ label: 'cooldownEnds', at: 0 })).toBeNull();
    expect(protectionStepUntil({ label: 'cooldownEnds', at: '2000' })).toBeNull();
    expect(protectionStepUntil(null)).toBeNull();
  });

  it('a recovery claim keeps its lapse even once it is runnable at the block', () => {
    const step = classifyProtectionStep(
      log('RecoveryClaimRequested', { account: ACC, recovery: SUB, requestedAt: T - 10n, runnableAt: T, lapsesAt: T + 10n }),
      Number(T),
    );
    expect(step?.until).toEqual({ label: 'claimLapses', at: Number(T + 10n) });
  });

  it('carries no later time where the event has none', () => {
    const step = classifyProtectionStep(log('PrimaryReplaced', { account: ACC, previousOwner: OTHER, newOwner: SUB, cooldownUntil: 0n }));
    expect(step?.until).toBeUndefined();
  });
});
