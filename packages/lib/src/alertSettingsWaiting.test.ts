import { describe, expect, it } from 'vitest';
import { ALERT_SETTING_PARTS, levelsInForce, readSettingsInForce, readWaitingSettings } from './alertSettingsWaiting';

describe('readWaitingSettings', () => {
  it('reads nothing waiting, including from a service that says nothing', () => {
    expect(readWaitingSettings(undefined)).toBeNull();
    expect(readWaitingSettings(null)).toBeNull();
  });

  it('reads the parts and the time, and a wait that has not started', () => {
    expect(readWaitingSettings({ fields: ['push'], effective_at: 9 })).toEqual({ parts: ['push'], effectiveAt: 9 });
    expect(readWaitingSettings({ fields: ['push'], effective_at: null })).toEqual({ parts: ['push'], effectiveAt: null });
  });

  it('counts every part as waiting when it cannot read which', () => {
    for (const raw of [{}, 'soon', { fields: [] }, { fields: ['new-part'] }, { fields: 'push', effective_at: -1 }]) {
      expect(readWaitingSettings(raw)).toEqual({ parts: [...ALERT_SETTING_PARTS], effectiveAt: null });
    }
  });
});

describe('levelsInForce', () => {
  it('takes a raised level and keeps the one a lowered level would replace', () => {
    expect(levelsInForce({ warnHf: 1.5, alertHf: 1.2, criticalHf: 1.05 }, { warnHf: 1.3, alertHf: 1.25, criticalHf: 1.05 })).toEqual({
      warnHf: 1.5,
      alertHf: 1.25,
      criticalHf: 1.05,
    });
  });
});

describe('readSettingsInForce', () => {
  const held = { warn_hf: 1.8, alert_hf: 1.4, critical_hf: 1.1, notify_maturity_approaching: true, notify_vault_outflow: null, push_channel: 'subscribed' };
  it('reads what the service holds, and nothing it did not say', () => {
    expect(readSettingsInForce(held)).toEqual({ bands: { warnHf: 1.8, alertHf: 1.4, criticalHf: 1.1 }, dueDateReminders: true, vaultOutflowAlerts: 'default', push: true });
    expect(readSettingsInForce({ ...held, push_channel: null })?.push).toBe(false);
    for (const bad of [undefined, null, 'x', { ...held, warn_hf: '1.8' }, { ...held, notify_maturity_approaching: 1 }, { ...held, notify_vault_outflow: undefined }, { ...held, push_channel: undefined }]) {
      expect(readSettingsInForce(bad)).toBeNull();
    }
  });
});
