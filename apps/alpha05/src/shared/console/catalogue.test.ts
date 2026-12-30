/**
 * RW-76 — every setting the readers publish has a group, a format and a
 * label; every switch has a name and an effect; and values are written by
 * name, with "unset" or "off" where a zero means none set.
 */
import { describe, expect, it } from 'vitest';
import { LABELLED_KNOB_KEYS, PRICE_GUARD_KNOB_GETTERS, PROTOCOL_KNOB_GETTERS } from '@vaipakam/lib/protocolKnobs';
import { copyEntry } from '../copy/useCopy';
import { formatUtc } from '../ui/format';
import { BUNDLE_KEYS } from './direct';
import { BUNDLE_SETTING_KEYS, SETTINGS, settingLabel, writeValue } from './catalogue';
import { SWITCHES, switchEffect, switchName, switchState } from './switches';

const w = {
  text: (k: string) => copyEntry(k as never).text,
  format: (k: string, v: Readonly<Record<string, string>>) => copyEntry(k as never).text.replace(/\{\{(\w+)\}\}/g, (_, n: string) => v[n] ?? ''),
};

describe('catalogue', () => {
  it('lists the settings bundle exactly as this build’s ABI names it', () => {
    expect([...BUNDLE_SETTING_KEYS]).toEqual([...BUNDLE_KEYS]);
  });
  it('covers every published setting, and nothing else', () => {
    const published = [
      ...BUNDLE_SETTING_KEYS,
      ...PROTOCOL_KNOB_GETTERS.map((k) => k.key),
      ...PRICE_GUARD_KNOB_GETTERS.map((k) => k.key),
      ...LABELLED_KNOB_KEYS,
    ];
    expect(Object.keys(SETTINGS).sort()).toEqual([...new Set(published)].sort());
  });
  it('labels every setting from the copy catalog', () => {
    for (const key of Object.keys(SETTINGS)) expect(copyEntry(settingLabel(key as never)).text.length).toBeGreaterThan(0);
  });
  it('names every switch and what it blocks', () => {
    for (const sw of SWITCHES) {
      expect(copyEntry(switchName(sw)).text.length).toBeGreaterThan(0);
      expect(copyEntry(switchEffect(sw)).text.length).toBeGreaterThan(0);
      // #3606 — a flag switch reads a 'switch' setting; the claim horizon
      // reads its day count (zero is off).
      if (sw.setting) expect(SETTINGS[sw.setting].format).toBe(sw.nonZeroOn ? 'days' : 'switch');
    }
  });
  it('lists every switch setting as a switch, so none is hidden from both lists (#3606)', () => {
    const wired = new Set(SWITCHES.map((sw) => sw.setting).filter((k) => k !== undefined));
    for (const [key, spec] of Object.entries(SETTINGS)) if (spec.format === 'switch') expect(wired.has(key as never), key).toBe(true);
  });
  it('names no third-party provider in a label', () => {
    for (const key of Object.keys(SETTINGS))
      expect(copyEntry(settingLabel(key as never)).text).not.toMatch(/pyth|pancake|sushi|uniswap|chainlink|redstone|tellor/i);
  });
});

describe('writeValue', () => {
  it('writes rates, spans, amounts and health factors', () => {
    expect(writeValue('treasuryFeeBps', '200', w)).toBe('2%');
    expect(writeValue('autoPauseDurationSeconds', '1800', w)).toBe('30 min (1,800 seconds)');
    expect(writeValue('maxOfferDurationDays', '365', w)).toBe('365 days');
    expect(writeValue('minHealthFactor', '1500000000000000000', w)).toBe('1.5');
    expect(writeValue('closingTargetBps', '12000', w)).toBe('1.2');
    expect(writeValue('lendingLimitX100', '550', w)).toBe('5.5 times');
    expect(writeValue('minIntentFillNumeraire', '100000000000000000000', w)).toBe('100 numeraire units');
    expect(writeValue('notificationFeeVpfi', '500000000000000000', w)).toBe('0.5 VPFI');
    expect(writeValue('tierThresholds', ['100000000000000000000', '1000000000000000000000'], w)).toBe('100 VPFI, 1,000 VPFI');
    expect(writeValue('tierDiscountBps', ['1000', '2400'], w)).toBe('10%, 24%');
  });
  it('writes the #3606 settings by their own units', () => {
    expect(writeValue('tariffKPerLifYear', '5000000000000000000', w)).toBe('5');
    expect(writeValue('liquidityTier1SizePad', '50000000000', w)).toBe('50,000 in the pricing denominator');
    expect(writeValue('isCanonicalRewardChain', true, w)).toBe('Yes');
    expect(writeValue('internalMatchIncentiveSet', false, w)).toBe('No');
    expect(writeValue('depthTieredLtvEnabled', false, w)).toBe('Off');
    expect(writeValue('rewardClaimHorizonDays', '0', w)).toBe('Off');
    expect(writeValue('rewardBaseChainId', '84532', w)).toBe('84532');
  });
  it('never writes 0 for a value whose zero means none set', () => {
    expect(writeValue('rateModel', '0x0000000000000000000000000000000000000000', w)).toBe('Unset');
    expect(writeValue('numeraireSymbol', `0x${'0'.repeat(64)}`, w)).toBe('Unset');
    expect(writeValue('pythCrossCheckFeedId', `0x${'0'.repeat(64)}`, w)).toBe('Unset');
    expect(writeValue('autoPauseAvailableAt', '0', w)).toBe('Never: no automatic pause has frozen the protocol');
    expect(writeValue('graceBuckets', [], w)).toBe('None set: the built-in schedule applies (default)');
  });
  it('writes each announced fee rise by name, with the figure now, the new one and its date', () => {
    const rise = (fee: string, part: string, inForce: string, announced: string) => ({ fee, part, inForce, announced, effectiveAt: '1800000000' });
    expect(writeValue('waitingFeeRises', [], w)).toBe('None announced');
    // The part that stays as it is isn't written.
    expect(writeValue('waitingFeeRises', [rise('OpeningFee', 'firstPeriodBps', '20', '20'), rise('OpeningFee', 'firstPeriodDays', '30', '14'), rise('NotificationFee', 'vpfi', '1000000000000000000', '2000000000000000000')], w)).toBe(
      `Loan opening fee, first period: 30 days now, 14 days from ${formatUtc(1_800_000_000n)}; Notification fee per loan side: 1 VPFI now, 2 VPFI from ${formatUtc(1_800_000_000n)}`,
    );
    expect(writeValue('waitingFeeRises', [rise('SomeFee', 'x', '1', '2')], w)).toMatch(/^Unreadable value/);
  });
  it('writes the grace schedule and a stored symbol', () => {
    // Bounds are exclusive, and the final 0 is the catch-all for longer loans.
    expect(
      writeValue(
        'graceBuckets',
        [
          { maxDurationDays: '30', graceSeconds: '86400' },
          { maxDurationDays: '0', graceSeconds: '259200' },
        ],
        w,
      ),
    ).toBe('loans shorter than 30 days: 24 h grace; longer loans: 3 days grace');
    expect(writeValue('graceBuckets', [{ maxDurationDays: '0', graceSeconds: '3600' }], w)).toBe('every loan: 1 h grace');
    expect(writeValue('numeraireSymbol', `0x${Buffer.from('USD').toString('hex').padEnd(64, '0')}`, w)).toBe('USD');
  });
  it('writes a value of the wrong kind raw, never coerced', () => {
    expect(writeValue('treasuryFeeBps', true, w)).toBe('Unreadable value: true');
    expect(writeValue('treasury', '0x12', w)).toBe('Unreadable value: "0x12"');
    expect(writeValue('partialFillEnabled', '1', w)).toBe('Unreadable value: "1"');
  });
});

describe('switchState', () => {
  const sw = (id: string) => SWITCHES.find((s) => s.id === id)!;
  it('reads a feature switch and a pause switch from the settings', () => {
    expect(switchState(sw('partialFill'), { partialFillEnabled: true })).toBe('on');
    expect(switchState(sw('autoExtend'), { autoExtendEnabled: false })).toBe('off');
    expect(switchState(sw('keepersPaused'), { keepersPaused: true })).toBe('paused');
    expect(switchState(sw('keepersPaused'), { keepersPaused: false })).toBe('running');
  });
  it('reads the claim horizon as off at zero (#3606)', () => {
    expect(switchState(sw('horizon'), { rewardClaimHorizonDays: '0' })).toBe('off');
    expect(switchState(sw('horizon'), { rewardClaimHorizonDays: '365' })).toBe('on');
    expect(switchState(sw('horizon'), { rewardClaimHorizonDays: true })).toBe('unanswered');
    expect(switchState(sw('fullTariff'), { feeEntitlementActive: false })).toBe('off');
  });
  it('states an unanswered, unread or unknown switch as such', () => {
    expect(switchState(sw('partialFill'), {})).toBe('unanswered');
    expect(switchState(sw('cutoverArming'), { partialFillEnabled: true })).toBe('notRead');
    expect(switchState(sw('fullTariff'), { partialFillEnabled: true })).toBe('unanswered');
    expect(switchState(sw('partialFill'), null)).toBe('unknown');
  });
});
