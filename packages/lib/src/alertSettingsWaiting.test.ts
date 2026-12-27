import { describe, expect, it } from 'vitest';
import { ALERT_SETTING_PARTS, levelsInForce, readWaitingSettings } from './alertSettingsWaiting';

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
