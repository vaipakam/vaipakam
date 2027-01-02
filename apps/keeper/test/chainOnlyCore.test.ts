import { describe, expect, it } from 'vitest';
import { classifyDbFailure, faultRunLength, MAX_OBSERVATION_GAP_MS, nextFaultRun } from '../src/chainOnly/faultRun';
import { buildRecord, validateRecord, type RecordExpectation } from '../src/chainOnly/record';
import { ChainOnlySpend, readSendCount, worstCaseFee } from '../src/chainOnly/spendCap';
import { decideTick, INITIAL_STATE, readMaxHours, STAY_ALERT_INTERVAL_MS, type ControllerState, type TickInput } from '../src/chainOnly/controller';
import { createD1HttpDatabase, D1HttpError } from '../host/d1Http';

const D1 = '0x' + '1'.repeat(40);
const D2 = '0x' + '2'.repeat(40);
const TTL = 10 * 60_000;

describe('classifyDbFailure', () => {
  it('counts only no answer and 5xx as transport faults', () => {
    expect(classifyDbFailure(new D1HttpError('x', undefined, true), 'shared')).toBe('transport');
    expect(classifyDbFailure(new D1HttpError('x', 503), 'shared')).toBe('transport');
    expect(classifyDbFailure(new D1HttpError('x', 401), 'shared')).toBe('refused');
    expect(classifyDbFailure(new D1HttpError('x', 403), 'shared')).toBe('refused');
    // Too much work for the shared database is an outage of it; the keeper's own
    // database, where the lease lives, is not loosened.
    expect(classifyDbFailure(new D1HttpError('x', 429), 'shared')).toBe('transport');
    expect(classifyDbFailure(new D1HttpError('x', 429), 'keeper')).toBe('refused');
    expect(classifyDbFailure(new D1HttpError('statement failed', 200), 'shared')).toBe('refused');
    expect(classifyDbFailure(new D1HttpError('D1_TYPE_ERROR'), 'shared')).toBe('refused');
    expect(classifyDbFailure(new Error('anything'), 'shared')).toBe('refused');
    expect(classifyDbFailure('text', 'shared')).toBe('refused');
  });
  it('counts a body that never arrived after a 200 as a transport fault, and a non-JSON body as an answer', async () => {
    const body = (fail: boolean) =>
      new ReadableStream({
        start(c) {
          if (fail) c.error(Object.assign(new Error('timed out'), { name: 'TimeoutError' }));
          else {
            c.enqueue(new TextEncoder().encode('<html>'));
            c.close();
          }
        },
      });
    const dbFor = (fail: boolean, status: number) =>
      createD1HttpDatabase({
        accountId: 'a'.repeat(32),
        databaseId: 'b'.repeat(32),
        apiToken: 't',
        fetchFn: (async () => new Response(body(fail), { status })) as unknown as typeof fetch,
      });
    const err = async (fail: boolean, status = 200) => dbFor(fail, status).send({ sql: 'SELECT 1' }).then(() => null, (e: unknown) => e);
    expect(classifyDbFailure(await err(true), 'shared')).toBe('transport');
    expect(classifyDbFailure(await err(false), 'shared')).toBe('refused');
    expect(classifyDbFailure(await err(true, 503), 'shared')).toBe('transport');
    // A refusal stays a refusal when its body is then lost: a revoked token stops the keeper.
    expect(classifyDbFailure(await err(true, 401), 'shared')).toBe('refused');
    expect(classifyDbFailure(await err(true, 403), 'shared')).toBe('refused');
  });
  it('reads the cause chain', () => {
    expect(classifyDbFailure(new Error('wrapped', { cause: new D1HttpError('x', 502) }), 'shared')).toBe('transport');
  });
});

describe('fault run', () => {
  it('grows while faults continue and ends on an answer or a refusal', () => {
    let run = nextFaultRun(null, { kind: 'transport' }, 0, 1000);
    run = nextFaultRun(run, { kind: 'transport' }, 60_000, 61_000);
    expect(faultRunLength(run)).toBe(60_000);
    expect(nextFaultRun(run, { kind: 'answered' }, 120_000, 121_000)).toBeNull();
    expect(nextFaultRun(run, { kind: 'refused' }, 120_000, 121_000)).toBeNull();
  });
  it('restarts after a gap longer than the bound, or a clock that went back', () => {
    const run = nextFaultRun(null, { kind: 'transport' }, 0, 1000);
    expect(nextFaultRun(run, { kind: 'transport' }, MAX_OBSERVATION_GAP_MS + 1, 0)!.startedMono).toBe(MAX_OBSERVATION_GAP_MS + 1);
    expect(nextFaultRun({ ...run!, lastMono: 100 }, { kind: 'transport' }, 50, 0)!.startedMono).toBe(50);
  });
});

const want: RecordExpectation = { runnerId: 'host:a', build: 'abc', diamonds: new Map([[84532, D1.toUpperCase().replace('0X', '0x')], [421614, D2]]) };
const good = () =>
  buildRecord({ runnerId: 'host:a', build: 'abc', nowMs: 5000, leaseRenewedAt: 4000, leaseAcquiredAt: 1000, schemaOkAt: 4500, diamonds: want.diamonds, privateSends: [], takeoverPending: [] });

describe('local record', () => {
  it('accepts the record a good tick writes', () => {
    const v = validateRecord(JSON.parse(JSON.stringify(good())), want);
    expect(v.ok).toBe(true);
  });
  it.each([
    ['another runner', { runnerId: 'host:b' }],
    ['another build', { build: 'def' }],
    ['another version', { version: 2 }],
    ['a missing time', { leaseRenewedAt: 0 }],
  ])('refuses %s', (_, patch) => {
    expect(validateRecord({ ...good(), ...patch }, want).ok).toBe(false);
  });
  it('refuses another Diamond, a missing network, an extra network and a settled Diamond that differs', () => {
    const r = good();
    expect(validateRecord({ ...r, chains: [{ ...r.chains[0], diamond: D2 }, r.chains[1]] }, want).ok).toBe(false);
    expect(validateRecord({ ...r, chains: [r.chains[0]] }, want).ok).toBe(false);
    expect(validateRecord({ ...r, chains: [...r.chains, { chainId: 97, diamond: D1, indexerDiamond: D1 }] }, want).ok).toBe(false);
    expect(validateRecord({ ...r, chains: [{ ...r.chains[0], indexerDiamond: D2 }, r.chains[1]] }, want).ok).toBe(false);
  });
  it('refuses junk', () => {
    expect(validateRecord(null, want).ok).toBe(false);
    expect(validateRecord([], want).ok).toBe(false);
    expect(validateRecord({ ...good(), privateSends: [{ chainId: 1 }] }, want).ok).toBe(false);
  });
});

describe('spend cap', () => {
  it('reads the counts', () => {
    expect(readSendCount(undefined, 20)).toBe(20);
    expect(readSendCount('5', 20)).toBe(5);
    expect(readSendCount('0', 20)).toBeNull();
    expect(readSendCount('1.5', 20)).toBeNull();
  });
  it('charges the worst case and refuses past the hour and the stay', () => {
    const s = new ChainOnlySpend(2, 3);
    expect(s.charge(1, 10n, 10n, 0)).toBeNull();
    expect(s.charge(1, 10n, 10n, 1)).toBeNull();
    expect(s.charge(1, 10n, 10n, 2)).toMatch(/hourly/);
    expect(s.charge(2, 10n, 10n, 2)).toBeNull(); // per network
    expect(s.charge(1, 10n, 10n, 60 * 60_000 + 1)).toBeNull();
    expect(s.charge(1, 10n, 10n, 2 * 60 * 60_000 + 5)).toMatch(/this stay/);
    expect(s.spent(1)).toBe(30n);
  });
  it('keeps a charge stamped after now when the clock is set back, so the hour is not refilled', () => {
    const s = new ChainOnlySpend(1, 10);
    expect(s.charge(1, 10n, 10n, 1000)).toBeNull();
    expect(s.charge(1, 10n, 10n, 999)).toMatch(/hourly/);
    expect(ChainOnlySpend.restore(s.snapshot(), 1, 10)!.charge(1, 10n, 10n, 999)).toMatch(/hourly/);
  });
  it('bounds a request only when it carries a gas limit and a fee', () => {
    expect(worstCaseFee({ gas: 2n, maxFeePerGas: 3n })).toBe(6n);
    expect(worstCaseFee({ gas: 2n, gasPrice: 4n })).toBe(8n);
    expect(worstCaseFee({ gas: 2n })).toBeNull();
  });
});

const base = (over: Partial<TickInput> = {}): TickInput => ({
  armed: true,
  maxHours: 24,
  shared: { kind: 'answered' },
  keeper: { kind: 'answered' },
  record: validateRecord(good(), want),
  runnerId: 'host:a',
  build: 'abc',
  nowMono: 0,
  nowWall: 4500,
  leaseTtlMs: TTL,
  ...over,
});

describe('controller', () => {
  it('runs normally when both databases answer', () => {
    expect(decideTick(INITIAL_STATE, base()).action.kind).toBe('normal');
  });
  it('enters case A on the first shared transport fault, with an alert', () => {
    const r = decideTick(INITIAL_STATE, base({ shared: { kind: 'transport' } }));
    expect(r.action).toEqual({ kind: 'chain-only', case: 'A' });
    expect(r.alerts[0]).toMatch(/case A\) started/);
  });
  it('never enters on a refusal, and a refusal ends a stay', () => {
    expect(decideTick(INITIAL_STATE, base({ shared: { kind: 'refused' } })).action.kind).toBe('hold');
    const a = decideTick(INITIAL_STATE, base({ shared: { kind: 'transport' } }));
    const r = decideTick(a.state, base({ shared: { kind: 'transport' }, keeper: { kind: 'refused' } }));
    expect(r.action.kind).toBe('hold');
    expect(r.stayEnded).toBe(true);
  });
  it('holds when disarmed, the record does not match, or the cap setting is malformed', () => {
    expect(decideTick(INITIAL_STATE, base({ armed: false, shared: { kind: 'transport' } })).action.kind).toBe('hold');
    expect(decideTick(INITIAL_STATE, base({ shared: { kind: 'transport' }, record: { ok: false, reason: 'x' } })).action.kind).toBe('hold');
    expect(decideTick(INITIAL_STATE, base({ shared: { kind: 'transport' }, maxHours: null })).action.kind).toBe('hold');
  });
  it('enters case B only after a full TTL of faults that began within a TTL of the last renewal', () => {
    let s: ControllerState = INITIAL_STATE;
    let r = decideTick(s, base({ keeper: { kind: 'transport' }, nowMono: 0, nowWall: 4500 }));
    expect(r.action.kind).toBe('hold');
    for (let m = 1; m <= 10; m++) {
      s = r.state;
      r = decideTick(s, base({ keeper: { kind: 'transport' }, nowMono: m * 60_000, nowWall: 4500 + m * 60_000 }));
    }
    expect(r.action).toEqual({ kind: 'chain-only', case: 'B' });
  });
  it('does not enter case B when the lease renewal was stale when the faults began', () => {
    let r = decideTick(INITIAL_STATE, base({ keeper: { kind: 'transport' }, nowMono: 0, nowWall: 4000 + TTL + 1 }));
    for (let m = 1; m <= 10; m++) r = decideTick(r.state, base({ keeper: { kind: 'transport' }, nowMono: m * 60_000, nowWall: 4000 + TTL + 1 + m * 60_000 }));
    expect(r.action.kind).toBe('hold');
  });
  it('a gap in the faults restarts the wait', () => {
    let r = decideTick(INITIAL_STATE, base({ keeper: { kind: 'transport' }, nowMono: 0 }));
    r = decideTick(r.state, base({ keeper: { kind: 'transport' }, nowMono: 9 * 60_000 }));
    r = decideTick(r.state, base({ keeper: { kind: 'transport' }, nowMono: 11 * 60_000 }));
    expect(r.action.kind).toBe('hold');
  });
  it('a stay recorded before a restart continues on the next fault', () => {
    const state: ControllerState = { keeperFaults: null, enteredMono: null, stay: { case: 'B', runnerId: 'host:a', build: 'abc', enteredAt: 4500, lastAlertAt: 4500, capped: false } };
    expect(decideTick(state, base({ keeper: { kind: 'transport' }, nowWall: 5000 })).action).toEqual({ kind: 'chain-only', case: 'B' });
  });
  it('a stay of another build is not continued', () => {
    const state: ControllerState = { keeperFaults: null, enteredMono: null, stay: { case: 'B', runnerId: 'host:a', build: 'old', enteredAt: 4500, lastAlertAt: 4500, capped: false } };
    expect(decideTick(state, base({ keeper: { kind: 'transport' } })).action.kind).toBe('hold');
  });
  it('alerts every 6 h, caps, and ends when both answer', () => {
    let r = decideTick(INITIAL_STATE, base({ shared: { kind: 'transport' }, maxHours: 7 }));
    r = decideTick(r.state, base({ shared: { kind: 'transport' }, maxHours: 7, nowMono: STAY_ALERT_INTERVAL_MS, nowWall: 4500 + STAY_ALERT_INTERVAL_MS }));
    expect(r.alerts[0]).toMatch(/still running/);
    r = decideTick(r.state, base({ shared: { kind: 'transport' }, maxHours: 7, nowMono: 7 * 3600_000, nowWall: 4500 + 7 * 3600_000 }));
    expect(r.alerts[0]).toMatch(/7 h cap/);
    expect(r.action.kind).toBe('hold');
    r = decideTick(r.state, base({ nowMono: 8 * 3600_000, nowWall: 4500 + 8 * 3600_000 }));
    expect(r.action.kind).toBe('normal');
    expect(r.stayEnded).toBe(true);
    expect(r.alerts[0]).toMatch(/ended: both databases answer again/);
  });
  it('reads the hour cap within its bounds', () => {
    expect(readMaxHours(undefined)).toBe(24);
    expect(readMaxHours('72')).toBe(72);
    expect(readMaxHours('73')).toBeNull();
    expect(readMaxHours('0')).toBeNull();
  });
});
