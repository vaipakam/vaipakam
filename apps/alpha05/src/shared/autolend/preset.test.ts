import { describe, expect, it } from 'vitest';
import { NO_RISES } from '../fees/waitingRises';
import { decodeFunctionData, encodeEventTopics, encodeAbiParameters, type Abi, type Log } from 'viem';
import { LendingBalanceFacetABI } from '@vaipakam/contracts/abis';
import { autoLendDraft, INTENT, setupCall, setupSteps, type ParsedAutoLend } from './autoLend';
import { NO_RENEWAL } from './renewal';
import { lendConsentForm } from './consentForm';
import { autoLendReceipt, openEndedSections, type AutoLendReview } from './autoLendReview';
import { copyEntry } from '../copy/useCopy';
import {
  INSTANT,
  PRESELECTED,
  availabilityFromProbe,
  changeEffective,
  anyInstant,
  effectivePreset,
  openingPreset,
  parseRemembered,
  presetLogs,
  presetSteps,
  relendPreselected,
  relendState,
} from './preset';

type Hex = `0x${string}`;
const USDC = '0x1111111111111111111111111111111111111111' as Hex;
const WETH = '0x2222222222222222222222222222222222222222' as Hex;
const ME = '0x3333333333333333333333333333333333333333' as Hex;
const DIAMOND = '0x4444444444444444444444444444444444444444' as Hex;
const BALANCE = LendingBalanceFacetABI as Abi;

const ready = relendState(false, { on: true, chosen: false });

describe('relendState (#3761 §3.2, #3934 K3)', () => {
  it('is ready wherever the asset and the slot setting read, whatever the setting says', () => {
    expect(ready).toEqual({ kind: 'ready', on: true, chosen: false });
    expect(relendState(false, { on: false, chosen: true })).toEqual({ kind: 'ready', on: false, chosen: true });
  });
  it('is pre-selected only where the platform keeper runs the roll step (#3763 rule 7)', () => {
    expect(relendPreselected(ready, 'running')).toBe(true);
    expect(relendPreselected(ready, 'not-running')).toBe(false);
    expect(relendPreselected(ready, 'unknown')).toBe(false);
  });
  it('is never offered for the platform token, and unknown when anything is unread', () => {
    expect(relendState(true, { on: true, chosen: false })).toEqual({ kind: 'vpfi' });
    expect(relendState(true, null)).toEqual({ kind: 'vpfi' });
    expect(relendState(null, { on: true, chosen: false })).toEqual({ kind: 'unknown' });
    expect(relendState(false, null)).toEqual({ kind: 'unknown' });
    expect(relendPreselected({ kind: 'unknown' }, 'running')).toBe(false);
  });
});

describe('openingPreset', () => {
  it('opens on every choice pre-selected', () => {
    expect(openingPreset(null, null)).toEqual(PRESELECTED);
  });
  it('opens on the remembered choices', () => {
    const remembered = { ...PRESELECTED, takeover: false };
    expect(openingPreset(remembered, null)).toEqual(remembered);
  });
  it('opens on re-lending only where the keeper runs the roll step, and never where it cannot be set', () => {
    expect(openingPreset(null, ready, 'running').relend).toBe(true);
    expect(openingPreset(null, ready, 'not-running').relend).toBe(false);
    expect(openingPreset(null, ready, 'unknown').relend).toBe(false);
    expect(openingPreset(null, { kind: 'vpfi' }, 'running').relend).toBe(false);
    expect(openingPreset(null, { kind: 'unknown' }, 'running').relend).toBe(false);
  });
  it('never opens on renewal until renewal is built (#3763)', () => {
    expect(PRESELECTED.renewal).toBe(false);
    expect(openingPreset({ ...PRESELECTED, renewal: true }, null).renewal).toBe(false);
  });
});

describe('effectivePreset (#3761 §3.1)', () => {
  it('carries every choice where the market takes the pair, and states the re-lend choice', () => {
    const e = effectivePreset(PRESELECTED, ready, 'available');
    expect(e).toMatchObject({ fills: true, renewal: false, takeover: true, relend: 'on', relendStep: true });
    // Renewal is never sent until it is built, whatever was chosen.
    expect(effectivePreset({ ...PRESELECTED, renewal: true }, ready, 'available').renewal).toBe(false);
  });

  it('sends no instant-market consent over a record kept to the services the lender allowed (#4100)', () => {
    const e = effectivePreset(PRESELECTED, ready, 'available', true);
    expect(e).toMatchObject({ fills: false, renewal: false, takeover: false });
    expect(anyInstant(e)).toBe(false);
  });

  it('switches the instant-market consents off with interest by time, and restores them with it', () => {
    const off = effectivePreset({ ...PRESELECTED, proRata: false }, ready, 'available');
    expect(off).toMatchObject({ fills: false, renewal: false, takeover: false, relend: 'on' });
    expect(effectivePreset({ ...PRESELECTED, renewal: false }, ready, 'available')).toMatchObject({ fills: true, renewal: false, takeover: true });
  });

  it('sets no instant consent where the market is off, the pair is not eligible, or it is not known', () => {
    for (const a of ['market-off', 'pair-not-eligible', 'unknown'] as const)
      expect(effectivePreset(PRESELECTED, ready, a)).toMatchObject({ fills: false, renewal: false, takeover: false });
  });

  it('states "off" explicitly when switched off, and sends nothing where it cannot be set', () => {
    expect(effectivePreset({ ...PRESELECTED, relend: false }, ready, 'available')).toMatchObject({ relend: 'off', relendStep: true });
    expect(effectivePreset(PRESELECTED, { kind: 'vpfi' }, 'available')).toMatchObject({ relend: 'vpfi', relendStep: false });
    expect(effectivePreset(PRESELECTED, { kind: 'unknown' }, 'available')).toMatchObject({ relend: 'unknown', relendStep: false });
  });
});

describe('changeEffective (#3761 §3.4)', () => {
  const rec = { fills: true, renewal: false, takeover: true, setAt: 1n };
  it('sends the consents the slot had again with the new terms, and leaves the re-lend setting as it is', () => {
    expect(changeEffective(rec, true, 'available', { kind: 'ready', on: false, chosen: true }, true)).toEqual({
      effective: { proRata: true, fills: true, renewal: false, takeover: true, relend: 'off', relendStep: false },
      cleared: false,
    });
  });
  it('follows the new end date where the owner never chose the setting', () => {
    const unset = { kind: 'ready', on: true, chosen: false } as const;
    expect(changeEffective(rec, true, 'available', unset, true).effective.relend).toBe('on');
    expect(changeEffective(rec, true, 'available', unset, false).effective.relend).toBe('off');
  });
  it('states them cleared where the new terms cannot carry them', () => {
    expect(changeEffective(rec, false, 'available', { kind: 'unknown' }, true).cleared).toBe(true);
    expect(changeEffective(rec, true, 'market-off', { kind: 'unknown' }, true).cleared).toBe(true);
    expect(changeEffective({ ...rec, fills: false, takeover: false }, true, 'available', { kind: 'unknown' }, true).cleared).toBe(false);
  });
});

describe('availabilityFromProbe', () => {
  it('names the two cases and reads anything else as not known', () => {
    expect(availabilityFromProbe({ kind: 'reverted', name: 'InstantMarketDisabled' })).toBe('market-off');
    expect(availabilityFromProbe({ kind: 'reverted', name: 'InstantPairNotEligible' })).toBe('pair-not-eligible');
    expect(availabilityFromProbe({ kind: 'reverted', name: 'InstantSlotInactive' })).toBe('available');
    expect(availabilityFromProbe({ kind: 'reverted', name: 'SanctionedAddress' })).toBe('unknown');
    expect(availabilityFromProbe({ kind: 'reverted', name: null })).toBe('unknown');
    expect(availabilityFromProbe({ kind: 'unreadable' })).toBe('unknown');
  });
});

const parsed: ParsedAutoLend = {
  fund: 1000n,
  maxExposure: null,
  minRateBps: 500n,
  maxInitLtvBps: 6000,
  maxDurationDays: 30,
  minFill: null,
  lendUntilDate: null,
  acceptsProRata: true,
  renewal: NO_RENEWAL,
};
/** A signed LendingBalance commitment, as the send carries it. */
const PROOF = { proof: 1, nonce: 7n, deadline: 99n, sig: '0x12' as Hex };

describe('the one batch (#3761 §3.4)', () => {
  const draft = autoLendDraft(USDC, WETH, parsed, false, 0, PRESELECTED);
  const e = effectivePreset(PRESELECTED, ready, 'available');

  it('sets the terms, adds the money, then the consents and the re-lend setting, every step required', () => {
    const names = setupSteps(draft, 100n, true, 99n, null, e, PROOF).map((s) => s.functionName);
    expect(names).toEqual(['setLenderIntent', 'addLendingBalance', 'setInstantSlot', 'setRelendReturns']);
    const call = setupCall(draft, 100n, 99n, null, false, e, PROOF);
    expect(call.functionName).toBe('multicall');
    const calls = (call.args as unknown as [{ callData: Hex; allowFailure: boolean }[]])[0];
    expect(calls.every((c) => c.allowFailure === false)).toBe(true);
    const instant = decodeFunctionData({ abi: INSTANT, data: calls[2]!.callData });
    expect(instant.args).toEqual([USDC, WETH, 0, true, false, true, true, 99n]);
    const relend = decodeFunctionData({ abi: BALANCE, data: calls[3]!.callData });
    expect(relend.args).toEqual([USDC, WETH, 0, true]);
  });

  it('dry-runs everything but the funding while the approval does not cover it', () => {
    const call = setupCall(draft, 100n, 99n, null, true, e);
    const calls = (call.args as unknown as [{ callData: Hex }[]])[0];
    const abi = [...INTENT, ...INSTANT, ...BALANCE];
    const names = calls.map((c) => decodeFunctionData({ abi, data: c.callData }).functionName);
    expect(names).toEqual(['setLenderIntent', 'setInstantSlot', 'setRelendReturns']);
    expect(names).not.toContain('addLendingBalance');
    expect(calls).toHaveLength(3);
  });

  it('states re-lending off explicitly, and adds nothing for choices that cannot be set', () => {
    const off = effectivePreset({ ...PRESELECTED, relend: false, proRata: false }, ready, 'available');
    const steps = presetSteps(off, USDC, WETH, 0, 99n);
    expect(steps.map((x) => x.functionName)).toEqual(['setRelendReturns']);
    expect(steps[0]!.args).toEqual([USDC, WETH, 0, false]);
    const none = effectivePreset({ ...PRESELECTED, proRata: false }, { kind: 'vpfi' }, 'available');
    expect(presetSteps(none, USDC, WETH, 0, 99n)).toEqual([]);
  });
});

describe('the setup review: the signed renewal limit beside the re-lend setting (#4944)', () => {
  const copy = { text: (k: string) => k, format: (k: string) => k } as never;
  const review = (renewal: ParsedAutoLend['renewal'], relend: boolean) => {
    const preset = { ...PRESELECTED, relend };
    return autoLendReceipt(
      {
        draft: autoLendDraft(USDC, WETH, { ...parsed, renewal }, false, 0, preset),
        identity: 'x', readAt: 0, handover: true, rates: [], base: null, minFill: 1n, blocks: [], approvalSteps: 0, posture: 'open', risk: null,
        roll: relend ? 'allowed' : 'not-allowed', ltvCap: null, calm: null, rises: NO_RISES, instantRecord: null, instantCleared: false, verdict: { kind: 'ok' },
        preset: { relend: ready, instant: 'available', roll: 'running' },
        effective: effectivePreset(preset, ready, 'available'),
        facts: { chainNow: 0n, minTermsAgeSec: 0n, unlent: 0n, lent: 0n, vaultSpendable: 0n, priority: false },
      } as unknown as AutoLendReview,
      null,
      copy,
      'running' as never,
    );
  };
  const value = (r: ReturnType<typeof review>, label: string) => r.rows.find((x) => x.label === label)?.value;

  it('states a limit of 0 beside re-lending on, with the note that the vault applies the limit', () => {
    const r = review(NO_RENEWAL, true);
    expect(value(r, 'autoLend.rowRenewCeiling')).toEqual({ kind: 'text', text: 'autoLend.renewNone' });
    expect(value(r, 'autoLend.rowRelend')).toEqual({ kind: 'text', text: 'autoLend.relendOn' });
    expect(r.consequences).toContain('autoLend.loseRenewalTerms');
  });
  it('states a limit above 0 as its amount, with the same note, whatever the re-lend setting', () => {
    for (const relend of [true, false]) {
      const r = review({ ceiling: 5000n, interest: false, until: 99n }, relend);
      expect(value(r, 'autoLend.rowRenewCeiling')).toEqual({ kind: 'amount', asset: USDC, amount: 5000n });
      expect(value(r, 'autoLend.rowRelend')).toEqual({ kind: 'text', text: relend ? 'autoLend.relendOn' : 'autoLend.relendOff' });
      expect(r.consequences).toContain('autoLend.loseRenewalTerms');
    }
  });
});

describe('presetLogs', () => {
  it('reads the consents and the re-lend setting from the batch logs', () => {
    const log = (abi: Abi, eventName: string, args: Record<string, unknown>, data: Hex): Log =>
      ({ address: DIAMOND, topics: encodeEventTopics({ abi, eventName, args } as never), data }) as unknown as Log;
    const logs = [
      log(
        INSTANT,
        'InstantSlotSet',
        { owner: ME, lendingAsset: USDC, collateralAsset: WETH },
        encodeAbiParameters([{ type: 'uint8' }, { type: 'bool' }, { type: 'bool' }, { type: 'bool' }], [0, true, false, true]),
      ),
      log(BALANCE, 'RelendReturnsSet', { owner: ME, lendingAsset: USDC, collateralAsset: WETH }, encodeAbiParameters([{ type: 'uint8' }, { type: 'bool' }], [0, true])),
    ];
    expect(presetLogs(logs, DIAMOND, ME, USDC, WETH, 0)).toEqual({ instant: { fills: true, renewal: false, takeover: true }, relend: true });
    // Another slot's setting is not this one's.
    expect(presetLogs(logs, DIAMOND, ME, USDC, WETH, 1).relend).toBeNull();
  });
});

describe('remembered choice and the consent form', () => {
  it('reads back only a well-formed choice', () => {
    expect(parseRemembered(JSON.stringify({ runs: 'once', preset: PRESELECTED }))).toEqual({ runs: 'once', preset: PRESELECTED });
    expect(parseRemembered('{"runs":"sometimes"}')).toBeNull();
    expect(parseRemembered('not json')).toBeNull();
    expect(parseRemembered(null)).toBeNull();
  });
  it('opens pre-selected unless the deployment asks for the choose-one form', () => {
    expect(lendConsentForm(undefined)).toBe('preselected');
    expect(lendConsentForm('choose')).toBe('choose');
    expect(lendConsentForm('other')).toBe('preselected');
  });
});

describe('openEndedSections (#3763 §3.6)', () => {
  const copy = { text: (k: string) => k, format: (k: string, v: Record<string, string>) => `${k}#${v.date ?? ''}` } as never;
  const parsedWith = (lendUntilDate: string | null) => ({ ...autoLendDraft(USDC, WETH, parsed, false, 0, PRESELECTED), parsed: { ...parsed, lendUntilDate } });
  it('states no end date, then how funds come back, never promising a date of return', () => {
    const s = openEndedSections(parsedWith(null), true, copy);
    expect(s.map((x) => x.title)).toEqual(['autoLend.openEndedTitle', 'autoLend.fundsBackTitle']);
    expect(s[1]!.body).toEqual(['autoLend.fundsBackBody', 'autoLend.fundsBackSooner', 'autoLend.fundsBackNoPromise']);
  });
  it('names the set period where chosen, and leaves the handover out where the takeover is not deployed', () => {
    const s = openEndedSections(parsedWith('2027-03-01'), false, copy);
    expect(s[0]!.title).toBe('autoLend.setPeriodTitle#2027-03-01');
    expect(s[1]!.body).toContain('autoLend.fundsBackSoonerSale');
    expect(copyEntry('autoLend.fundsBackSoonerSale').text).not.toMatch(/handover/);
  });
});
