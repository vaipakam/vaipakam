import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, toEventSelector, toFunctionSelector, type Abi, type Address, type Hex } from 'viem';
import {
  FORCED_SALE_FALLBACK_DEFERRED_TOPIC,
  INTERNAL_MATCH_EXECUTED_TOPIC,
  judgeCloseOut,
  LOAN_DEFAULTED_TOPIC,
  previewCloseOutDetail,
  settlementGate,
  settlementStaysClosed,
  SWAP_ADAPTER_SUCCEEDED_TOPIC,
  LIQUIDATION_FALLBACK_TOPIC,
  venuesNotHeard,
  type CloseOutJudgement,
  type JudgeCloseOutDeps,
} from './routeBuilder';

const DIAMOND = '0x00000000000000000000000000000000000000d1' as Address;
const LOAN = 21n;
const LOAN_TOPIC = `0x${LOAN.toString(16).padStart(64, '0')}` as Hex;
/** The time of the block every answer is read at. */
const NOW = 1_000_000n;

type Ending = 'sale' | 'fallback' | 'deferred' | 'other' | 'refused' | 'unread';

interface Scene {
  ending: Ending;
  /** `[failedSales, fallbackOpensAt]`, or null when the read fails. */
  gate?: [bigint, bigint] | null;
  /** The opening time the deferral's own event states. */
  recorded?: bigint;
  notHeard?: string[];
  hold?: string | null;
  /** The caller's hold for silent venues; absent, the caller keeps none. */
  silence?: string | null;
  sendUnread?: boolean;
  calls?: number;
  intent?: JudgeCloseOutDeps['intent'];
  step?: JudgeCloseOutDeps['step'];
  defaulted?: boolean;
  matched?: boolean;
}

function run(scene: Scene): Promise<CloseOutJudgement & { asked: string[] }> {
  const asked: string[] = [];
  const topic = {
    sale: SWAP_ADAPTER_SUCCEEDED_TOPIC,
    fallback: LIQUIDATION_FALLBACK_TOPIC,
    deferred: FORCED_SALE_FALLBACK_DEFERRED_TOPIC,
  }[scene.ending as 'sale'];
  const log = (t: Hex, second: Hex, data: Hex = '0x') => ({ address: DIAMOND, topics: [t, second], data });
  const client = {
    simulateCalls: async (args: { blockNumber: bigint; calls: { data: Hex }[] }) => {
      asked.push(`trial@${args.blockNumber}`, args.calls[0]!.data.slice(0, 10));
      if (scene.ending === 'unread') throw new Error('no eth_simulateV1');
      if (scene.ending === 'refused') return { results: [{ status: 'failure', data: toFunctionSelector('SanctionedAddress(address)') }] };
      const logs = topic
        ? [log(topic, LOAN_TOPIC, scene.ending === 'deferred' ? encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], [2n, scene.recorded ?? NOW + 600n]) : '0x')]
        : [];
      if (scene.defaulted) logs.push(log(LOAN_DEFAULTED_TOPIC, LOAN_TOPIC));
      if (scene.matched) logs.push(log(INTERNAL_MATCH_EXECUTED_TOPIC, `0x${'9'.padStart(64, '0')}`));
      return { results: [{ status: 'success', logs }] };
    },
    readContract: async (args: { functionName: string; blockNumber: bigint }) => {
      asked.push(`${args.functionName}@${args.blockNumber}`);
      if (scene.gate === null) throw new Error('rpc down');
      const [failed, opensAt] = scene.gate ?? [0n, 0n];
      return [failed, failed === 0n ? 0n : NOW - 1_000n, opensAt];
    },
    getBlock: async () => ({ timestamp: NOW }),
  } as unknown as JudgeCloseOutDeps['client'];
  return judgeCloseOut({
    client,
    diamond: DIAMOND,
    account: DIAMOND,
    loanId: LOAN,
    step: scene.step,
    sellAmount: 10n,
    calls: Array.from({ length: scene.calls ?? 1 }, () => ({ adapterIdx: 0n, data: '0x01' as Hex })),
    blockNumber: 100n,
    intent: scene.intent ?? 'sale-first',
    notHeard: scene.notHeard ?? [],
    ...(scene.silence === undefined
      ? {}
      : {
          silence: async () => {
            asked.push('silence');
            return scene.silence ?? null;
          },
        }),
    sendUnread: scene.sendUnread,
    saleHold: async () => {
      asked.push('hold');
      return scene.hold ?? null;
    },
  }).then((j) => ({ ...j, asked }));
}

const OPEN: [bigint, bigint] = [2n, NOW];

describe('judgeCloseOut: a close-out whose routes all fail', () => {
  it.each([
    ['nothing is on record, or it has run out (time 0)', [0n, 0n], 'no failed sale is on record', undefined],
    ['a failure is on record without a time', [1n, 0n], 'no failed sale is on record', undefined],
    ['the time is later', [1n, NOW + 1n], `settlement in kind opens at ${NOW + 1n}`, NOW + 1n],
    ['the answer cannot be read', null, 'was not read', undefined],
  ] as const)('waits when %s', async (_, gate, reason, until) => {
    const { verdict } = await run({ ending: 'fallback', gate: gate as Scene['gate'] });
    expect(verdict).toMatchObject({ act: 'wait', reason: expect.stringContaining(reason) });
    expect((verdict as { until?: bigint }).until).toBe(until);
  });

  it('is sent in kind once the gate is open and every venue answered, all read at one block', async () => {
    const j = await run({ ending: 'fallback', gate: OPEN });
    expect(j.verdict).toEqual({ act: 'send', as: 'in-kind' });
    expect(j.asked.filter((a) => a.includes('@'))).toEqual(['trial@100', 'getFallbackGate@100']);
  });

  it.each([
    ['a venue is silent, and names it', { notHeard: ['uniswap-v3:unavailable'] }, 'not every venue answered: uniswap-v3:unavailable'],
    ['the call tries no sale', { calls: 0 }, 'the call tries no sale'],
    ['a sale of the lender position is accepted', { hold: 'sale-accepted' }, 'sale-accepted'],
  ])('waits, gate open, when %s', async (_, part, reason) => {
    expect((await run({ ending: 'fallback', gate: OPEN, ...part })).verdict).toMatchObject({ act: 'wait', reason });
  });

  it("takes the chain's time as it is, whatever happened since the first failure", () => {
    // A pause moves `fallbackOpensAt` on the chain; nothing here works it out.
    expect(settlementGate({ failedSales: 5n, fallbackOpensAt: NOW + 86_400n }, NOW)).toMatchObject({ state: 'not-yet', opensIn: 86_400n });
    expect(settlementGate({ failedSales: 1n, fallbackOpensAt: NOW }, NOW)).toEqual({ state: 'open', opensAt: NOW });
  });
});

describe('judgeCloseOut: every other ending', () => {
  it('sends a sale as a sale, gate open or a venue silent, and asks nothing more', async () => {
    const j = await run({ ending: 'sale', gate: OPEN, notHeard: ['zeroex:unavailable'] });
    expect(j.verdict).toEqual({ act: 'send', as: 'sale' });
    expect(j.asked).toHaveLength(2);
  });

  it('sends a close without a sale by the protocol itself', async () => {
    expect((await run({ ending: 'other' })).verdict).toEqual({ act: 'send', as: 'other' });
  });

  it('sends a call that only records the failure once every venue answered', async () => {
    const j = await run({ ending: 'deferred' });
    expect(j.verdict).toEqual({ act: 'send', as: 'record' });
    expect(j.detail).toMatchObject({ preview: 'deferred', deferral: { failedSales: 2n, fallbackOpensAt: NOW + 600n } });
    // It cannot settle anything, so a sale of the lender's position has no say.
    expect(j.asked).not.toContain('hold');
  });

  it.each([
    ['a venue is silent', { notHeard: ['zeroex:unavailable'] }, { reason: 'not every venue answered: zeroex:unavailable', lacks: 'venues' }],
    ['the call tries no sale', { calls: 0 }, { reason: 'the call tries no sale' }],
    ['an earlier failure is still waiting', { gate: [1n, NOW + 599n] }, { until: NOW + 599n }],
    ['the gate was not read', { gate: null }, { reason: expect.stringContaining('was not read') }],
  ] as const)('does not record a failure when %s', async (_, part, verdict) => {
    expect((await run({ ending: 'deferred', ...part } as Scene)).verdict).toMatchObject({ act: 'wait', ...verdict });
  });

  it('waits when the sale that fails is of a part: its record opens nothing', async () => {
    const j = await run({ ending: 'deferred', recorded: 0n });
    expect(j.verdict).toMatchObject({ act: 'wait', reason: expect.stringContaining('part sale fails') });
    expect(j.gate).toBeUndefined();
  });

  it('waits when the trial was not read, and says what the gate was', async () => {
    const j = await run({ ending: 'unread' });
    expect(j.verdict).toEqual({ act: 'wait', reason: 'the trial run was not read' });
    expect(settlementStaysClosed(j.gate)).toBe(true);
    expect(settlementStaysClosed((await run({ ending: 'unread', gate: OPEN })).gate)).toBe(false);
    expect(settlementStaysClosed((await run({ ending: 'unread', gate: [1n, NOW + 60n] })).gate)).toBe(false);
    expect(settlementStaysClosed((await run({ ending: 'unread', gate: null })).gate)).toBe(false);
    expect(settlementStaysClosed(undefined)).toBe(false);
  });

  it("gives the chain's refusal as the reason", async () => {
    expect((await run({ ending: 'refused', gate: OPEN })).verdict).toMatchObject({
      act: 'refused',
      reason: 'the chain refuses it: SanctionedAddress',
    });
  });

  it('tries the call the caller will send', async () => {
    const [a, b] = await Promise.all([run({ ending: 'sale' }), run({ ending: 'sale', step: 'triggerLiquidation' })]);
    expect(a.asked[1]).not.toBe(b.asked[1]);
  });
});

describe('judgeCloseOut: a close without a sale, asked for on purpose', () => {
  const intent = 'no-sale-close' as const;
  it('is sent when it ends this loan, and the gate is not asked', async () => {
    const j = await run({ intent, ending: 'other', defaulted: true, calls: 0, notHeard: ['zeroex:unavailable'] });
    expect(j.verdict).toEqual({ act: 'send', as: 'other' });
    expect(j.asked).toHaveLength(2);
  });
  it.each([
    ['not-terminal', { ending: 'other' }],
    ['internal-match', { ending: 'other', defaulted: true, matched: true }],
    ['expects a close without a sale', { ending: 'fallback', gate: OPEN }],
    ['expects a close without a sale', { ending: 'deferred' }],
  ] as const)('is refused: %s', async (reason, part) => {
    expect((await run({ intent, calls: 0, ...part } as Scene)).verdict).toMatchObject({
      act: 'refused',
      reason: expect.stringContaining(reason),
    });
  });
});

describe('venuesNotHeard', () => {
  const at = (kind: string, outcome: string) => ({ kind, outcome }) as never;
  it('names every venue without a usable answer, and nothing for one that quoted or declined', () => {
    const outcomes = [at('zeroex', 'quoted'), at('oneinch', 'declined')];
    expect(venuesNotHeard({ outcomes }, { incomplete: false, unrecognized: 0 })).toEqual([]);
    expect(
      venuesNotHeard({ outcomes: [...outcomes, at('uniswap-v3', 'unavailable')] }, { incomplete: true, unrecognized: 1 }),
    ).toEqual(['uniswap-v3:unavailable', 'roster-incomplete', 'unrecognized-adapters:1']);
  });
});

describe('judgeCloseOut: a hold for a silent venue that can end', () => {
  const silent = ['zeroex:unavailable'];
  it.each(['deferred', 'fallback'] as const)('%s: holds with the caller’s reason, and is sent once it gives none', async (ending) => {
    const gate = ending === 'fallback' ? OPEN : undefined;
    const held = await run({ ending, gate, notHeard: silent, silence: 'held 60s of 3600s' });
    expect(held.verdict).toEqual({ act: 'wait', reason: 'held 60s of 3600s', lacks: 'venues' });
    const over = await run({ ending, gate, notHeard: silent, silence: null });
    expect(over.verdict).toEqual({ act: 'send', as: ending === 'fallback' ? 'in-kind' : 'record' });
  });

  it('never opens the gate, never outranks an accepted sale, and is not asked when every venue answered', async () => {
    const waiting = await run({ ending: 'deferred', gate: [1n, NOW + 60n], notHeard: silent, silence: null });
    expect(waiting.verdict).toMatchObject({ act: 'wait', until: NOW + 60n });
    expect(waiting.asked).not.toContain('silence');
    expect((await run({ ending: 'fallback', gate: OPEN, notHeard: silent, silence: null, hold: 'sale-accepted' })).verdict).toEqual({
      act: 'wait',
      reason: 'sale-accepted',
    });
    expect((await run({ ending: 'deferred', silence: 'held' })).asked).not.toContain('silence');
  });
});

describe('judgeCloseOut: a trial that was not read, for a caller that may send it', () => {
  it.each([
    ['nothing is on record', undefined, true],
    ['the opening time is well away', [1n, NOW + 599n], true],
    ['the opening time is near', [1n, NOW + 60n], false],
    ['the gate is open', OPEN, false],
    ['the gate was not read', null, false],
  ] as const)('%s', async (_, gate, sent) => {
    const { verdict } = await run({ ending: 'unread', gate: gate as Scene['gate'], sendUnread: true });
    expect(verdict).toEqual(sent ? { act: 'send', as: 'unread' } : { act: 'wait', reason: 'the trial run was not read' });
  });
  it('is held for a silent venue all the same', async () => {
    expect((await run({ ending: 'unread', sendUnread: true, notHeard: ['zeroex:unavailable'] })).verdict).toMatchObject({
      act: 'wait',
      lacks: 'venues',
    });
  });
});

describe('a sale that fails and ends in the fallback', () => {
  const topicOf = (loan: bigint) => `0x${loan.toString(16).padStart(64, '0')}` as Hex;
  const preview = (step: 'triggerDefault' | 'triggerLiquidation', logs: { address: Address; topics: Hex[] }[]) =>
    previewCloseOutDetail({
      client: { simulateCalls: async () => ({ results: [{ status: 'success', logs: logs.map((l) => ({ ...l, data: '0x' })) }] }) } as never,
      diamond: DIAMOND,
      account: DIAMOND,
      loanId: LOAN,
      step,
      sellAmount: 10n,
      calls: [{ adapterIdx: 0n, data: '0x01' }],
    });
  const entered = { address: DIAMOND, topics: [LIQUIDATION_FALLBACK_TOPIC, LOAN_TOPIC] };

  it("is told by the fallback's own event alone, for a default and for a liquidation", async () => {
    // The attempts' events are undone with the sale, so none is in the logs.
    for (const step of ['triggerDefault', 'triggerLiquidation'] as const) {
      expect(await preview(step, [entered])).toMatchObject({ preview: 'fallback', defaulted: false });
    }
  });

  it('counts for this loan and from the Diamond only', async () => {
    expect((await preview('triggerDefault', [{ ...entered, topics: [LIQUIDATION_FALLBACK_TOPIC, topicOf(22n)] }])).preview).toBe('other');
    expect((await preview('triggerDefault', [{ ...entered, address: '0x00000000000000000000000000000000000000d2' }])).preview).toBe('other');
  });

  it('decides the ending whatever else the call emitted', async () => {
    const sold = { address: DIAMOND, topics: [SWAP_ADAPTER_SUCCEEDED_TOPIC, LOAN_TOPIC] };
    expect((await preview('triggerDefault', [sold, entered])).preview).toBe('fallback');
    expect((await preview('triggerDefault', [sold])).preview).toBe('sale');
  });

  it('reads events the contracts declare', () => {
    const abi = JSON.parse(readFileSync(new URL('../../contracts/src/diamondAbi.json', import.meta.url), 'utf8')) as Abi;
    const declared = abi.filter((e) => e.type === 'event').map((e) => toEventSelector(e));
    for (const topic of [
      LIQUIDATION_FALLBACK_TOPIC,
      SWAP_ADAPTER_SUCCEEDED_TOPIC,
      FORCED_SALE_FALLBACK_DEFERRED_TOPIC,
      LOAN_DEFAULTED_TOPIC,
      INTERNAL_MATCH_EXECUTED_TOPIC,
    ]) {
      expect(declared).toContain(topic);
    }
  });
});
