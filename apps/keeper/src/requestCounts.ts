/**
 * apps/keeper: how many RPC requests each job makes, per network.
 *
 * A provider's quota is spent per HTTP request, whoever makes it and whatever
 * it asks. This is the one place they are counted: the transports the keeper
 * builds (`providers.ts`, and the two separate endpoint lists in
 * `submissionQueue.ts` and `nonceTakeover.ts`) all send through
 * {@link countedFetch}, so a retry counts as the request it is, and a request
 * the keeper's own budget refused before it left does not.
 *
 * A request is filed under the job whose run made it ({@link underJob}, which
 * `timedPass` opens), its network and its method; `eth_call` covers an
 * aggregated read of any size, because that is what a provider bills. The
 * figures are held in memory and written to the log once an hour, one line per
 * network. They name jobs, methods and a provider's place in the list, never
 * an address or a URL. A restart loses the hour it interrupts; the line says
 * from when it counts.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { SubrequestBudgetExhausted } from './subrequestBudget';

/** Requests made outside any job's run: the tick's own steps. */
const NO_JOB = 'tick';
/** What a request went to: a provider's place in the network's list (from 0),
 *  or one of the endpoints that are not the network's providers. */
export type Endpoint = number | 'private-send' | 'nonce-check';

const jobs = new AsyncLocalStorage<string>();

/** Run `fn` as job `name`: every request it makes is filed under it. */
export function underJob<T>(name: string, fn: () => Promise<T>): Promise<T> {
  return jobs.run(name, fn);
}

/** job → method → requests, and endpoint → requests, for one network. */
interface Tally {
  total: number;
  jobs: Map<string, Map<string, number>>;
  endpoints: Map<Endpoint, number>;
}
let tallies = new Map<number, Tally>();
let since: number | null = null;

function add(chainId: number, endpoint: Endpoint, job: string, method: string): void {
  since ??= Date.now();
  let t = tallies.get(chainId);
  if (!t) tallies.set(chainId, (t = { total: 0, jobs: new Map(), endpoints: new Map() }));
  let methods = t.jobs.get(job);
  if (!methods) t.jobs.set(job, (methods = new Map()));
  t.total += 1;
  methods.set(method, (methods.get(method) ?? 0) + 1);
  t.endpoints.set(endpoint, (t.endpoints.get(endpoint) ?? 0) + 1);
}

/** The JSON-RPC method of a request body, or `other` when it names none. */
function methodOf(body: unknown): string {
  if (typeof body !== 'string') return 'other';
  // Matched, not parsed: a call's data can be tens of kilobytes of hex, and
  // the method is written before it.
  const m = /"method"\s*:\s*"([a-zA-Z0-9_]{1,64})"/.exec(body);
  return m ? m[1] : 'other';
}

/**
 * `fetchFn` (the global one when absent), counting each request it sends for
 * network `chainId`. The answer, or the failure, is returned unchanged. The
 * global `fetch` is looked up per request, as viem does.
 */
export function countedFetch(chainId: number, endpoint: Endpoint, fetchFn?: typeof fetch): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const job = jobs.getStore() ?? NO_JOB;
    const method = methodOf(init?.body);
    try {
      const answer = await (fetchFn ?? globalThis.fetch)(input, init);
      add(chainId, endpoint, job, method);
      return answer;
    } catch (err) {
      // Refused by the run's own allowance before it left: no request.
      if (!(err instanceof SubrequestBudgetExhausted)) add(chainId, endpoint, job, method);
      throw err;
    }
  }) as typeof fetch;
}

const REPORT_EVERY_MS = 3_600_000;
const byCount = <K>(m: Map<K, number>): [K, number][] => [...m].sort((a, b) => b[1] - a[1]);
const sum = (m: Map<string, number>): number => [...m.values()].reduce((a, b) => a + b, 0);
const stamp = (ms: number): string => `${new Date(ms).toISOString().slice(0, 16)}Z`;

/** The counts as log lines, one per network, busiest job and method first. */
export function requestCountLines(now: number): string[] {
  if (since === null) return [];
  const from = since;
  return [...tallies]
    .sort(([a], [b]) => a - b)
    .map(([chainId, t]) => {
      const work = [...t.jobs]
        .sort((a, b) => sum(b[1]) - sum(a[1]))
        .map(([job, methods]) => `${job} ${sum(methods)} (${byCount(methods).map(([m, n]) => `${m} ${n}`).join(', ')})`);
      const ends = byCount(t.endpoints).map(([e, n]) => `${typeof e === 'number' ? `provider ${e + 1}` : e} ${n}`);
      return `rpc requests chain=${chainId} from=${stamp(from)} to=${stamp(now)} total=${t.total} | ${ends.join(', ')} | ${work.join('; ')}`;
    });
}

/** Write the counts and start again, once an hour. Called at every tick. */
export function reportRequestCounts(log: (line: string) => void, now: number = Date.now()): void {
  if (since === null || now - since < REPORT_EVERY_MS) return;
  for (const line of requestCountLines(now)) log(line);
  resetRequestCounts();
}

/** Forget what was counted. */
export function resetRequestCounts(): void {
  tallies = new Map();
  since = null;
}
