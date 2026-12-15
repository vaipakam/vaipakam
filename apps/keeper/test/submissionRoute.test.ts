/**
 * #3240 — the keeper's private submission route: every send on a chain with a
 * private endpoint is broadcast there, the same signed bytes fall back to the
 * ordinary RPC only where the operator allows it, and settings that cannot be
 * read send nothing.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPublicClient, createWalletClient, custom, keccak256, type Hex, type PublicClient } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  armSubmissionRoutes,
  describeSubmissionRoutes,
  providerDomain,
  PRIVATE_ROUTE_FLOOR_TTL_MS,
  readSubmissionRoutes,
  resetSubmissionRoutes,
  submissionRouteFor,
  mustSendUnseen,
  OPEN_TESTNET_CHAIN_IDS,
  pendingTxsArePublic,
  unseenSendRoute,
  withPrivateOnly,
  type PrivateRoute,
} from '../src/submissionRoute';
import {
  broadcastSigned,
  FLOOR_TTL_MS,
  isDefinitiveRejection,
  isSendPastDeadline,
  resetSubmissionQueues,
  setPrivateSubmissionClientForTest,
  chooseNonce,
  heldUnminedNonces,
  SubmissionRouteUnread,
  withSubmissionSlot,
} from '../src/submissionQueue';
import { memoryNonceReservations, type NonceReservations } from '../src/privateNonce';
import { armHeldFence } from './helpers/epochFence';
import { LeaseLapsedBeforeBroadcast, runUnderLeaseFence } from '../src/signingGuard';

const FAR = Number.MAX_SAFE_INTEGER;
const URL_ETH = 'https://rpc.example.org/fast?key=SECRET';
const account = privateKeyToAccount(`0x${'11'.repeat(32)}` as Hex);
// A real signed transaction at nonce 0, so the nonce the record takes is read
// from the bytes as it is in production.
let RAW: Hex;
beforeAll(async () => {
  RAW = await account.signTransaction({
    chainId: 1,
    nonce: 0,
    type: 'eip1559',
    to: account.address,
    gas: 21_000n,
    maxFeePerGas: 1n,
    maxPriorityFeePerGas: 1n,
  });
});

afterEach(() => {
  resetSubmissionRoutes();
  resetSubmissionQueues();
  vi.restoreAllMocks();
});

describe('readSubmissionRoutes', () => {
  it('reads no private route from unset settings', () => {
    expect(readSubmissionRoutes(undefined, undefined)).toEqual({ routes: new Map() });
    expect(submissionRouteFor(readSubmissionRoutes('', ''), 1)).toEqual({ kind: 'public' });
  });

  it('reads one route per chain, with its fallback where the list names it', () => {
    const r = readSubmissionRoutes(` 1=${URL_ETH}, 56=https://bsc.example.net/ `, '1');
    expect(submissionRouteFor(r, 1)).toMatchObject({ kind: 'private', endpoints: [{ host: 'example.org', method: 'eth_sendRawTransaction' }], fallback: true, publicAfterMs: 60_000 });
    expect(submissionRouteFor(r, 56)).toMatchObject({ kind: 'private', endpoints: [{ host: 'example.net' }], fallback: false });
    expect(submissionRouteFor(r, 8453)).toEqual({ kind: 'public' });
  });

  it('refuses a value it cannot read, by position, without echoing it', () => {
    const cases: [string, string, string][] = [
      ['1', '', 'entry 1 of 1 is not <chainId>=<URL>'],
      ['x=https://a.example', '', 'does not start with a chain id'],
      [`1=${URL_ETH},1=${URL_ETH}`, '', 'names one endpoint twice for chain 1'],
      ['1=not a url', '', 'is not a URL'],
      ['1=http://rpc.example.org/SECRET', '', 'is not an https URL'],
      [`1=${URL_ETH}`, '56', 'names chain 56, which has no private route'],
      [`1=${URL_ETH}`, 'one', 'entry 1 of 1 is not a chain id'],
      [`1/eth_sendBundle=${URL_ETH}`, '', 'names a method other than eth_sendRawTransaction or eth_sendPrivateTransaction'],
      [`x/eth_sendPrivateTransaction=${URL_ETH}`, '', 'does not start with a chain id'],
    ];
    for (const [rpcs, fallback, why] of cases) {
      const r = readSubmissionRoutes(rpcs, fallback);
      expect('unread' in r && r.unread, rpcs).toContain(why);
      expect(JSON.stringify(r)).not.toContain('SECRET');
    }
  });

  it('names every served chain\'s route, and a private route for a chain not served, with the provider domain only', () => {
    const r = readSubmissionRoutes(`1=${URL_ETH},56=https://bsc.example.net/`, '1');
    const line = describeSubmissionRoutes(r, [{ id: 1, name: 'Ethereum' }, { id: 8453, name: 'Base' }]);
    expect(line).toBe(
      'Ethereum(1) private via example.org, falling back to the public RPC when every private endpoint fails or 60 s after an accepted send is still unmined; Base(8453) public RPC; a private route is set for chain 56, which this tick does not serve',
    );
    expect(line).not.toContain('SECRET');
    expect(describeSubmissionRoutes(readSubmissionRoutes('bad', ''), [])).toMatch(/^nothing is sent on any chain/);
  });
});

/** A client whose `eth_sendRawTransaction` runs `send`. */
function rpc(send: () => Promise<unknown>, calls: string[], name: string) {
  return custom({
    async request({ method }: { method: string }) {
      if (method === 'eth_sendRawTransaction') {
        calls.push(name);
        return send();
      }
      if (method === 'eth_chainId') return '0x1';
      if (method === 'eth_getTransactionCount') return '0x0';
      throw new Error(`unexpected ${method}`);
    },
  });
}

function setup(opts: { fallback: boolean; priv: () => Promise<unknown>; pub?: () => Promise<unknown>; reservations?: NonceReservations }) {
  const calls: string[] = [];
  const reservations = opts.reservations ?? memoryNonceReservations();
  armSubmissionRoutes(readSubmissionRoutes(`1=${URL_ETH}`, opts.fallback ? '1' : ''), reservations);
  const route = submissionRouteFor(readSubmissionRoutes(`1=${URL_ETH}`, ''), 1) as PrivateRoute;
  setPrivateSubmissionClientForTest(route.endpoints[0].url, createPublicClient({ transport: rpc(opts.priv, calls, 'private') }) as PublicClient);
  const wallet = createWalletClient({ account, transport: rpc(opts.pub ?? (async () => keccak256(RAW)), calls, 'public') });
  return { calls, wallet, reservations };
}

const rpcRefusal = () => Object.assign(new Error('priority fee too low'), { code: -32000 });
const lost = () => new Error('socket hang up');

describe('broadcastSigned', () => {
  it('sends through the ordinary RPC on a chain with no private route', async () => {
    const calls: string[] = [];
    const wallet = createWalletClient({ account, transport: rpc(async () => keccak256(RAW), calls, 'public') });
    await broadcastSigned(wallet, 8453, RAW, FAR);
    expect(calls).toEqual(['public']);
  });

  it('sends through the private endpoint, and never the ordinary RPC, on a chain with one', async () => {
    const s = setup({ fallback: false, priv: async () => keccak256(RAW) });
    expect(await broadcastSigned(s.wallet, 1, RAW, FAR)).toBe(keccak256(RAW));
    expect(s.calls).toEqual(['private']);
  });

  it('without a fallback, a failed private send is a failed send', async () => {
    const s = setup({ fallback: false, priv: async () => { throw rpcRefusal(); } });
    await expect(broadcastSigned(s.wallet, 1, RAW, FAR)).rejects.toThrow();
    expect(s.calls).toEqual(['private']);
  });

  it('with a fallback, the same signed bytes go to the ordinary RPC', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const s = setup({ fallback: true, priv: async () => { throw rpcRefusal(); } });
    expect(await broadcastSigned(s.wallet, 1, RAW, FAR)).toBe(keccak256(RAW));
    expect(s.calls).toEqual(['private', 'public']);
    expect(warn.mock.calls.join(' ')).not.toContain('SECRET');
  });

  it('when a private send that may have relayed is followed by a refused fallback, the possibly-relayed error is thrown', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const s = setup({ fallback: true, priv: async () => { throw lost(); }, pub: async () => { throw rpcRefusal(); } });
    const err = await broadcastSigned(s.wallet, 1, RAW, FAR).catch((e: unknown) => e);
    // Not definitive: the slot keeps the nonce reserved.
    expect(isDefinitiveRejection(err)).toBe(false);
  });

  it('settings that cannot be read refuse the send at its turn, before the nonce is read', async () => {
    armSubmissionRoutes(readSubmissionRoutes('garbage', ''));
    const calls: string[] = [];
    const wallet = createWalletClient({ account, transport: rpc(async () => keccak256(RAW), calls, 'public') });
    const send = vi.fn();
    const err = await withSubmissionSlot(wallet, 8453, account.address, Number.MAX_SAFE_INTEGER, send).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SubmissionRouteUnread);
    expect(isDefinitiveRejection(err)).toBe(true);
    expect(send).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });
});

describe('the remembered nonce on a private route', () => {
  it('outranks the pending count for longer than on a public route', async () => {
    expect(PRIVATE_ROUTE_FLOOR_TTL_MS).toBeGreaterThan(6 * 60_000);
    armHeldFence();
    armSubmissionRoutes(readSubmissionRoutes(`1=${URL_ETH}`, ''), memoryNonceReservations());
    const wallet = createWalletClient({ account, transport: rpc(async () => '0x', [], 'public') });
    let t = 0;
    const now = () => t;
    const nonces: number[] = [];
    for (const [chain, at] of [[1, 0], [1, FLOOR_TTL_MS + 1], [8453, 0], [8453, FLOOR_TTL_MS + 1]] as const) {
      t = at;
      await withSubmissionSlot(wallet, chain, account.address, Number.MAX_SAFE_INTEGER, async (nonce, signed) => {
        signed();
        nonces.push(nonce);
      }, now);
    }
    // The pending count always reads 0. On the private chain the second send
    // still takes nonce 1; on the public chain the floor has expired.
    expect(nonces).toEqual([0, 1, 0, 0]);
  });
});

describe('the private nonce record (Codex #3275 r1)', () => {
  const key = `1:${account.address.toLowerCase()}`;
  const row = (nonce: number) => `${key}:${nonce}`;

  it('is written before the private broadcast leaves the process', async () => {
    const reservations = memoryNonceReservations();
    let seen: unknown;
    const s = setup({
      fallback: false,
      reservations,
      priv: async () => {
        seen = reservations.rows.has(row(0));
        return keccak256(RAW);
      },
    });
    await broadcastSigned(s.wallet, 1, RAW, FAR);
    expect(seen).toBe(true);
  });

  it('is released when the private endpoint refuses outright, and kept when the answer is lost', async () => {
    const refused = setup({ fallback: false, priv: async () => { throw rpcRefusal(); } });
    await broadcastSigned(refused.wallet, 1, RAW, FAR).catch(() => {});
    // No earlier row: removed again.
    expect(refused.reservations.rows.size).toBe(0);
    const unknown = setup({ fallback: false, priv: async () => { throw lost(); } });
    await broadcastSigned(unknown.wallet, 1, RAW, FAR).catch(() => {});
    expect(unknown.reservations.rows.has(row(0))).toBe(true);
  });

  it('a refused send restores the earlier record with its own timestamp, so a gap ages out (Codex #3275 r2)', async () => {
    const reservations = memoryNonceReservations();
    reservations.rows.set(row(0), 1234);
    const s = setup({ fallback: false, reservations, priv: async () => { throw rpcRefusal(); } });
    await broadcastSigned(s.wallet, 1, RAW, FAR).catch(() => {});
    expect(reservations.rows.get(row(0))).toBe(1234);
  });

  it('a deadline that passes while the record is written sends nothing, and releases the record (Codex #3275 r2)', async () => {
    const reservations = memoryNonceReservations();
    let t = 0;
    const slow: NonceReservations = {
      read: (n, a) => reservations.read(n, a),
      write: async (n, a, nonce, at) => {
        t = 100;
        await reservations.write(n, a, nonce, at);
      },
      prune: (n, a, b) => reservations.prune(n, a, b),
    };
    const s = setup({ fallback: true, reservations: slow, priv: async () => keccak256(RAW) });
    const err = await broadcastSigned(s.wallet, 1, RAW, 50, () => t).catch((e: unknown) => e);
    expect(isSendPastDeadline(err)).toBe(true);
    expect(isDefinitiveRejection(err)).toBe(true);
    expect(s.calls).toEqual([]);
    expect(reservations.rows.size).toBe(0);
  });

  it('a record that cannot be written sends nothing', async () => {
    const failing: NonceReservations = {
      read: async () => [],
      write: async () => { throw new Error('D1 unavailable'); },
      prune: async () => {},
    };
    const s = setup({ fallback: true, reservations: failing, priv: async () => keccak256(RAW) });
    const err = await broadcastSigned(s.wallet, 1, RAW, FAR).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SubmissionRouteUnread);
    expect(s.calls).toEqual([]);
  });

  it('a record that cannot be read refuses the send before it is signed', async () => {
    armHeldFence();
    const failing: NonceReservations = {
      read: async () => { throw new Error('D1 unavailable'); },
      write: async () => {},
      prune: async () => {},
    };
    armSubmissionRoutes(readSubmissionRoutes(`1=${URL_ETH}`, ''), failing);
    const wallet = createWalletClient({ account, transport: rpc(async () => '0x', [], 'public') });
    const send = vi.fn();
    const err = await withSubmissionSlot(wallet, 1, account.address, Number.MAX_SAFE_INTEGER, send).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SubmissionRouteUnread);
    expect(send).not.toHaveBeenCalled();
  });

  it('after a restart, the next send skips the nonce a private send still holds', async () => {
    armHeldFence();
    const reservations = memoryNonceReservations();
    for (const n of [0, 1, 2, 3]) reservations.rows.set(row(n), Date.now());
    // A fresh process: no in-memory floor, the pending count reads 0.
    resetSubmissionQueues();
    armSubmissionRoutes(readSubmissionRoutes(`1=${URL_ETH}`, ''), reservations);
    const wallet = createWalletClient({ account, transport: rpc(async () => '0x', [], 'public') });
    let got = -1;
    await withSubmissionSlot(wallet, 1, account.address, Number.MAX_SAFE_INTEGER, async (nonce, signed) => {
      signed();
      got = nonce;
    });
    expect(got).toBe(4);
  });

  it('a route switched back to public still honours a pending private reservation (Codex #3275 r4)', async () => {
    armHeldFence();
    const reservations = memoryNonceReservations();
    reservations.rows.set(row(0), Date.now());
    resetSubmissionQueues();
    // The operator removed chain 1's private entry and restarted.
    armSubmissionRoutes(readSubmissionRoutes('', ''), reservations);
    const wallet = createWalletClient({ account, transport: rpc(async () => '0x', [], 'public') });
    let got = -1;
    await withSubmissionSlot(wallet, 1, account.address, Number.MAX_SAFE_INTEGER, async (nonce, signed) => {
      signed();
      got = nonce;
    });
    expect(got).toBe(1);
  });

  it('public successors of a private gap advance the reservation inside its window (Codex #3275 r5)', async () => {
    armHeldFence();
    const reservations = memoryNonceReservations();
    const start = Date.now();
    reservations.rows.set(row(0), start);
    resetSubmissionQueues();
    armSubmissionRoutes(readSubmissionRoutes('', ''), reservations);
    // The pending count stays 0: private nonce 0 has not landed.
    const wallet = createWalletClient({ account, transport: rpc(async () => '0x', [], 'public') });
    let t = start;
    const nonces: number[] = [];
    for (const at of [start, start + FLOOR_TTL_MS + 1_000]) {
      t = at;
      await withSubmissionSlot(wallet, 1, account.address, FAR, async (nonce, signed) => {
        signed();
        nonces.push(nonce);
        const raw = await account.signTransaction({ chainId: 1, nonce, type: 'eip1559', to: account.address, gas: 21_000n, maxFeePerGas: 1n, maxPriorityFeePerGas: 1n });
        await broadcastSigned(wallet, 1, raw, FAR, () => t);
      }, () => t);
    }
    expect(nonces).toEqual([1, 2]);
    // Each successor has its own row; the gap keeps its own time, so it still ages out.
    expect(reservations.rows.get(row(0))).toBe(start);
    expect(reservations.rows.has(row(1)) && reservations.rows.has(row(2))).toBe(true);
  });

  it('accepted private successors never postpone a gap past one window (Codex #3275 r7)', async () => {
    armHeldFence();
    const reservations = memoryNonceReservations();
    const start = Date.now();
    // A crash after reserving nonce 0, before it was broadcast.
    reservations.rows.set(row(0), start);
    resetSubmissionQueues();
    armSubmissionRoutes(readSubmissionRoutes(`1=${URL_ETH}`, ''), reservations);
    // The endpoint accepts every future nonce; the pending count stays 0.
    setPrivateSubmissionClientForTest(
      (submissionRouteFor(readSubmissionRoutes(`1=${URL_ETH}`, ''), 1) as PrivateRoute).endpoints[0].url,
      createPublicClient({ transport: rpc(async () => keccak256(RAW), [], 'private') }) as PublicClient,
    );
    const wallet = createWalletClient({ account, transport: rpc(async () => '0x', [], 'public') });
    let t = start;
    const nonces: number[] = [];
    for (let at = start; at <= start + PRIVATE_ROUTE_FLOOR_TTL_MS + 61_000; at += 61_000) {
      t = at;
      await withSubmissionSlot(wallet, 1, account.address, FAR, async (nonce, signed) => {
        signed();
        nonces.push(nonce);
        const raw = await account.signTransaction({ chainId: 1, nonce, type: 'eip1559', to: account.address, gas: 21_000n, maxFeePerGas: 1n, maxPriorityFeePerGas: 1n });
        await broadcastSigned(wallet, 1, raw, FAR, () => t);
      }, () => t);
    }
    // The window stayed the gap's, so once it passed the slot filled nonce 0.
    expect(nonces[0]).toBe(1);
    expect(nonces[nonces.length - 1]).toBe(0);
  });

  it('recovering an expired gap keeps the protection of a newer send behind it (Codex #3275 r8)', async () => {
    armHeldFence();
    const reservations = memoryNonceReservations();
    const start = Date.now();
    // Nonce 0 reserved and never sent; nonce 1 sent privately at 400 s.
    reservations.rows.set(row(0), start);
    reservations.rows.set(row(1), start + 400_000);
    resetSubmissionQueues();
    armSubmissionRoutes(readSubmissionRoutes(`1=${URL_ETH}`, ''), reservations);
    setPrivateSubmissionClientForTest(
      (submissionRouteFor(readSubmissionRoutes(`1=${URL_ETH}`, ''), 1) as PrivateRoute).endpoints[0].url,
      createPublicClient({ transport: rpc(async () => keccak256(RAW), [], 'private') }) as PublicClient,
    );
    const wallet = createWalletClient({ account, transport: rpc(async () => '0x', [], 'public') });
    // A restart at 420 s: nonce 0 has aged out, nonce 1 has not.
    const t = start + 420_000;
    const nonces: number[] = [];
    for (let i = 0; i < 2; i++) {
      await withSubmissionSlot(wallet, 1, account.address, FAR, async (nonce, signed) => {
        signed();
        nonces.push(nonce);
        const raw = await account.signTransaction({ chainId: 1, nonce, type: 'eip1559', to: account.address, gas: 21_000n, maxFeePerGas: 1n, maxPriorityFeePerGas: 1n });
        await broadcastSigned(wallet, 1, raw, FAR, () => t);
      }, () => t);
    }
    expect(nonces).toEqual([0, 2]);
  });

  it('counts recent recorded nonces above the mined count as held, for the pending-action hold (Codex #3275 r9)', async () => {
    const reservations = memoryNonceReservations();
    const t = Date.now();
    reservations.rows.set(row(3), t);
    reservations.rows.set(row(4), t - PRIVATE_ROUTE_FLOOR_TTL_MS - 1);
    reservations.rows.set(row(1), t);
    resetSubmissionQueues();
    armSubmissionRoutes(readSubmissionRoutes(`1=${URL_ETH}`, ''), reservations);
    // Nonce 1 is mined (count 2), nonce 4's row has expired: only 3 is held.
    expect(await heldUnminedNonces(1, account.address, 2, () => t)).toBe(1);
    const { keeperTxPending } = await import('../src/keeperSend');
    const client = { getTransactionCount: async () => 2 };
    expect(await keeperTxPending(client as never, account.address, 1)).toBe('keeper-tx-pending (1 unmined)');
    expect(await keeperTxPending(client as never, account.address, 8453)).toBeNull();
  });

  it('a deadline that passes during a refused private attempt skips the public fallback (Codex #3275 r9)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let t = 0;
    const refused = setup({ fallback: true, priv: async () => { t = 100; throw rpcRefusal(); } });
    const err = await broadcastSigned(refused.wallet, 1, RAW, 50, () => t).catch((e: unknown) => e);
    expect(isSendPastDeadline(err)).toBe(true);
    expect(refused.calls).toEqual(['private']);
    expect(refused.reservations.rows.size).toBe(0);
    t = 0;
    const lostOne = setup({ fallback: true, priv: async () => { t = 100; throw lost(); } });
    const err2 = await broadcastSigned(lostOne.wallet, 1, RAW, 50, () => t).catch((e: unknown) => e);
    // May have relayed: its outcome stays unknown and its nonce stays held.
    expect(isDefinitiveRejection(err2)).toBe(false);
    expect(lostOne.calls).toEqual(['private']);
    expect(lostOne.reservations.rows.has(row(0))).toBe(true);
  });

  it('takes the lowest nonce at or above the pending count that no recent send holds', () => {
    expect(chooseNonce(5, new Set())).toBe(5);
    expect(chooseNonce(5, new Set([5, 6]))).toBe(7);
    expect(chooseNonce(5, new Set([6, 7]))).toBe(5);
    expect(chooseNonce(5, new Set([3, 4]))).toBe(5);
  });

  it('a deadline that passes while a public send reads the record sends nothing (Codex #3275 r6)', async () => {
    const calls: string[] = [];
    let t = 0;
    const slowRead: NonceReservations = {
      read: async () => {
        t = 100;
        return [];
      },
      write: async () => {},
      prune: async () => {},
    };
    armSubmissionRoutes(readSubmissionRoutes('', ''), slowRead);
    const wallet = createWalletClient({ account, transport: rpc(async () => keccak256(RAW), calls, 'public') });
    const err = await broadcastSigned(wallet, 1, RAW, 50, () => t).catch((e: unknown) => e);
    expect(isSendPastDeadline(err)).toBe(true);
    expect(calls).toEqual([]);
  });

  it('a public send with no live reservation writes nothing', async () => {
    const reservations = memoryNonceReservations();
    armSubmissionRoutes(readSubmissionRoutes('', ''), reservations);
    const wallet = createWalletClient({ account, transport: rpc(async () => keccak256(RAW), [], 'public') });
    await broadcastSigned(wallet, 1, RAW, FAR);
    expect(reservations.rows.size).toBe(0);
  });

  it('a private route armed without a record sends nothing', async () => {
    armHeldFence();
    armSubmissionRoutes(readSubmissionRoutes(`1=${URL_ETH}`, ''));
    const wallet = createWalletClient({ account, transport: rpc(async () => '0x', [], 'public') });
    const send = vi.fn();
    const err = await withSubmissionSlot(wallet, 1, account.address, Number.MAX_SAFE_INTEGER, send).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SubmissionRouteUnread);
    expect(send).not.toHaveBeenCalled();
  });
});

describe('the provider domain a log may name (Codex #3275 r3)', () => {
  it('drops every label but the last two, so a key in a subdomain is never logged', () => {
    expect(providerDomain('rpc.flashbots.net')).toBe('flashbots.net');
    expect(providerDomain('SECRETKEY123.rpc.example.org')).toBe('example.org');
    expect(providerDomain('localhost')).toBe('localhost');
    expect(providerDomain('10.0.0.1')).toBe('10.0.0.1');
  });

  it('the route and its per-tick line carry only that domain', () => {
    const routes = readSubmissionRoutes('1=https://SECRETKEY123.rpc.example.org/x', '');
    expect(describeSubmissionRoutes(routes, [{ id: 1, name: 'eth' } as never])).not.toContain('SECRETKEY123');
  });
});

describe('a secret that is set but cannot be read', () => {
  it('reads as unread, not as absent, and refuses every send', () => {
    const routes = readSubmissionRoutes({ secretReadFailed: true }, '');
    expect('unread' in submissionRouteFor(routes, 8453)).toBe(true);
  });
});

describe('the private broadcast through a capped pass', () => {
  it('goes through the pass\'s own fetch', async () => {
    const reservations = memoryNonceReservations();
    armSubmissionRoutes(readSubmissionRoutes(`1=${URL_ETH}`, ''), reservations);
    const fetchFn = vi.fn(async () =>
      new Response(JSON.stringify({ jsonrpc: '2.0', id: 0, result: keccak256(RAW) }), { headers: { 'content-type': 'application/json' } }),
    );
    const { queuedWallet } = await import('../src/submissionQueue');
    const wallet = queuedWallet(
      createWalletClient({ account, transport: rpc(async () => keccak256(RAW), [], 'public') }),
      1,
      Number.MAX_SAFE_INTEGER,
      fetchFn as unknown as typeof fetch,
    );
    expect(await broadcastSigned(wallet, 1, RAW, FAR)).toBe(keccak256(RAW));
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});

describe('#3408 — several endpoints per chain, the provider method and the stated public time', () => {
  it('keeps a chain\'s endpoints in the order written, each with its method', () => {
    const r = readSubmissionRoutes(
      `1/eth_sendPrivateTransaction=https://eth.provider.example/v2/SECRET, 1=https://a.free.example/, 56=https://b.example/, 1=https://c.free.example/`,
      '1',
      '90',
    );
    const route = submissionRouteFor(r, 1) as PrivateRoute;
    expect(route.endpoints.map((e) => [e.host, e.method])).toEqual([
      ['provider.example', 'eth_sendPrivateTransaction'],
      ['free.example', 'eth_sendRawTransaction'],
      ['free.example', 'eth_sendRawTransaction'],
    ]);
    expect(route.publicAfterMs).toBe(90_000);
    const line = describeSubmissionRoutes(r, [{ id: 1, name: 'Ethereum' }]);
    expect(line).toContain('private via provider.example (eth_sendPrivateTransaction), then free.example, then free.example');
    expect(line).toContain('90 s after an accepted send is still unmined');
    expect(line).not.toContain('SECRET');
  });

  it('reads the public time by its bounds and refuses anything else, sending nothing', () => {
    for (const bad of ['23', '181', '300', '1.5', '60s', '-60']) {
      const r = readSubmissionRoutes(`1=${URL_ETH}`, '1', bad);
      expect('unread' in r && r.unread, bad).toContain('PRIVATE_TX_PUBLIC_AFTER_SECONDS');
    }
    expect((submissionRouteFor(readSubmissionRoutes(`1=${URL_ETH}`, '1', '24'), 1) as PrivateRoute).publicAfterMs).toBe(24_000);
    expect((submissionRouteFor(readSubmissionRoutes(`1=${URL_ETH}`, '1', ' 180 '), 1) as PrivateRoute).publicAfterMs).toBe(180_000);
  });

  it('a chain with no fallback names no public time in its line', () => {
    const line = describeSubmissionRoutes(readSubmissionRoutes(`1=${URL_ETH}`, '', '90'), [{ id: 1, name: 'Ethereum' }]);
    expect(line).toBe('Ethereum(1) private via example.org, no fallback');
  });
});

const URL_A = 'https://a.example.org/KEY_A';
const URL_B = 'https://b.example.net/KEY_B';

/** A client that answers `eth_sendRawTransaction` and `eth_sendPrivateTransaction`
 *  with `send`, noting each call's method and params. */
function privateRpc(send: () => Promise<unknown>, calls: { name: string; method: string; params: unknown }[], name: string) {
  return custom({
    async request({ method, params }: { method: string; params?: unknown }) {
      if (method === 'eth_sendRawTransaction' || method === 'eth_sendPrivateTransaction') {
        calls.push({ name, method, params });
        return send();
      }
      if (method === 'eth_chainId') return '0x1';
      throw new Error(`unexpected ${method}`);
    },
  });
}

function setupTwo(opts: {
  rpcs?: string;
  fallback: boolean;
  a: () => Promise<unknown>;
  b: () => Promise<unknown>;
  pub?: () => Promise<unknown>;
}) {
  const calls: { name: string; method: string; params: unknown }[] = [];
  const accepted: unknown[] = [];
  const alerts: string[] = [];
  const rpcs = opts.rpcs ?? `1=${URL_A},1=${URL_B}`;
  const routes = readSubmissionRoutes(rpcs, opts.fallback ? '1' : '');
  armSubmissionRoutes(routes, memoryNonceReservations(), {
    privateAccepted: async (send) => {
      accepted.push(send);
    },
    publicFallback: async (_chainId, line) => {
      alerts.push(line);
    },
  });
  const [a, b] = (submissionRouteFor(routes, 1) as PrivateRoute).endpoints;
  setPrivateSubmissionClientForTest(a.url, createPublicClient({ transport: privateRpc(opts.a, calls, 'a') }) as PublicClient);
  setPrivateSubmissionClientForTest(b.url, createPublicClient({ transport: privateRpc(opts.b, calls, 'b') }) as PublicClient);
  const pubCalls: string[] = [];
  const wallet = createWalletClient({ account, transport: rpc(opts.pub ?? (async () => keccak256(RAW)), pubCalls, 'public') });
  return { calls, accepted, alerts, wallet, pubCalls };
}

describe('#3408 — the private broadcast over several endpoints', () => {
  it('tries the next endpoint, with the same signed bytes, when the first refuses', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const s = setupTwo({ fallback: false, a: async () => { throw rpcRefusal(); }, b: async () => keccak256(RAW) });
    expect(await broadcastSigned(s.wallet, 1, RAW, FAR)).toBe(keccak256(RAW));
    expect(s.calls.map((c) => c.name)).toEqual(['a', 'b']);
    expect(s.calls.map((c) => (c.params as unknown[])[0])).toEqual([RAW, RAW]);
    expect(s.pubCalls).toEqual([]);
  });

  it('calls the provider method with the signed bytes in tx, asking for fast inclusion', async () => {
    const s = setupTwo({
      rpcs: `1/eth_sendPrivateTransaction=${URL_A},1=${URL_B}`,
      fallback: false,
      a: async () => keccak256(RAW),
      b: async () => keccak256(RAW),
    });
    expect(await broadcastSigned(s.wallet, 1, RAW, FAR)).toBe(keccak256(RAW));
    expect(s.calls).toEqual([{ name: 'a', method: 'eth_sendPrivateTransaction', params: [{ tx: RAW, preferences: { fast: true } }] }]);
  });

  it('reports the hash the bytes determine, and says so, when an endpoint answers something else', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const s = setupTwo({ fallback: false, a: async () => '0xdeadbeef', b: async () => keccak256(RAW) });
    expect(await broadcastSigned(s.wallet, 1, RAW, FAR)).toBe(keccak256(RAW));
    expect(warn.mock.calls.join(' ')).toContain('answered something other than its hash');
  });

  it('records an accepted send only where the chain allows a public fallback', async () => {
    const withFallback = setupTwo({ fallback: true, a: async () => keccak256(RAW), b: async () => keccak256(RAW) });
    await broadcastSigned(withFallback.wallet, 1, RAW, FAR);
    expect(withFallback.accepted).toEqual([
      expect.objectContaining({ chainId: 1, address: account.address, nonce: 0, hash: keccak256(RAW), serialized: RAW }),
    ]);
    resetSubmissionRoutes();
    resetSubmissionQueues();
    const without = setupTwo({ fallback: false, a: async () => keccak256(RAW), b: async () => keccak256(RAW) });
    await broadcastSigned(without.wallet, 1, RAW, FAR);
    expect(without.accepted).toEqual([]);
  });

  it('records when the nonce was reserved apart from when the send was accepted, so the fallback keeps to the reservation', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let t = 1_000_000;
    const s = setupTwo({
      fallback: true,
      a: async () => {
        t += 8_000;
        throw rpcRefusal();
      },
      b: async () => keccak256(RAW),
    });
    await broadcastSigned(s.wallet, 1, RAW, FAR, () => t);
    expect(s.accepted).toEqual([expect.objectContaining({ reservedAtMs: 1_000_000, atMs: 1_008_000 })]);
  });

  it('a record that cannot be written never fails a send that went out, and says what it costs', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const routes = readSubmissionRoutes(`1=${URL_A}`, '1');
    armSubmissionRoutes(routes, memoryNonceReservations(), {
      privateAccepted: async () => { throw new Error('d1 down'); },
      publicFallback: async () => {},
    });
    setPrivateSubmissionClientForTest((submissionRouteFor(routes, 1) as PrivateRoute).endpoints[0].url,
      createPublicClient({ transport: privateRpc(async () => keccak256(RAW), [], 'a') }) as PublicClient);
    const wallet = createWalletClient({ account, transport: rpc(async () => keccak256(RAW), [], 'public') });
    expect(await broadcastSigned(wallet, 1, RAW, FAR)).toBe(keccak256(RAW));
    expect(warn.mock.calls.join(' ')).toContain('will not be sent through the public RPC');
  });

  it('when every endpoint fails and the chain allows it, the same bytes go public and the operator is told', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const s = setupTwo({ fallback: true, a: async () => { throw rpcRefusal(); }, b: async () => { throw lost(); } });
    expect(await broadcastSigned(s.wallet, 1, RAW, FAR)).toBe(keccak256(RAW));
    expect(s.calls.map((c) => c.name)).toEqual(['a', 'b']);
    expect(s.pubCalls).toEqual(['public']);
    await Promise.resolve();
    expect(s.alerts).toEqual([expect.stringContaining(`every private endpoint failed, so the same signed transaction ${keccak256(RAW)} was sent through the public RPC`)]);
    // An accepted public copy is not a private send to watch.
    expect(s.accepted).toEqual([]);
  });

  it('when every endpoint fails without a fallback, an attempt that may have relayed is what is thrown', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const s = setupTwo({ fallback: false, a: async () => { throw lost(); }, b: async () => { throw rpcRefusal(); } });
    const err = await broadcastSigned(s.wallet, 1, RAW, FAR).catch((e: unknown) => e);
    expect(isDefinitiveRejection(err)).toBe(false);
    expect(s.pubCalls).toEqual([]);
  });

  it('a deadline that passes after a refused first endpoint defers the send, releasing the nonce', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let t = 0;
    const s = setupTwo({ fallback: true, a: async () => { t = 100; throw rpcRefusal(); }, b: async () => keccak256(RAW) });
    const err = await broadcastSigned(s.wallet, 1, RAW, 50, () => t).catch((e: unknown) => e);
    expect(isSendPastDeadline(err)).toBe(true);
    expect(s.calls.map((c) => c.name)).toEqual(['a']);
  });

  it('a deadline that passes after a first endpoint that may have relayed throws that attempt, keeping the nonce', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let t = 0;
    const s = setupTwo({ fallback: true, a: async () => { t = 100; throw lost(); }, b: async () => keccak256(RAW) });
    const err = await broadcastSigned(s.wallet, 1, RAW, 50, () => t).catch((e: unknown) => e);
    expect(isSendPastDeadline(err)).toBe(false);
    expect(isDefinitiveRejection(err)).toBe(false);
    expect(s.calls.map((c) => c.name)).toEqual(['a']);
  });
});

describe('#4320 — the lease is asked again at the broadcast seam (Codex #4331 r1)', () => {
  /** A fence whose lease lapses when `lapse()` is called. */
  function fence() {
    let held = true;
    return {
      lapse: () => {
        held = false;
      },
      fence: {
        renew: async () => ({ held: true as const }),
        beforeBroadcast: async () => (held ? { held: true as const } : { held: false as const, reason: 'the lease margin passed' }),
      },
    };
  }

  it('sends nothing when the lease lapses while the nonce record is read, and releases the row', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const f = fence();
    const inner = memoryNonceReservations();
    const slow: NonceReservations = {
      read: async (c, a) => {
        f.lapse();
        return inner.read(c, a);
      },
      write: (c, a, n, t) => inner.write(c, a, n, t),
      prune: (c, a, t) => inner.prune(c, a, t),
    };
    const s = setup({ fallback: true, priv: async () => keccak256(RAW), reservations: slow });
    const err = await runUnderLeaseFence(f.fence, () => broadcastSigned(s.wallet, 1, RAW, FAR)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LeaseLapsedBeforeBroadcast);
    expect(s.calls).toEqual([]);
    expect(await inner.read(1, account.address)).toEqual([]);
  });

  it('tries no further endpoint and no public fallback once the lease lapses between attempts', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const f = fence();
    const s = setupTwo({
      fallback: true,
      a: async () => {
        f.lapse();
        throw rpcRefusal();
      },
      b: async () => keccak256(RAW),
    });
    const err = await runUnderLeaseFence(f.fence, () => broadcastSigned(s.wallet, 1, RAW, FAR)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LeaseLapsedBeforeBroadcast);
    expect(s.calls.map((c) => c.name)).toEqual(['a']);
    expect(s.pubCalls).toEqual([]);
  });

  it('keeps the error of an attempt that may have relayed, not the lapse', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const f = fence();
    const s = setupTwo({
      fallback: true,
      a: async () => {
        f.lapse();
        throw lost();
      },
      b: async () => keccak256(RAW),
    });
    const err = await runUnderLeaseFence(f.fence, () => broadcastSigned(s.wallet, 1, RAW, FAR)).catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(LeaseLapsedBeforeBroadcast);
    expect(isDefinitiveRejection(err)).toBe(false);
    expect(s.calls.map((c) => c.name)).toEqual(['a']);
    expect(s.pubCalls).toEqual([]);
  });
});

describe('#4451 — sends that go only by a private route', () => {
  it('counts every network as showing pending transactions except the single-sequencer ones', () => {
    for (const id of [8453, 84532, 42161, 421614, 10, 11155420, 31337]) expect(pendingTxsArePublic(id)).toBe(false);
    for (const id of [1, 11155111, 56, 97, 137, 1101, 999_999]) expect(pendingTxsArePublic(id)).toBe(true);
  });

  it('lets only BNB Chain testnet send in the open, from a fixed list in code (PRC-528)', () => {
    for (const id of [8453, 84532, 42161, 421614]) expect(mustSendUnseen(id)).toBe(false);
    for (const id of [1, 56, 137, 1101, 999_999, 11155111, 97]) expect(mustSendUnseen(id)).toBe(true);
    expect([...OPEN_TESTNET_CHAIN_IDS]).toEqual([97]);
    armSubmissionRoutes(readSubmissionRoutes('', ''), memoryNonceReservations());
    // The test network with no private route reads in the open.
    expect(unseenSendRoute(97)).toEqual({ how: 'open-testnet' });
    // Ethereum Sepolia is left out on purpose.
    expect(unseenSendRoute(11155111)).toMatchObject({ refused: expect.stringContaining('no private route') });
    expect(unseenSendRoute(84532)).toEqual({ how: 'open' });
    expect(unseenSendRoute(421614)).toEqual({ how: 'open' });
    // With a private route set there, the test network uses it.
    armSubmissionRoutes(readSubmissionRoutes(`97=${URL_ETH}`, ''), memoryNonceReservations());
    expect(unseenSendRoute(97)).toEqual({ how: 'private' });
  });

  it('refuses an open send on every main network that shows pending transactions (PRC-528)', () => {
    armSubmissionRoutes(readSubmissionRoutes('', ''), memoryNonceReservations());
    for (const id of [1, 56, 137, 1101, 43114, 250, 100, 999_999]) {
      expect(OPEN_TESTNET_CHAIN_IDS.has(id), String(id)).toBe(false);
      expect(unseenSendRoute(id), String(id)).toMatchObject({ refused: expect.stringContaining('no private route') });
    }
    // The single-sequencer main networks need no exception: their own route is not seen.
    for (const id of [8453, 42161, 10]) expect(unseenSendRoute(id)).toEqual({ how: 'open' });
  });

  it('says on the route line where a test network sends in the open (PRC-528)', () => {
    const r = readSubmissionRoutes('', '');
    const line = describeSubmissionRoutes(r, [{ id: 97, name: 'BNB testnet' }, { id: 56, name: 'BNB' }]);
    expect(line).toMatch(/BNB testnet\(97\)[^;]*a test network: sends that must not be seen pending go in the open here, PRC-528/);
    expect(line.split('; ')[1]).not.toContain('PRC-528');
  });

  it('says how an unseen send can go: open, private, or refused with the reason', () => {
    armSubmissionRoutes(readSubmissionRoutes(`1=${URL_ETH}`, '1'), memoryNonceReservations());
    expect(unseenSendRoute(8453)).toEqual({ how: 'open' });
    expect(unseenSendRoute(1)).toEqual({ how: 'private' });
    expect(unseenSendRoute(56)).toMatchObject({ refused: expect.stringContaining('no private route') });
    armSubmissionRoutes(readSubmissionRoutes('garbage', ''));
    expect(unseenSendRoute(1)).toMatchObject({ refused: expect.any(String) });
  });

  it('refuses a public route before anything is read, inside the scope only', async () => {
    const calls: string[] = [];
    const wallet = createWalletClient({ account, transport: rpc(async () => keccak256(RAW), calls, 'public') });
    const send = vi.fn();
    const err = await withPrivateOnly('a confidence reading', () =>
      withSubmissionSlot(wallet, 56, account.address, FAR, send),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SubmissionRouteUnread);
    expect(String(err)).toContain('a confidence reading goes only by a private route');
    expect(send).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
    // Outside the scope the same chain sends as before.
    await broadcastSigned(wallet, 56, RAW, FAR);
    expect(calls).toEqual(['public']);
  });

  it('never falls back to the public RPC, even on a chain whose route allows it', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const s = setupTwo({ fallback: true, a: async () => { throw rpcRefusal(); }, b: async () => { throw rpcRefusal(); } });
    await expect(withPrivateOnly('a confidence reading', () => broadcastSigned(s.wallet, 1, RAW, FAR))).rejects.toThrow();
    expect(s.pubCalls).toEqual([]);
    expect(s.alerts).toEqual([]);
    // The same failure outside the scope does fall back.
    await broadcastSigned(s.wallet, 1, RAW, FAR);
    expect(s.pubCalls).toEqual(['public']);
  });

  it('records no accepted send for a later public copy', async () => {
    const s = setupTwo({ fallback: true, a: async () => keccak256(RAW), b: async () => keccak256(RAW) });
    expect(await withPrivateOnly('a confidence reading', () => broadcastSigned(s.wallet, 1, RAW, FAR))).toBe(keccak256(RAW));
    expect(s.accepted).toEqual([]);
    expect(s.pubCalls).toEqual([]);
    await broadcastSigned(s.wallet, 1, RAW, FAR);
    expect(s.accepted).toHaveLength(1);
  });
});
