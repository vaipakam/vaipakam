/**
 * The event-alert pass (#3239 item 3, #3237): what it reads, what it says,
 * and — the part that decides whether an event can be lost — where its
 * position moves after delivery.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { encodeFunctionData, keccak256, parseAbi, toHex, type Address, type Hex } from 'viem';
import { deliverFindings } from '../src/deliver';
import {
  EVENT_DETAIL_MAX_CHARS,
  PRICE_GUARD_KINDS,
  RATE_REFERENCE_KINDS,
  SECOND_SOURCES,
  eventCursorWrites,
  scanEvents,
  type EventClient,
  type EventScanInput,
} from '../src/eventAlerts';
import type { Finding } from '../src/finding';
import type { AlertStore, StoreOp } from '../src/store';

const LIST: Address = '0x75b29Eaa25dfdaB6477892e59985d4771f5B2FC5';
const TIMELOCK: Address = '0x0961D007449Eab9a37f5020742e5f1EE4791D6b1';
const DIAMOND: Address = '0x63816B149266C9dBFB7683dfd02D851915238049';
const TX = (n: number): Hex => `0x${n.toString(16).padStart(64, '0')}`;

interface FakeLog {
  address: Address;
  eventName: string;
  args: Record<string, unknown>;
  blockNumber: bigint;
  transactionHash: Hex;
  logIndex: number;
}

function fakeClient(opts: {
  finalized?: bigint | Error;
  logs?: FakeLog[];
  failLogsFor?: Address;
  ready?: bigint[] | Error;
}) {
  const calls: { address: Address; fromBlock: bigint; toBlock: bigint }[] = [];
  const client = {
    async getBlock() {
      if (opts.finalized instanceof Error) throw opts.finalized;
      return { number: opts.finalized ?? 1_000_000n };
    },
    async getLogs(args: { address: Address; fromBlock: bigint; toBlock: bigint }) {
      calls.push({ address: args.address, fromBlock: args.fromBlock, toBlock: args.toBlock });
      if (opts.failLogsFor === args.address) throw new Error('HTTP 429 https://rpc.example/KEY too many requests');
      return (opts.logs ?? []).filter(
        (l) => l.address === args.address && l.blockNumber >= args.fromBlock && l.blockNumber <= args.toBlock,
      );
    },
    async multicall() {
      if (opts.ready instanceof Error) throw opts.ready;
      return (opts.ready ?? []).map((r) => ({ status: 'success', result: r }));
    },
  };
  return { client: client as unknown as EventClient, calls };
}

function input(over: Partial<EventScanInput> & { client: EventClient }): EventScanInput {
  return {
    chainId: 84532,
    addresses: { sanctionsList: LIST, timelock: TIMELOCK },
    deployBlock: 900_000n,
    cursors: new Map(),
    logRange: 5_000n,
    initialLookback: 20_000n,
    labels: new Map([[DIAMOND.toLowerCase(), 'diamond']]),
    ...over,
  };
}

const listUpdated = (block: bigint, logIndex = 0): FakeLog => ({
  address: LIST,
  eventName: 'ListUpdated',
  args: {
    version: 4n,
    sourceHash: `0x${'ab'.repeat(32)}`,
    sourcePublicationDate: 20261106,
    added: 3n,
    removed: 0n,
    listedCount: 41n,
    updater: '0x1111111111111111111111111111111111111111',
  },
  blockNumber: block,
  transactionHash: TX(Number(block)),
  logIndex,
});

describe('scanEvents', () => {
  it('starts a first scan at the look-back, says so, and pages a listing with its count and hash', async () => {
    const { client, calls } = fakeClient({ logs: [listUpdated(995_000n)] });
    const scan = await scanEvents(input({ client }));

    // 1_000_000 - 20_000 is after the deploy block, so the look-back wins.
    expect(calls.find((c) => c.address === LIST)).toMatchObject({ fromBlock: 980_000n, toBlock: 984_999n });
    expect(scan.backlogBlocks).toBe(30_002n);
    expect(scan.gap).toBeNull();

    const notices = scan.findings.filter((f) => f.code === 'event-alert-start');
    expect(notices).toHaveLength(2);
    expect(notices[0]!.detail).toContain('Events BEFORE block 980000 are NOT reported');
    // The listing at 995_000 is past this tick's range; it is read later.
    expect(scan.findings.filter((f) => f.code === 'event-alert')).toHaveLength(0);
  });

  it('reads from the stored position, caps the range, and renders the listing', async () => {
    const { client } = fakeClient({ logs: [listUpdated(995_000n)] });
    const scan = await scanEvents(
      input({ client, cursors: new Map([['sanctionsList', { nextBlock: 994_000n, notified: true }], ['timelock', { nextBlock: 999_000n, notified: true }]]) }),
    );
    const alert = scan.findings.find((f) => f.code === 'event-alert')!;
    expect(alert.severity).toBe('critical');
    expect(alert.title).toBe('Sanctions list updated');
    expect(alert.detail).toContain('added = 3');
    expect(alert.detail).toContain(`sourceHash = 0x${'ab'.repeat(32)}`);
    expect(alert.detail).toContain('listedCount = 41');
    expect(scan.findings.some((f) => f.code === 'event-alert-start')).toBe(false);
    expect(scan.scans.map((s) => [s.contract, s.from, s.to])).toEqual([
      ['sanctionsList', 994_000n, 998_999n],
      ['timelock', 999_000n, 1_000_000n],
    ]);
  });

  it('starts at the deploy block when that is inside the look-back', async () => {
    const { client, calls } = fakeClient({});
    const scan = await scanEvents(input({ client, deployBlock: 990_000n }));
    expect(calls[0]!.fromBlock).toBe(990_000n);
    expect(scan.findings[0]!.detail).toContain('the deploy block, so every event since deployment is covered');
  });

  it('shows what a queued timelock call targets and when it can execute', async () => {
    const id = `0x${'cd'.repeat(32)}` as Hex;
    const { client } = fakeClient({
      logs: [
        {
          address: TIMELOCK,
          eventName: 'CallScheduled',
          args: {
            id,
            index: 0n,
            target: DIAMOND,
            value: 0n,
            data: '0x12345678deadbeef',
            predecessor: `0x${'0'.repeat(64)}`,
            delay: 172_800n,
          },
          blockNumber: 999_500n,
          transactionHash: TX(1),
          logIndex: 2,
        },
      ],
      ready: [1_800_000_000n, 1_801_209_600n],
    });
    const scan = await scanEvents(input({ client, cursors: new Map([['timelock', { nextBlock: 999_000n, notified: true }]]) }));
    const alert = scan.findings.find((f) => f.code === 'event-alert')!;
    expect(alert.severity).toBe('critical');
    expect(alert.detail).toContain(`target = ${DIAMOND} (diamond)`);
    expect(alert.detail).toContain('function selector 0x12345678, 8 bytes of calldata');
    // A function the watcher carries no decode entry for is named by its
    // selector with the whole call data, never guessed.
    expect(alert.detail).toContain(
      'action: Calls function 0x12345678 on the diamond; the call could not be decoded (call data 0x12345678deadbeef).',
    );
    expect(alert.detail).toContain('delay = 172800 s (48.0 h)');
    expect(alert.detail).toContain(
      `executable from: ${new Date(1_800_000_000_000).toISOString()}, lapses after ${new Date(1_801_209_600_000).toISOString()}`,
    );
  });

  it('pages when either of the timelock\'s two waits changes', async () => {
    const log = (eventName: string, logIndex: number) => ({
      address: TIMELOCK,
      eventName,
      args: { oldDuration: 604_800n, newDuration: 864_000n },
      blockNumber: 999_500n,
      transactionHash: TX(1),
      logIndex,
    });
    const { client } = fakeClient({ logs: [log('MinDelayChange', 1), log('StandardDelayChange', 2)] });
    const scan = await scanEvents(input({ client, cursors: new Map([['timelock', { nextBlock: 999_000n, notified: true }]]) }));
    const alerts = scan.findings.filter((f) => f.code === 'event-alert');
    expect(alerts.map((f) => f.severity)).toEqual(['critical', 'critical']);
    expect(alerts.map((f) => f.detail).join('\n')).toContain('event: StandardDelayChange');
    for (const a of alerts) expect(a.detail).toContain('newDuration = 864000 s (240.0 h)');
  });

  it('puts a queued call into plain words with the shared decoder', async () => {
    const account: Address = '0x00000000000000000000000000000000000000AA';
    const grant = encodeFunctionData({
      abi: parseAbi(['function grantRole(bytes32 role, address account)']),
      functionName: 'grantRole',
      args: [keccak256(toHex('PAUSER_ROLE')), account],
    });
    const handover = encodeFunctionData({
      abi: parseAbi(['function transferOwnership(address newOwner)']),
      functionName: 'transferOwnership',
      args: [account],
    });
    const restart = encodeFunctionData({
      abi: parseAbi(['function restartFeature(uint8 feature, address subject, uint64 expectedStops)']),
      functionName: 'restartFeature',
      args: [0, '0x0000000000000000000000000000000000000000', 3n],
    });
    const call = (data: Hex, target: Address, logIndex: number, name = 'CallScheduled'): FakeLog => ({
      address: TIMELOCK,
      eventName: name,
      args: {
        id: `0x${'cd'.repeat(32)}`,
        index: BigInt(logIndex),
        target,
        value: logIndex === 1 ? 5n : 0n,
        data,
        predecessor: `0x${'0'.repeat(64)}`,
        delay: 1n,
      },
      blockNumber: 999_500n,
      transactionHash: TX(1),
      logIndex,
    });
    const { client } = fakeClient({
      logs: [call(grant, DIAMOND, 0), call(handover, LIST, 1), call(restart, DIAMOND, 2), call(grant, DIAMOND, 3, 'CallExecuted')],
      ready: [1n, 1n, 1n],
    });
    const scan = await scanEvents(
      input({
        client,
        cursors: new Map([['timelock', { nextBlock: 999_000n, notified: true }]]),
        labels: new Map([
          [DIAMOND.toLowerCase(), 'diamond'],
          [LIST.toLowerCase(), 'sanctionsList'],
        ]),
      }),
    );
    const [granted, handed, restarted, executed] = scan.findings.filter((f) => f.code === 'event-alert');
    expect(granted!.detail).toContain(`action: Grants PAUSER_ROLE to ${account} on the diamond.`);
    expect(handed!.detail).toContain(
      `action: Names ${account} as the new owner of the sanctionsList; where ownership is two-step, it moves only when that address accepts. Sends 5 wei of the chain's native token from the timelock.`,
    );
    expect(restarted!.detail).toContain(
      'action: Starts the keepers acting for users again on the diamond, only while stop number 3 is the latest one.',
    );
    expect(executed!.detail).toContain(`action: Grants PAUSER_ROLE to ${account} on the diamond.`);
  });

  it('keeps the ready time and the transaction when a huge call is cut to fit one message', async () => {
    const data = `0x12345678${'ab'.repeat(3_000)}` as Hex;
    const { client } = fakeClient({
      logs: [
        {
          address: TIMELOCK,
          eventName: 'CallScheduled',
          args: { id: `0x${'cd'.repeat(32)}`, index: 0n, target: DIAMOND, value: 0n, data, predecessor: `0x${'0'.repeat(64)}`, delay: 1n },
          blockNumber: 999_500n,
          transactionHash: TX(7),
          logIndex: 0,
        },
      ],
      ready: [1_800_000_000n, 1_801_209_600n],
    });
    const scan = await scanEvents(input({ client, cursors: new Map([['timelock', { nextBlock: 999_000n, notified: true }]]) }));
    const detail = scan.findings.find((f) => f.code === 'event-alert')!.detail;
    expect(detail.length).toBeLessThanOrEqual(EVENT_DETAIL_MAX_CHARS);
    expect(detail).toContain(`tx ${TX(7)}`);
    expect(detail).toContain(`executable from: ${new Date(1_800_000_000_000).toISOString()}`);
    expect(detail).toContain('action: Calls function 0x12345678 on the diamond');
    expect(detail).toContain(`(the action cut to fit the alert; the full call is in tx ${TX(7)} on chain)`);
  });

  it('says the ready time is unknown when the timelock read fails, rather than leaving it out', async () => {
    const { client } = fakeClient({
      logs: [
        {
          address: TIMELOCK,
          eventName: 'CallScheduled',
          args: { id: `0x${'cd'.repeat(32)}`, index: 0n, target: DIAMOND, value: 0n, data: '0x', predecessor: '0x', delay: 1n },
          blockNumber: 999_500n,
          transactionHash: TX(1),
          logIndex: 0,
        },
      ],
      ready: new Error('multicall failed'),
    });
    const scan = await scanEvents(input({ client, cursors: new Map([['timelock', { nextBlock: 999_000n, notified: true }]]) }));
    expect(scan.findings.find((f) => f.code === 'event-alert')!.detail).toContain('executable from: UNKNOWN');
  });

  it('reports a failed log read as a gap, without the provider URL, and leaves that contract unscanned', async () => {
    const { client } = fakeClient({ failLogsFor: LIST });
    const scan = await scanEvents(input({ client, cursors: new Map([['sanctionsList', { nextBlock: 1n, notified: true }], ['timelock', { nextBlock: 1n, notified: true }]]) }));
    expect(scan.gap?.source).toBe('event-logs');
    expect(scan.gap?.detail).toContain('Sanctions list');
    expect(scan.gap?.detail).not.toContain('rpc.example');
    expect(scan.gap?.detail).not.toContain('KEY');
    expect(scan.scans.map((s) => s.contract)).toEqual(['timelock']);
  });

  it('reports an unreadable finalized block as a gap and reads nothing', async () => {
    const { client, calls } = fakeClient({ finalized: new Error('finalized tag not supported') });
    const scan = await scanEvents(input({ client }));
    expect(scan.gap?.source).toBe('event-logs');
    expect(calls).toHaveLength(0);
    expect(scan.findings).toEqual([]);
  });

  it('reads nothing on a chain that carries none of the watched contracts', async () => {
    const { client, calls } = fakeClient({});
    const scan = await scanEvents(input({ client, addresses: {} }));
    expect(calls).toHaveLength(0);
    expect(scan).toMatchObject({ findings: [], scans: [], gap: null });
  });
});

describe('eventCursorWrites — nothing is skipped', () => {
  async function scanned() {
    const { client } = fakeClient({ logs: [listUpdated(995_100n, 0), listUpdated(995_300n, 1)] });
    return scanEvents(input({ client, cursors: new Map([['sanctionsList', { nextBlock: 995_000n, notified: true }]]), addresses: { sanctionsList: LIST } }));
  }
  const nextOf = (ops: StoreOp[]) =>
    ops.flatMap((o) => (o.kind === 'setEventCursor' ? [o.nextBlock] : []));
  const forgotten = (ops: StoreOp[]) => ops.flatMap((o) => (o.kind === 'forgetAlerts' ? o.keys : []));

  it('moves past the range when every event was delivered', async () => {
    const scan = await scanned();
    const all = new Set(scan.findings.map((f) => f.key));
    const ops = eventCursorWrites(84532, scan, all, 0);
    expect(nextOf(ops)).toEqual([999_999n + 1n]);
    // Every record the position passed is released; nothing else is.
    expect(forgotten(ops).sort()).toEqual([...all].sort());
  });

  it('keeps the record of a delivered event the position has not passed (Codex #3301 r3)', async () => {
    const scan = await scanned();
    const [first, second] = scan.findings.map((f) => f.key);
    const ops = eventCursorWrites(84532, scan, new Set([second!]), 0);
    expect(nextOf(ops)).toEqual([995_100n]);
    // The second event lies past the pinned position, so its record stays
    // and it is not sent again when it is re-read.
    expect(forgotten(ops)).toEqual([]);
    expect(first).not.toBe(second);
  });

  it('stops at the earliest undelivered event, so it is read and sent again', async () => {
    const scan = await scanned();
    const keys = scan.findings.map((f) => f.key);
    expect(nextOf(eventCursorWrites(84532, scan, new Set([keys[1]!]), 0))).toEqual([995_100n]);
    expect(nextOf(eventCursorWrites(84532, scan, new Set(), 0))).toEqual([995_100n]);
  });

  it('pins a first scan at its start when the start notice did not arrive (Codex #3301 r1)', async () => {
    const { client } = fakeClient({ logs: [listUpdated(980_001n)] });
    const scan = await scanEvents(input({ client, addresses: { sanctionsList: LIST } }));
    const event = scan.findings.find((f) => f.code === 'event-alert')!.key;

    // Even with the event itself delivered, an owed notice holds the start.
    const [owed] = eventCursorWrites(84532, scan, new Set([event]), 0);
    expect(owed).toMatchObject({ nextBlock: 980_000n, notified: false });

    // The retry reads from that same block, after finality moved on, and
    // still owes the notice.
    const { client: later, calls } = fakeClient({ finalized: 1_000_450n, logs: [listUpdated(980_001n)] });
    const retry = await scanEvents(
      input({ client: later, addresses: { sanctionsList: LIST }, cursors: new Map([['sanctionsList', { nextBlock: 980_000n, notified: false }]]) }),
    );
    expect(calls[0]!.fromBlock).toBe(980_000n);
    expect(retry.findings.some((f) => f.code === 'event-alert-start')).toBe(true);

    const all = new Set(retry.findings.map((f) => f.key));
    expect(eventCursorWrites(84532, retry, all, 0)[0]).toMatchObject({ nextBlock: 984_999n + 1n, notified: true });
  });
});

describe('deliverFindings — which alerts count as delivered', () => {
  afterEach(() => vi.unstubAllGlobals());

  const f = (key: string): Finding => ({
    key,
    fingerprint: key,
    code: 'event-alert',
    variant: key,
    severity: 'critical',
    chainId: 84532,
    title: key,
    detail: key,
  });

  function store(alreadySent: string[]): AlertStore {
    return {
      selectDue: async (c: { key: string }[]) => ({ ok: true, value: c.filter((x) => !alreadySent.includes(x.key)) }),
      commit: async () => ({ ok: true, value: undefined }),
    } as unknown as AlertStore;
  }

  const request = (s: AlertStore, telegram: { token: string; chatId: string } | null) => ({
    store: s,
    telegram,
    findings: [f('a'), f('b')],
    repeatSeconds: 3600,
    now: 0,
    dedupAvailable: true,
    writes: [],
    probeText: null,
    // Far apart so each lands in its own message.
    format: (x: Finding) => x.key.repeat(3000),
  });

  it('counts sent and already-sent alerts, never refused ones', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: { body: string }) =>
        new Response('{}', { status: init.body.includes('bbb') ? 500 : 200 }),
      ),
    );
    const report = await deliverFindings(request(store([]), { token: 't', chatId: '1' }));
    expect([...report.delivered]).toEqual(['a']);
  });

  it('counts an alert suppressed as already sent', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 })));
    const report = await deliverFindings(request(store(['b']), { token: 't', chatId: '1' }));
    expect([...report.delivered].sort()).toEqual(['a', 'b']);
  });

  it('counts nothing when no destination is configured', async () => {
    const report = await deliverFindings(request(store([]), null));
    expect(report.delivered.size).toBe(0);
  });
});

describe('price sources', () => {
  const GUARD = '0x00000000000000000000000000000000000000a1' as Address;
  const REGISTRY = '0x00000000000000000000000000000000000000a2' as Address;
  const FEED = '0x00000000000000000000000000000000000000f1';
  const at = (id: string) => new Map([[id, { nextBlock: 999_000n, notified: true }]]);

  it('names the setting a price guard change carries and when it can apply', async () => {
    const { client } = fakeClient({
      logs: [
        {
          address: GUARD,
          eventName: 'ChangeProposed',
          args: { kind: 5, subject: `0x${'0'.repeat(64)}`, value: `0x${'0'.repeat(64)}`, executableAt: 1_800_000_000n },
          blockNumber: 999_500n,
          transactionHash: TX(1),
          logIndex: 0,
        },
      ],
    });
    const scan = await scanEvents(input({ client, addresses: { priceGuard: GUARD }, cursors: at('priceGuard') }));
    const alert = scan.findings.find((f) => f.code === 'event-alert')!;
    expect(alert.severity).toBe('critical');
    expect(alert.detail).toContain('kind = SequencerFeed (5)');
    expect(alert.detail).toContain('executableAt = 2027-01-15T08:00:00.000Z');
  });

  it('says so when a setting is not one it knows', async () => {
    const { client } = fakeClient({
      logs: [
        {
          address: GUARD,
          eventName: 'ConfigSet',
          args: { kind: 200, subject: `0x${'0'.repeat(64)}`, value: `0x${'0'.repeat(64)}` },
          blockNumber: 999_500n,
          transactionHash: TX(1),
          logIndex: 0,
        },
      ],
    });
    const scan = await scanEvents(input({ client, addresses: { priceGuard: GUARD }, cursors: at('priceGuard') }));
    expect(scan.findings.find((f) => f.code === 'event-alert')!.detail).toContain('kind = NOT KNOWN to this watcher (200)');
  });

  it('lists the feeds a proposal would change, and counts the ones it leaves out', async () => {
    const change = { base: DIAMOND, quote: LIST, feed: FEED, pair: 'ETH / USD', heartbeat: 3600n };
    const { client } = fakeClient({
      logs: [
        {
          address: REGISTRY,
          eventName: 'ChangesProposed',
          args: {
            id: 9n,
            proposer: TIMELOCK,
            executableAt: 1_800_000_000n,
            directorySha256: `0x${'ab'.repeat(32)}`,
            directoryDate: 20261223,
            changes: Array.from({ length: 8 }, () => change),
          },
          blockNumber: 999_500n,
          transactionHash: TX(1),
          logIndex: 0,
        },
      ],
    });
    const scan = await scanEvents(input({ client, addresses: { feedRegistry: REGISTRY }, cursors: at('feedRegistry') }));
    const alert = scan.findings.find((f) => f.code === 'event-alert')!;
    expect(alert.severity).toBe('critical');
    expect(alert.detail).toContain('changes = 8 in all:');
    expect(alert.detail).toContain(`base ${DIAMOND} (diamond)`);
    expect(alert.detail).toContain('feed 0x00000000000000000000000000000000000000f1, pair ETH / USD');
    expect(alert.detail).toContain('and 2 more, in the transaction on chain');
    expect(alert.detail).toContain(`tx ${TX(1)}`);
  });

  it.each([
    ['Kind', 'oracle/PriceGuardState.sol', PRICE_GUARD_KINDS],
    ['Source', 'oracle/PriceGuardState.sol', SECOND_SOURCES],
    ['Kind', 'interfaces/IRateReference.sol', RATE_REFERENCE_KINDS],
  ])('names every %s of %s as the contract does', (name, file, names) => {
    const sol = readFileSync(new URL(`../../../contracts/src/${file}`, import.meta.url), 'utf8').replace(/\/\/.*$/gm, '');
    const body = new RegExp(`enum ${name} \\{([^}]*)\\}`).exec(sol)![1]!;
    expect([...body.matchAll(/\w+/g)].map((m) => m[0])).toEqual(names);
  });
});
