/**
 * #4450, PRC-554: the ops alert for hours with no verdict on a held
 * confidence step.
 */
import { describe, expect, it } from 'vitest';
import {
  noVerdictKey,
  runNoVerdictAlert,
  toConfidenceHour,
  type ConfidenceHour,
  type NoVerdictDeps,
  lapseLine,
} from '../src/confidenceNoVerdict';
import type { OpsAlertOutcome } from '../src/opsAlert';

const HOUR = 3600;
const NOW = 1_800_000_000 - (1_800_000_000 % HOUR) + 10 * 60; // ten minutes into an hour
const LAST = Math.floor(NOW / HOUR) - 1;
const ASSET = '0xAbC0000000000000000000000000000000000001';

const none: ConfidenceHour = { hasVerdict: false, counts: false, verdict: 0, failsDownTo: 3, refused: false };
const refused: ConfidenceHour = { ...none, refused: true };
const unsettled: ConfidenceHour = { hasVerdict: true, counts: true, verdict: 0, failsDownTo: 3, refused: false };
const cleared: ConfidenceHour = { hasVerdict: true, counts: true, verdict: 2, failsDownTo: 3, refused: false };

function deps(hours: Record<number, ConfidenceHour>, open = false, outcome: OpsAlertOutcome = 'sent') {
  const sent: { key: string; text: string; interval: number }[] = [];
  const resolved: string[] = [];
  const read: number[] = [];
  const d: NoVerdictDeps = {
    readHour: async (hour) => {
      read.push(hour);
      return hours[hour] ?? cleared;
    },
    isOpen: async () => open,
    send: async (key, text, interval) => {
      sent.push({ key, text, interval });
      return outcome;
    },
    resolve: async (key) => {
      resolved.push(key);
    },
  };
  return { d, sent, resolved, read };
}

const ctx = { chainName: 'Base', chainId: 8453, asset: ASSET, held: 2, lossHours: 3, heldLapseAt: NOW + 3600, lapsed: false, nowSec: NOW };

describe('runNoVerdictAlert', () => {
  it('alerts when the ended hours in a row with no verdict reach the loss hours, naming each reason', async () => {
    const t = deps({ [LAST]: refused, [LAST - 1]: none, [LAST - 2]: unsettled });
    const r = await runNoVerdictAlert(t.d, ctx);
    expect(r.settled).toBe(true);
    expect(t.read).toEqual([LAST, LAST - 1, LAST - 2]);
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0].key).toBe(noVerdictKey(8453, ASSET));
    expect(t.sent[0].key).toBe(`confidence-no-verdict:8453:${ASSET.toLowerCase()}`);
    expect(t.sent[0].interval).toBe(24 * 3600);
    expect(t.sent[0].text).toContain('held step 2 for 3 hour(s) in a row');
    expect(t.sent[0].text).toContain(`hour ${LAST} refused`);
    expect(t.sent[0].text).toContain(`hour ${LAST - 1} no keeper reading landed`);
    expect(t.sent[0].text).toContain('not settled');
    expect(t.sent[0].text).toContain('Such hours do not keep the step');
    expect(t.sent[0].text).toContain(`lapses at ${new Date((NOW + 3600) * 1000).toISOString().replace('.000Z', 'Z')} unless`);
  });

  it('states a lapse whose time passed after the chain was read', () => {
    expect(lapseLine({ ...ctx, heldLapseAt: NOW - 60 })).toContain('it lapsed at');
    expect(lapseLine({ ...ctx, heldLapseAt: NOW })).toContain('it lapses at');
  });

  it('a lapsed step: the alert says when it lapsed, and what restores it', async () => {
    const t = deps({ [LAST]: refused, [LAST - 1]: refused, [LAST - 2]: refused });
    await runNoVerdictAlert(t.d, { ...ctx, lapsed: true, heldLapseAt: NOW - 5 * 3600 });
    expect(t.sent[0].text).toContain(`it lapsed at ${new Date((NOW - 5 * 3600) * 1000).toISOString().replace('.000Z', 'Z')} and does not read now`);
    expect(t.sent[0].text).toContain('only after 3 ended hours in a row clear it');
    expect(t.sent[0].text).not.toContain('lapses at');
  });

  it('does not alert below the loss hours, and stops reading at the first hour with a verdict', async () => {
    const t = deps({ [LAST]: refused, [LAST - 1]: refused, [LAST - 2]: cleared });
    const r = await runNoVerdictAlert(t.d, ctx);
    expect(t.sent).toEqual([]);
    expect(t.read).toEqual([LAST, LAST - 1, LAST - 2]);
    expect(r.note).toContain('2 of 3');
  });

  it('a failing hour is a verdict', async () => {
    const fails: ConfidenceHour = { hasVerdict: true, counts: true, verdict: 0, failsDownTo: 1, refused: false };
    const t = deps({ [LAST]: fails, [LAST - 1]: none, [LAST - 2]: none });
    await runNoVerdictAlert(t.d, ctx);
    expect(t.sent).toEqual([]);
    expect(t.read).toEqual([LAST]);
  });

  it("posts the end once, then resolves both keys, when an open alert's run has ended", async () => {
    const t = deps({}, true);
    const r = await runNoVerdictAlert(t.d, ctx);
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0].key).toBe(`${noVerdictKey(8453, ASSET)}:ended`);
    expect(t.sent[0].text).toContain('have ended');
    expect(t.resolved).toEqual([noVerdictKey(8453, ASSET), `${noVerdictKey(8453, ASSET)}:ended`]);
    expect(r.settled).toBe(true);
  });

  it('ends an open alert when the asset holds no step, reading no hour', async () => {
    const t = deps({}, true);
    await runNoVerdictAlert(t.d, { ...ctx, held: 0 });
    expect(t.read).toEqual([]);
    expect(t.sent[0].text).toContain('holds no step now');
  });

  it('a failed post leaves the hour unsettled for the next run', async () => {
    const t = deps({ [LAST]: none, [LAST - 1]: none, [LAST - 2]: none }, false, 'failed');
    expect((await runNoVerdictAlert(t.d, ctx)).settled).toBe(false);
  });

  it.each(['unconfigured', 'refused', 'failed'] as const)(
    'keeps an open alert open when its recovery post comes back %s',
    async (outcome) => {
      const t = deps({}, true, outcome);
      const r = await runNoVerdictAlert(t.d, ctx);
      expect(t.sent).toHaveLength(1);
      expect(t.resolved).toEqual([]);
      expect(r.settled).toBe(false);
    },
  );

  it('stops at its deadline, unsettled and with nothing posted, when a read hangs', async () => {
    const t = deps({});
    t.d.readHour = () => new Promise<ConfidenceHour>(() => {});
    const r = await runNoVerdictAlert(t.d, ctx, Date.now() + 20);
    expect(r.settled).toBe(false);
    expect(r.note).toContain('deadline');
    expect(t.sent).toEqual([]);
  });

  it('a read that fails is retried next run, with nothing posted', async () => {
    const t = deps({});
    t.d.readHour = async () => {
      throw new Error('rpc down');
    };
    const r = await runNoVerdictAlert(t.d, ctx);
    expect(r.settled).toBe(false);
    expect(t.sent).toEqual([]);
  });
});

describe('toConfidenceHour', () => {
  it('decodes the view tuple', () => {
    expect(toConfidenceHour([true, false, 2, 1n, false])).toEqual({ hasVerdict: true, counts: false, verdict: 2, failsDownTo: 1, refused: false });
  });
});
