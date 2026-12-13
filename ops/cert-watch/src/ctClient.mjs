/**
 * Reading one Certificate Transparency log, by either interface, behind one
 * shape: `head()` gives the log's current size, and `entries(start, size)`
 * gives the next entries from `start` (fewer than asked when the log answers
 * with fewer). `fetch` is passed in, so the tests drive both without a
 * network.
 */
import { gunzipSync } from 'node:zlib';
import { readRfc6962Leaf, readDataTile, tilePath, checkpointSize, EntryError } from './ctEntries.mjs';

const TIMEOUT_MS = 30_000;
const HEADERS = { 'user-agent': 'cert-watch (certificate transparency monitor)' };

export class LogHttpError extends Error {
  constructor(url, status) {
    super(`HTTP ${status} from ${url}`);
    this.status = status;
  }
}

/** A log that asks us to slow down (429, or 503 while busy) is asked again
 *  up to this many times, after the wait it names in Retry-After (seconds),
 *  bounded to [1 s, 60 s], or 5 s when it names none. Past that the pass
 *  for that log fails as before and the next pass tries again; a log that
 *  stays refused falls behind and the 2-hour alert says so. */
export const RETRIES_WHEN_BUSY = 3;
const BUSY = new Set([429, 503]);

export function retryWaitMs(header) {
  const secs = Number(header);
  if (!Number.isFinite(secs) || header === null || header === '') return 5_000;
  return Math.min(60_000, Math.max(1_000, Math.round(secs * 1000)));
}

async function get(fetchImpl, url, { sleep } = {}) {
  sleep ??= (ms) => new Promise((r) => setTimeout(r, ms));
  for (let attempt = 0; ; attempt++) {
    const res = await fetchImpl(url, { headers: HEADERS, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.ok) return res;
    if (BUSY.has(res.status) && attempt < RETRIES_WHEN_BUSY) {
      await sleep(retryWaitMs(res.headers?.get?.('retry-after') ?? null));
      continue;
    }
    throw new LogHttpError(url, res.status);
  }
}

function withSlash(u) {
  return u.endsWith('/') ? u : `${u}/`;
}

/**
 * An entry the reader could not parse is reported in `skipped` with its
 * index, never dropped silently and never allowed to stop the log.
 */
function parseEach(items, parse) {
  const entries = [];
  const skipped = [];
  for (const [index, raw] of items) {
    try {
      entries.push(parse(index, raw));
    } catch (e) {
      if (!(e instanceof EntryError)) throw e;
      skipped.push({ index, reason: e.message });
    }
  }
  return { entries, skipped };
}

/** An RFC 6962 log (`url` is its base, ending in `/`). */
export function rfc6962Log(url, { fetchImpl = fetch, batch = 256, sleep } = {}) {
  const base = withSlash(url);
  return {
    async head() {
      const body = await (await get(fetchImpl, `${base}ct/v1/get-sth`, { sleep })).json();
      const size = Number(body.tree_size);
      if (!Number.isSafeInteger(size) || size < 0) throw new EntryError('unreadable tree head');
      return size;
    },
    async entries(start, size) {
      if (start >= size) return { entries: [], skipped: [], next: start };
      const last = Math.min(size, start + batch) - 1;
      const body = await (await get(fetchImpl, `${base}ct/v1/get-entries?start=${start}&end=${last}`, { sleep })).json();
      const list = Array.isArray(body.entries) ? body.entries : [];
      // A log may answer with fewer entries than asked, never more.
      const items = list.slice(0, last - start + 1).map((e, i) => [start + i, e.leaf_input]);
      const out = parseEach(items, readRfc6962Leaf);
      return { ...out, next: start + items.length };
    },
  };
}

/** A log on the static (tiled) interface (`url` is its monitoring prefix). */
export function tiledLog(url, { fetchImpl = fetch, sleep } = {}) {
  const base = withSlash(url);
  async function tile(n, width) {
    const res = await get(fetchImpl, `${base}${tilePath(n, width)}`, { sleep });
    let bytes = Buffer.from(await res.arrayBuffer());
    // Some servers send the gzip body without a Content-Encoding header.
    if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = gunzipSync(bytes);
    return bytes;
  }
  return {
    async head() {
      return checkpointSize(await (await get(fetchImpl, `${base}checkpoint`, { sleep })).text());
    },
    async entries(start, size) {
      if (start >= size) return { entries: [], skipped: [], next: start };
      const n = Math.floor(start / 256);
      const width = Math.min(256, size - n * 256);
      let bytes;
      try {
        bytes = await tile(n, width);
      } catch (e) {
        // A partial tile may be gone once the full tile exists.
        if (!(e instanceof LogHttpError) || e.status !== 404 || width === 256) throw e;
        bytes = await tile(n, 256);
      }
      let all;
      try {
        all = readDataTile(n * 256, bytes);
      } catch (e) {
        if (!(e instanceof EntryError)) throw e;
        // A tile that does not parse is skipped whole, and said so.
        const skipped = [];
        for (let i = start; i < n * 256 + width; i++) skipped.push({ index: i, reason: e.message });
        return { entries: [], skipped, next: n * 256 + width };
      }
      const entries = all.filter((x) => x.index >= start && x.index < size);
      const next = Math.max(start, ...entries.map((x) => x.index + 1));
      return { entries, skipped: [], next };
    },
  };
}
