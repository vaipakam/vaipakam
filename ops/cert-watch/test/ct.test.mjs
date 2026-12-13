import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { readRfc6962Leaf, readDataTile, tilePath, checkpointSize, EntryError } from '../src/ctEntries.mjs';
import { rfc6962Log, tiledLog } from '../src/ctClient.mjs';
import { acceptingLogs } from '../src/logList.mjs';

const cert = Buffer.from(readFileSync(new URL('./fixtures/selfsigned.der.b64', import.meta.url), 'utf8').trim(), 'base64');
const u16 = (n) => Buffer.from([n >> 8, n & 0xff]);
const u24 = (n) => Buffer.from([n >> 16, (n >> 8) & 0xff, n & 0xff]);
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; };

/** A TimestampedEntry for an x509 entry or a precert entry. */
function timestamped(kind, ts = 1_700_000_000_000) {
  return kind === 'x509'
    ? Buffer.concat([u64(ts), u16(0), u24(cert.length), cert, u16(0)])
    : Buffer.concat([u64(ts), u16(1), Buffer.alloc(32), u24(cert.length), cert, u16(0)]);
}
const leaf = (kind) => Buffer.concat([Buffer.from([0, 0]), timestamped(kind)]).toString('base64');
const tileLeaf = (kind) =>
  kind === 'x509'
    ? Buffer.concat([timestamped('x509'), u16(64), Buffer.alloc(64)])
    : Buffer.concat([timestamped('precert'), u24(cert.length), cert, u16(32), Buffer.alloc(32)]);

test('an RFC 6962 leaf of either kind', () => {
  const x = readRfc6962Leaf(7, leaf('x509'));
  assert.equal(x.index, 7);
  assert.equal(x.kind, 'x509');
  assert.equal(x.tbs, false);
  assert.deepEqual(Buffer.from(x.der), cert);
  const p = readRfc6962Leaf(8, leaf('precert'));
  assert.equal(p.kind, 'precert');
  assert.equal(p.tbs, true);
  assert.throws(() => readRfc6962Leaf(9, Buffer.from([1, 0]).toString('base64')), EntryError);
  assert.throws(() => readRfc6962Leaf(9, leaf('x509').slice(0, 40)), EntryError);
});

test('a data tile reads every leaf in order', () => {
  const tile = Buffer.concat([tileLeaf('x509'), tileLeaf('precert'), tileLeaf('x509')]);
  const out = readDataTile(512, tile);
  assert.deepEqual(out.map((e) => [e.index, e.kind]), [[512, 'x509'], [513, 'precert'], [514, 'x509']]);
});

test('tile paths and checkpoints follow the static interface', () => {
  assert.equal(tilePath(1234067), 'tile/data/x001/x234/067');
  assert.equal(tilePath(5), 'tile/data/005');
  assert.equal(tilePath(1000, 17), 'tile/data/x001/000.p/17');
  assert.equal(checkpointSize('example.com/log\n4242\nabc=\n\n— sig\n'), 4242);
  assert.throws(() => checkpointSize('only one line'), EntryError);
});

function fakeFetch(routes) {
  const calls = [];
  const f = async (url) => {
    calls.push(url);
    const r = routes(url);
    if (r === undefined) return new Response('no', { status: 404 });
    return r instanceof Response ? r : new Response(typeof r === 'string' || Buffer.isBuffer(r) ? r : JSON.stringify(r));
  };
  f.calls = calls;
  return f;
}

test('rfc6962Log asks for an inclusive range and reports unreadable entries', async () => {
  const fetchImpl = fakeFetch((url) => {
    if (url.endsWith('/ct/v1/get-sth')) return { tree_size: 10 };
    if (url.includes('get-entries?start=4&end=7')) return { entries: [{ leaf_input: leaf('x509') }, { leaf_input: 'AAAA' }] };
  });
  const log = rfc6962Log('https://log.example/x', { fetchImpl, batch: 4 });
  assert.equal(await log.head(), 10);
  const r = await log.entries(4, 10);
  assert.deepEqual(r.entries.map((e) => e.index), [4]);
  assert.deepEqual(r.skipped.map((s) => s.index), [5]);
  assert.equal(r.next, 6, 'a short answer moves the position only as far as it went');
});

test('tiledLog reads a partial tile, falls back to the full tile, and accepts a gzip body', async () => {
  const tile = Buffer.concat(Array.from({ length: 3 }, () => tileLeaf('x509')));
  const fetchImpl = fakeFetch((url) => {
    if (url.endsWith('/checkpoint')) return 'origin\n259\nhash\n';
    if (url.endsWith('/tile/data/001.p/3')) return undefined; // gone
    if (url.endsWith('/tile/data/001')) return gzipSync(tile);
  });
  const log = tiledLog('https://tiles.example/log/', { fetchImpl });
  assert.equal(await log.head(), 259);
  const r = await log.entries(257, 259);
  assert.deepEqual(r.entries.map((e) => e.index), [257, 258]);
  assert.equal(r.next, 259);
});

test('acceptingLogs keeps usable and qualified logs of both interfaces whose window is open', () => {
  const now = Date.parse('2026-12-13T00:00:00Z');
  const list = {
    operators: [
      {
        logs: [
          { log_id: 'a', description: 'A', url: 'https://a/', state: { usable: {} } },
          { log_id: 'b', description: 'B', url: 'https://b/', state: { readonly: {} } },
          { log_id: 'c', description: 'C', url: 'https://c/', state: { usable: {} }, temporal_interval: { end_exclusive: '2026-07-01T00:00:00Z' } },
        ],
        tiled_logs: [{ log_id: 'd', description: 'D', monitoring_url: 'https://d/', state: { qualified: {} } }],
      },
    ],
  };
  assert.deepEqual(acceptingLogs(list, now).map((l) => [l.id, l.kind]), [['a', 'rfc6962'], ['d', 'tiled']]);
  assert.throws(() => acceptingLogs({ operators: [] }, now));
});

test('a busy log is asked again after its Retry-After, then given up on', async () => {
  const { retryWaitMs, RETRIES_WHEN_BUSY } = await import('../src/ctClient.mjs');
  assert.equal(retryWaitMs('2'), 2_000);
  assert.equal(retryWaitMs('0'), 1_000);
  assert.equal(retryWaitMs('600'), 60_000);
  assert.equal(retryWaitMs(null), 5_000);
  assert.equal(retryWaitMs('Wed, 21 Oct 2026 07:28:00 GMT'), 5_000);

  const waits = [];
  const sleep = async (ms) => { waits.push(ms); };
  let calls = 0;
  const busyThenOk = async () => {
    calls += 1;
    if (calls < 3) return new Response('slow down', { status: 429, headers: { 'retry-after': '2' } });
    return new Response('example.com/log\n1234\nhash\n', { status: 200 });
  };
  assert.equal(await tiledLog('https://log.example/', { fetchImpl: busyThenOk, sleep }).head(), 1234);
  assert.deepEqual(waits, [2_000, 2_000]);

  calls = 0;
  waits.length = 0;
  const alwaysBusy = async () => { calls += 1; return new Response('', { status: 503 }); };
  await assert.rejects(tiledLog('https://log.example/', { fetchImpl: alwaysBusy, sleep }).head(), /HTTP 503/);
  assert.equal(calls, RETRIES_WHEN_BUSY + 1);

  calls = 0;
  const notFound = async () => { calls += 1; return new Response('', { status: 500 }); };
  await assert.rejects(tiledLog('https://log.example/', { fetchImpl: notFound, sleep }).head(), /HTTP 500/);
  assert.equal(calls, 1);
});
