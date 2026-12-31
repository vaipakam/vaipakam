/**
 * The failed transaction record's one write route and its health read
 * (#3918). Acceptance test 5 of the troubleshooting design: the route accepts
 * a well-formed record, a cursor with its checkpoints and a replaced-range
 * statement under the pass's token, refuses every other write, and a
 * replaced-range statement deletes nothing.
 */
import { afterEach, describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { bearerMatches } from '@vaipakam/lib/bearerAuth';
import { getDeployment } from '@vaipakam/contracts/deployments';

// The real deployment record, with the deploy block moved down so the small
// block numbers below sit after it (block 400 sits before it).
vi.mock('@vaipakam/contracts/deployments', async (orig) => {
  const real = await orig<typeof import('@vaipakam/contracts/deployments')>();
  return {
    ...real,
    getDeployment: (id: number) => {
      const d = real.getDeployment(id);
      return d && id === 84532 ? { ...d, deployBlock: 500 } : d;
    },
  };
});
import { createSqliteD1 } from './helpers/sqliteD1';
import { restoreOf } from './helpers/restorable';
import {
  MAX_EXPLANATION_BYTES,
  handleFailedTxHealth,
  handleFailedTxState,
  handleFailedTxWrite,
  parseFailedTxWrite,
  pruneOldFailedTx,
  FAILED_TX_RETENTION_DAYS,
  type D1Write,
  type FailedTxPassState,
} from '../src/failedTx';

const DDL = ['0123_failed_transactions.sql', '0124_failed_tx_pass_state.sql', '0126_service_build_history.sql'].map((f) =>
  readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'),
);
const CHAIN = 84532;
const TOKEN = 'pass-token-0123456789';
const NOW = 1_800_000_000;
const DIAMOND = getDeployment(CHAIN)!.diamond.toLowerCase();

const h64 = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;
const addr = (n: number) => `0x${n.toString(16).padStart(40, '0')}`;

function record(over: Record<string, unknown> = {}) {
  return {
    txHash: h64(1),
    blockHash: h64(100),
    blockNumber: 1000,
    blockTime: NOW - 60,
    txIndex: 3,
    sender: addr(0xabc),
    contract: addr(0xd1a),
    functionSelector: '0x8cb53733',
    functionName: 'repayLoan',
    loanId: '7',
    errorSelector: '0x12345678',
    errorName: 'SequencerDown',
    errorValues: {},
    foundBy: 'explorer-list',
    mode: 'list-and-audit',
    source: 'replay',
    explanation: { stop: { error: { name: 'SequencerDown' } } },
    unavailable: ['the call path', 'the events before the failure'],
    gasUsed: '45000',
    gasLimit: '100000',
    ...over,
  };
}

const readBody = async (req: Request, max: number) => {
  const text = await req.text();
  return text.length > max ? ({ ok: false, status: 413, error: 'too large' } as const) : ({ ok: true, text } as const);
};

/** #4944 r4 — every row the write route stores is one the restore accepts. */
const written: ReturnType<typeof createSqliteD1>['db'][] = [];
afterEach(() => {
  for (const db of written.splice(0)) {
    for (const t of ['failed_tx', 'failed_tx_cursor', 'failed_tx_range', 'service_build_history']) {
      expect(restoreOf(db, t).setAside).toEqual({});
    }
  }
});

function setup() {
  const h = createSqliteD1(DDL);
  written.push(h.db);
  // Every write names the Diamond it was made under; the bundle's unless a test says otherwise.
  const post = (body: unknown, token: string | null = TOKEN, extra: Record<string, string> = {}) =>
    handleFailedTxWrite(
      new Request('https://x/internal/failed-tx', {
        method: 'POST',
        headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...extra },
        body: JSON.stringify(body && typeof body === 'object' && !('diamond' in body) ? { ...body, diamond: DIAMOND } : body),
      }),
      h.d1 as D1Write,
      TOKEN,
      readBody,
      () => NOW,
    );
  const rows = (sql: string) => h.db.prepare(sql).all() as Array<Record<string, unknown>>;
  const state = async (query: string, token: string | null = TOKEN) => {
    const res = await handleFailedTxState(
      new Request(`https://x/internal/failed-tx/state?${query.includes('diamond=') ? query : `${query}&diamond=${DIAMOND}`}`, { headers: token ? { authorization: `Bearer ${token}` } : {} }),
      h.d1 as never,
      TOKEN,
    );
    return { status: res.status, body: (await res.json()) as FailedTxPassState & { error?: string } };
  };
  return { ...h, post, rows, state };
}

describe('POST /internal/failed-tx', () => {
  it('notes the build the pass names on its cursor writes, once per build (#3921)', async () => {
    const s = setup();
    const cursor = { kind: 'cursor', chainId: CHAIN, cursor: { mode: 'trace-filter', blockNumber: 600, blockTime: NOW, checkpoints: [], gaps: [], audits: [] } };
    expect((await s.post(cursor, TOKEN, { 'x-vaipakam-build': 'abcdef012345' })).status).toBe(200);
    expect((await s.post(cursor, TOKEN, { 'x-vaipakam-build': 'abcdef012345' })).status).toBe(200);
    expect((await s.post({ kind: 'records', chainId: CHAIN, records: [record()] }, TOKEN, { 'x-vaipakam-build': 'bbbbbbbbbbbb' })).status).toBe(200);
    expect(s.rows('SELECT service, build, source FROM service_build_history')).toEqual([
      { service: 'failed-tx-pass', build: 'abcdef012345', source: 'pass-report' },
    ]);
    expect((await s.post(cursor, TOKEN, { 'x-vaipakam-build': '<bad>' })).status).toBe(200);
    expect(s.rows('SELECT build FROM service_build_history ORDER BY rowid').map((r) => r.build)).toEqual(['abcdef012345', 'unstamped']);
  });

  it('refuses without the token, with a wrong one, and when no token is set', async () => {
    const s = setup();
    expect((await s.post({ kind: 'records', chainId: CHAIN, records: [record()] }, null)).status).toBe(401);
    expect((await s.post({ kind: 'records', chainId: CHAIN, records: [record()] }, 'wrong')).status).toBe(401);
    expect(await bearerMatches(`Bearer ${TOKEN}`, undefined)).toBe(false);
    expect(await bearerMatches(`Bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(s.rows('SELECT * FROM failed_tx')).toEqual([]);
  });

  it('stores a well-formed record, stamping the Diamond from the deployment record', async () => {
    const s = setup();
    const res = await s.post({ kind: 'records', chainId: CHAIN, records: [record()] });
    expect(res.status).toBe(200);
    const [row] = s.rows('SELECT * FROM failed_tx');
    expect(row).toMatchObject({
      chain_id: CHAIN,
      tx_hash: h64(1),
      diamond: getDeployment(CHAIN)!.diamond.toLowerCase(),
      found_by: 'explorer-list',
      source: 'replay',
      loan_id: '7',
      error_name: 'SequencerDown',
      replaced_at: null,
      recorded_at: NOW,
    });
    expect(JSON.parse(row!.unavailable as string)).toEqual(['the call path', 'the events before the failure']);
  });

  it('a better source replaces a worse one, never the reverse', async () => {
    const s = setup();
    await s.post({ kind: 'records', chainId: CHAIN, records: [record()] });
    await s.post({ kind: 'records', chainId: CHAIN, records: [record({ source: 'rebuilt', unavailable: null, explanation: { full: true } })] });
    expect(s.rows('SELECT source, explanation FROM failed_tx')).toEqual([{ source: 'rebuilt', explanation: '{"full":true}' }]);
    await s.post({ kind: 'records', chainId: CHAIN, records: [record({ source: 'none', explanation: null, stateUnreachable: true })] });
    expect(s.rows('SELECT source FROM failed_tx')).toEqual([{ source: 'rebuilt' }]);
  });

  it('refuses every other shape', async () => {
    const s = setup();
    const bad: unknown[] = [
      { kind: 'delete', chainId: CHAIN },
      { kind: 'records', chainId: 999_999, records: [record()] },
      { kind: 'records', chainId: CHAIN, records: [] },
      { kind: 'records', chainId: CHAIN, records: [record({ txHash: '0x12' })] },
      { kind: 'records', chainId: CHAIN, records: [record({ diamond: addr(1) })] },
      { kind: 'records', chainId: CHAIN, records: [record({ source: 'none' })] },
      { kind: 'records', chainId: CHAIN, records: [record({ source: 'trace', explanation: null })] },
      { kind: 'records', chainId: CHAIN, records: [record({ stateUnreachable: true })] },
      { kind: 'records', chainId: CHAIN, records: [record({ explanation: { big: 'x'.repeat(MAX_EXPLANATION_BYTES) } })] },
      { kind: 'records', chainId: CHAIN, records: [record({ functionName: 'drop table' })] },
      { kind: 'records', chainId: CHAIN, records: [record()], extra: 1 },
      { kind: 'cursor', chainId: CHAIN, cursor: { mode: 'sends-and-audit', blockNumber: 1, blockTime: 1 } },
      { kind: 'cursor', chainId: CHAIN, cursor: { mode: 'trace-filter', blockNumber: 1, blockTime: 1, watchedShareBps: 5000 } },
      { kind: 'cursor', chainId: CHAIN, cursor: { mode: 'trace-filter', blockNumber: 1, blockTime: 1, audits: [{ fromBlock: 1, toBlock: 2, found: 1, missed: 2 }] } },
      { kind: 'replaced', chainId: CHAIN, fromBlock: 10, toBlock: 5, staleCheckpoint: { blockNumber: 7, blockHash: h64(7) } },
      { kind: 'replaced', chainId: CHAIN, fromBlock: 10, toBlock: 20 },
      { kind: 'replaced', chainId: CHAIN, fromBlock: 10, toBlock: 20, staleCheckpoint: { blockNumber: 30, blockHash: h64(30) } },
      { kind: 'sql', chainId: CHAIN, sql: 'DELETE FROM loans' },
    ];
    for (const body of bad) {
      const res = await s.post(body);
      expect(res.status, JSON.stringify(body).slice(0, 120)).toBe(400);
    }
    expect(s.rows('SELECT * FROM failed_tx')).toEqual([]);
    expect(s.rows('SELECT * FROM failed_tx_range')).toEqual([]);
  });

  it('accepts a cursor with its checkpoints, gaps and audit windows', async () => {
    const s = setup();
    const res = await s.post({
      kind: 'cursor',
      chainId: CHAIN,
      cursor: {
        mode: 'list-and-audit',
        blockNumber: 2000,
        blockTime: NOW - 30,
        checkpoints: [{ blockNumber: 1500, blockHash: h64(15) }, { blockNumber: 2000, blockHash: h64(20) }],
        gaps: [{ fromBlock: 1600, toBlock: 1650, reason: 'the node refused the range' }],
        audits: [{ fromBlock: 1700, toBlock: 1800, found: 4, missed: 1 }],
      },
    });
    expect(res.status).toBe(200);
    expect(s.rows('SELECT chain_id, mode, block_number FROM failed_tx_cursor')).toEqual([{ chain_id: CHAIN, mode: 'list-and-audit', block_number: 2000 }]);
    expect(s.rows("SELECT kind, from_block FROM failed_tx_range ORDER BY kind, from_block")).toEqual([
      { kind: 'audit', from_block: 1700 },
      { kind: 'checkpoint', from_block: 1500 },
      { kind: 'checkpoint', from_block: 2000 },
      { kind: 'gap', from_block: 1600 },
    ]);
  });

  it('a replaced-range statement marks records and checkpoints and deletes nothing', async () => {
    const s = setup();
    await s.post({ kind: 'records', chainId: CHAIN, records: [record(), record({ txHash: h64(2), blockNumber: 3000, blockHash: h64(300) })] });
    await s.post({
      kind: 'cursor',
      chainId: CHAIN,
      cursor: { mode: 'list-and-audit', blockNumber: 3000, blockTime: NOW, checkpoints: [{ blockNumber: 900, blockHash: h64(9) }, { blockNumber: 1000, blockHash: h64(100) }] },
    });
    const res = await s.post({ kind: 'replaced', chainId: CHAIN, fromBlock: 950, toBlock: 1100, staleCheckpoint: { blockNumber: 1000, blockHash: h64(100) } });
    expect(res.status).toBe(200);
    expect(s.rows('SELECT tx_hash, replaced_at FROM failed_tx ORDER BY block_number')).toEqual([
      { tx_hash: h64(1), replaced_at: NOW },
      { tx_hash: h64(2), replaced_at: null },
    ]);
    expect(s.rows("SELECT from_block, replaced_at FROM failed_tx_range WHERE kind = 'checkpoint' ORDER BY from_block")).toEqual([
      { from_block: 900, replaced_at: null },
      { from_block: 1000, replaced_at: NOW },
    ]);
    expect(s.rows("SELECT marked FROM failed_tx_range WHERE kind = 'replaced'")).toEqual([{ marked: 1 }]);
    // A later record never clears the mark.
    await s.post({ kind: 'records', chainId: CHAIN, records: [record({ source: 'trace', unavailable: null })] });
    expect(s.rows(`SELECT replaced_at FROM failed_tx WHERE tx_hash = '${h64(1)}'`)).toEqual([{ replaced_at: NOW }]);
  });
});

describe('records carried by the cursor write', () => {
  it('stores them with the cursor and its checkpoint in one statement, and refuses one above the cursor', async () => {
    const s = setup();
    const ok = await s.post({
      kind: 'cursor',
      chainId: CHAIN,
      cursor: { mode: 'list-and-audit', blockNumber: 1000, blockTime: NOW, checkpoints: [{ blockNumber: 1000, blockHash: h64(100) }], records: [record()] },
    });
    expect(ok.status).toBe(200);
    expect(s.rows('SELECT tx_hash FROM failed_tx')).toEqual([{ tx_hash: h64(1) }]);
    expect(s.rows('SELECT block_number FROM failed_tx_cursor')).toEqual([{ block_number: 1000 }]);
    const above = await s.post({
      kind: 'cursor',
      chainId: CHAIN,
      cursor: { mode: 'list-and-audit', blockNumber: 999, blockTime: NOW, checkpoints: [], records: [record({ txHash: h64(3) })] },
    });
    expect(above.status).toBe(400);
    expect(s.rows('SELECT block_number FROM failed_tx_cursor')).toEqual([{ block_number: 1000 }]);
  });
});

describe('GET /health/failed-tx', () => {
  it('states the mode, cursor age, newest live checkpoint, last replacement, gaps and miss rate', async () => {
    const s = setup();
    await s.post({ kind: 'records', chainId: CHAIN, records: [record()] });
    await s.post({
      kind: 'cursor',
      chainId: CHAIN,
      cursor: {
        mode: 'sends-and-audit',
        blockNumber: 2000,
        blockTime: NOW - 90,
        watchedShareBps: 2500,
        checkpoints: [{ blockNumber: 1900, blockHash: h64(19) }, { blockNumber: 2000, blockHash: h64(20) }],
        gaps: [{ fromBlock: 10, toBlock: 20, reason: 'node unreachable' }],
        audits: [
          { fromBlock: 100, toBlock: 200, found: 3, missed: 1 },
          { fromBlock: 300, toBlock: 400, found: 1, missed: 0 },
          // Read where the list was never asked: recorded, not a miss.
          { fromBlock: 500, toBlock: 600, found: 2, missed: null },
        ],
      },
    });
    await s.post({ kind: 'replaced', chainId: CHAIN, fromBlock: 2000, toBlock: 2000, staleCheckpoint: { blockNumber: 2000, blockHash: h64(20) } });
    const res = await handleFailedTxHealth(s.d1 as D1Write, () => NOW);
    const body = (await res.json()) as { chains: Array<Record<string, unknown>> };
    expect(body.chains).toEqual([
      {
        chainId: CHAIN,
        mode: 'sends-and-audit',
        cursor: { blockNumber: 2000, blockTime: NOW - 90, ageSeconds: 90, updatedAt: NOW, diamond: DIAMOND, current: true },
        watchedShareBps: 2500,
        newestCheckpoint: { blockNumber: 1900, blockHash: h64(19) },
        lastReplacement: { fromBlock: 2000, toBlock: 2000, foundAt: NOW, marked: 0 },
        gaps: { count: 1, latest: { fromBlock: 10, toBlock: 20, reason: 'node unreachable' } },
        audit: { windows: 2, found: 4, missed: 1, missRateBps: 2500, unmeasured: 1 },
        recordsLast24h: 1,
      },
    ]);
  });

  it('answers 503 before the migration', async () => {
    const h = createSqliteD1([]);
    expect((await handleFailedTxHealth(h.d1 as D1Write, () => NOW)).status).toBe(503);
  });
});

describe('parseFailedTxWrite', () => {
  it('lowercases hashes and addresses', () => {
    const p = parseFailedTxWrite({ kind: 'records', chainId: CHAIN, diamond: DIAMOND, records: [record({ sender: addr(0xabc).toUpperCase().replace('0X', '0x') })] });
    expect(p.ok && p.value.kind === 'records' && p.value.records[0]!.sender).toBe(addr(0xabc));
  });
});

describe('the deployment a write was made under', () => {
  it('refuses with 409 a write naming another Diamond, or a record from before the deploy block, and writes nothing', async () => {
    const s = setup();
    const other = await s.post({ kind: 'records', chainId: CHAIN, diamond: addr(0xbad), records: [record()] });
    expect(other.status).toBe(409);
    expect(((await other.json()) as { error: string }).error).toMatch(/^deployment mismatch: /);
    const cursor = await s.post({ kind: 'cursor', chainId: CHAIN, diamond: addr(0xbad), cursor: { mode: 'trace-filter', blockNumber: 600, blockTime: NOW, checkpoints: [], gaps: [], audits: [] } });
    expect(cursor.status).toBe(409);
    const replaced = await s.post({ kind: 'replaced', chainId: CHAIN, diamond: addr(0xbad), fromBlock: 600, toBlock: 700, staleCheckpoint: { blockNumber: 650, blockHash: h64(65) } });
    expect(replaced.status).toBe(409);
    const early = await s.post({ kind: 'records', chainId: CHAIN, records: [record(), record({ txHash: h64(9), blockNumber: 400 })] });
    expect(early.status).toBe(409);
    expect(((await early.json()) as { error: string }).error).toContain('before this Diamond');
    expect((await s.post({ kind: 'records', chainId: CHAIN, records: [record()] })).status).toBe(200);
    expect(s.rows('SELECT diamond FROM failed_tx')).toEqual([{ diamond: DIAMOND }]);
    expect(s.rows('SELECT COUNT(*) AS n FROM failed_tx_cursor')).toEqual([{ n: 0 }]);
  });

  it('marks every checkpoint in the range, whichever height the stale one is at', async () => {
    const s = setup();
    await s.post({
      kind: 'cursor',
      chainId: CHAIN,
      cursor: { mode: 'trace-filter', blockNumber: 1300, blockTime: NOW, checkpoints: [1000, 1100, 1200, 1300].map((n) => ({ blockNumber: n, blockHash: h64(n) })) },
    });
    await s.post({ kind: 'replaced', chainId: CHAIN, fromBlock: 1000, toBlock: 1300, staleCheckpoint: { blockNumber: 1000, blockHash: h64(1000) } });
    expect(s.rows("SELECT from_block, replaced_at FROM failed_tx_range WHERE kind = 'checkpoint' ORDER BY from_block")).toEqual(
      [1000, 1100, 1200, 1300].map((n) => ({ from_block: n, replaced_at: NOW })),
    );
  });

  it('applies a replacement once: a duplicate, even after a rescan, marks nothing new', async () => {
    const s = setup();
    const cursor = (hash: string) => ({ kind: 'cursor', chainId: CHAIN, cursor: { mode: 'trace-filter', blockNumber: 1100, blockTime: NOW, checkpoints: [{ blockNumber: 1100, blockHash: hash }] } });
    const replace = { kind: 'replaced', chainId: CHAIN, fromBlock: 1000, toBlock: 1100, staleCheckpoint: { blockNumber: 1100, blockHash: h64(110) } };
    await s.post({ kind: 'records', chainId: CHAIN, records: [record(), record({ txHash: h64(2), blockNumber: 1050, blockHash: h64(105) })] });
    await s.post(cursor(h64(110)));
    // A replacement with no live checkpoint of that hash does nothing.
    expect((await s.post({ ...replace, staleCheckpoint: { blockNumber: 1100, blockHash: h64(111) } })).status).toBe(200);
    expect(s.rows("SELECT COUNT(*) AS n FROM failed_tx_range WHERE kind = 'replaced'")).toEqual([{ n: 0 }]);
    await s.post(replace);
    // The rescan: the canonical record and checkpoint at the same heights.
    await s.post({ kind: 'records', chainId: CHAIN, records: [record({ txHash: h64(3), blockNumber: 1050, blockHash: h64(205) })] });
    await s.post(cursor(h64(210)));
    // The delayed duplicate.
    await s.post(replace);
    expect(s.rows("SELECT marked FROM failed_tx_range WHERE kind = 'replaced'")).toEqual([{ marked: 2 }]);
    expect(s.rows('SELECT tx_hash, replaced_at FROM failed_tx ORDER BY tx_hash')).toEqual([
      { tx_hash: h64(1), replaced_at: NOW },
      { tx_hash: h64(2), replaced_at: NOW },
      { tx_hash: h64(3), replaced_at: null },
    ]);
    expect(s.rows("SELECT block_hash, replaced_at FROM failed_tx_range WHERE kind = 'checkpoint'")).toEqual([{ block_hash: h64(210), replaced_at: null }]);
  });
});

describe('GET /internal/failed-tx/state', () => {
  it('needs the token, and reads back the cursor, the live checkpoints, audit progress and the records in a range', async () => {
    const s = setup();
    expect((await s.state(`chainId=${CHAIN}`, null)).status).toBe(401);
    expect((await s.state('chainId=999999')).status).toBe(400);
    expect((await s.state(`chainId=${CHAIN}&from=1&to=30000`)).status).toBe(400);
    expect((await s.state(`chainId=${CHAIN}`)).body).toEqual({ cursor: null, checkpoints: [], auditedTo: null, recorded: null, recordedByOthers: null });

    await s.post({ kind: 'records', chainId: CHAIN, records: [record(), record({ txHash: h64(2), blockHash: h64(101), blockNumber: 1001, foundBy: 'audit' })] });
    await s.post({
      kind: 'cursor',
      chainId: CHAIN,
      cursor: {
        mode: 'list-and-audit',
        blockNumber: 2000,
        blockTime: NOW - 30,
        slowBlockNumber: 1900,
        listFromBlock: 1200,
        auditPlan: { day: '2026-11-21', fromBlock: 1700, toBlock: 1800 },
        checkpoints: [{ blockNumber: 1500, blockHash: h64(15) }, { blockNumber: 2000, blockHash: h64(20) }],
        gaps: [],
        audits: [{ fromBlock: 1700, toBlock: 1740, found: 0, missed: 0 }],
      },
    });
    await s.post({ kind: 'replaced', chainId: CHAIN, fromBlock: 2000, toBlock: 2000, staleCheckpoint: { blockNumber: 2000, blockHash: h64(20) } });
    const { status, body } = await s.state(`chainId=${CHAIN}&from=900&to=1100`);
    expect(status).toBe(200);
    expect(body.cursor).toEqual({
      mode: 'list-and-audit', blockNumber: 2000, blockTime: NOW - 30, watchedShareBps: null, slowBlockNumber: 1900, listFromBlock: 1200,
      auditPlan: { day: '2026-11-21', fromBlock: 1700, toBlock: 1800 },
    });
    expect(body.checkpoints).toEqual([{ blockNumber: 1500, blockHash: h64(15) }]);
    expect(body.auditedTo).toBe(1740);
    expect([...body.recorded].sort()).toEqual([h64(1), h64(2)].map((h) => h.toLowerCase()).sort());
    // The audit's own find is not coverage by the other sources.
    expect(body.recordedByOthers).toEqual([h64(1).toLowerCase()]);
  });

  it('refuses a read naming another Diamond, and does not resume from a position written under one', async () => {
    const s = setup();
    expect((await s.state(`chainId=${CHAIN}&diamond=${addr(0xbad)}`)).status).toBe(409);
    s.db.prepare(
      `INSERT INTO failed_tx_cursor (chain_id, diamond, mode, block_number, block_time, watched_share_bps, updated_at)
       VALUES (?, ?, 'trace-filter', 900, 1, NULL, 1)`,
    ).run(CHAIN, addr(0xbad));
    expect((await s.state(`chainId=${CHAIN}`)).body.cursor).toBeNull();
  });

  it('refuses a slow position or an audit plan outside the modes that have them', async () => {
    const s = setup();
    const base = { blockNumber: 10, blockTime: NOW, checkpoints: [], gaps: [], audits: [] };
    expect((await s.post({ kind: 'cursor', chainId: CHAIN, cursor: { ...base, mode: 'trace-filter', slowBlockNumber: 5 } })).status).toBe(400);
    expect((await s.post({ kind: 'cursor', chainId: CHAIN, cursor: { ...base, mode: 'trace-filter', auditPlan: { day: '2026-11-21', fromBlock: 1, toBlock: 2 } } })).status).toBe(400);
  });
});

describe('pruneOldFailedTx', () => {
  it('drops records and range rows past the retention and keeps the rest', async () => {
    const s = setup();
    const cutoff = NOW - FAILED_TX_RETENTION_DAYS * 86_400;
    await s.post({ kind: 'records', chainId: CHAIN, records: [record({ txHash: h64(1), blockTime: cutoff - 1 }), record({ txHash: h64(2), blockTime: cutoff + 1 })] });
    s.db.prepare("INSERT INTO failed_tx_range (chain_id, kind, from_block, to_block, recorded_at) VALUES (?, 'gap', 1, 2, ?), (?, 'gap', 3, 4, ?)").run(CHAIN, cutoff - 1, CHAIN, cutoff + 1);
    await pruneOldFailedTx(s.d1 as unknown as Parameters<typeof pruneOldFailedTx>[0], NOW);
    expect(s.rows('SELECT tx_hash FROM failed_tx')).toEqual([{ tx_hash: h64(2) }]);
    expect(s.rows('SELECT from_block FROM failed_tx_range')).toEqual([{ from_block: 3 }]);
  });
});
