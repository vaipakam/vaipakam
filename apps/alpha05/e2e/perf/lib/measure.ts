/**
 * What the speed tier measures on one page (#4443 part 2): the phone and
 * network profile it runs under, the chain reads the app's read client
 * sends, the wallet prompts, and the moments a task's timings are taken
 * from. The figures go to `e2e/.state/perf-figures.json`, which
 * `scripts/perf-budget.mjs --source tasks` checks against the budgets.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import type { WalletFlags } from '@vaipakam/e2e-wallet';
import { STATE_DIR } from '../../lib/artifacts';

export const FIGURES_FILE = path.join(STATE_DIR, 'perf-figures.json');

/**
 * A mid-range phone on a slow mobile network: Lighthouse's mobile profile
 * as Chrome applies it (four times slower processing, 562.5 ms round trip,
 * 1.47 Mbit/s down, 0.68 Mbit/s up). The round trip applies to every
 * request, chain reads included.
 */
export const PROFILE = { cpuSlowdown: 4, latencyMs: 562.5, downKbps: 1474.56, upKbps: 675 } as const;

export async function throttle(page: Page): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: PROFILE.cpuSlowdown });
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: PROFILE.latencyMs,
    downloadThroughput: (PROFILE.downKbps * 1024) / 8,
    uploadThroughput: (PROFILE.upKbps * 1024) / 8,
  });
}

/** A chain call longer than this would reach the meter without its body, which fails the task. */
const MAX_CALL_BYTES = 16 * 1024 * 1024;

type RpcCall = { id?: unknown; method?: string };
type RpcReply = { id?: unknown; result?: unknown };

function parseAll<T>(text: string): T[] {
  try {
    const body = JSON.parse(text) as T | T[] | null;
    return Array.isArray(body) ? body : body ? [body] : [];
  } catch {
    return [];
  }
}

/**
 * Counts the app's chain reads and notes when it first sees each receipt.
 *
 * It listens on its own debugging session and not with `page.on('request')`
 * and `page.on('response')` (#4770): those make Playwright mirror every
 * request and response of the page, script files included, and its mirror
 * lost track of one while a page was being replaced ("Object with guid
 * response@… was not bound in the connection"), which ended the run. Here
 * only the chain calls are looked at, and only a receipt's reply is read.
 */
export class PageMeter {
  private reads = 0;
  private receiptIds = new Set<string>();
  private fault?: string;
  readonly receiptsAt: number[] = [];

  private constructor() {}

  /** Starts counting on `page`; what it sent before is not counted. */
  static async on(page: Page): Promise<PageMeter> {
    const meter = new PageMeter();
    const cdp = await page.context().newCDPSession(page);
    /** Receipt calls in flight, with the moment their reply began to arrive. */
    const awaiting = new Map<string, number | undefined>();

    cdp.on('Network.requestWillBeSent', ({ requestId, request }) => {
      if (request.method !== 'POST' || !/\/rpc\/\d+/.test(request.url)) return;
      if (request.postData === undefined) {
        meter.fault = `the browser did not report the body of a chain call to ${request.url}`;
        return;
      }
      const calls = parseAll<RpcCall>(request.postData);
      meter.reads += calls.length;
      const receipts = calls.filter((c) => c.method === 'eth_getTransactionReceipt');
      for (const c of receipts) meter.receiptIds.add(JSON.stringify(c.id));
      if (receipts.length > 0) awaiting.set(requestId, undefined);
    });
    cdp.on('Network.responseReceived', ({ requestId }) => {
      if (awaiting.has(requestId)) awaiting.set(requestId, Date.now());
    });
    cdp.on('Network.loadingFailed', ({ requestId }) => void awaiting.delete(requestId));
    cdp.on('Network.loadingFinished', ({ requestId }) => {
      const at = awaiting.get(requestId);
      awaiting.delete(requestId);
      if (at === undefined) return;
      cdp.send('Network.getResponseBody', { requestId }).then(
        ({ body, base64Encoded }) => {
          const replies = parseAll<RpcReply>(base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body);
          if (replies.some((r) => meter.receiptIds.has(JSON.stringify(r.id)) && r.result)) meter.receiptsAt.push(at);
        },
        () => {
          /* the page moved on before the reply could be read: not a receipt it showed */
        },
      );
    });
    await cdp.send('Network.enable', { maxPostDataSize: MAX_CALL_BYTES });
    return meter;
  }

  /** Reads so far; take the difference across a task. */
  get readCount(): number {
    // Never a silent undercount: a figure that misses calls would pass its budget.
    if (this.fault) throw new Error(this.fault);
    return this.reads;
  }

  /** The last receipt the app read at or before `t`. */
  lastReceiptBefore(t: number): number | undefined {
    return this.receiptsAt.filter((r) => r <= t).at(-1);
  }
}

/** Signatures and transactions the wallet was asked for so far. */
export function prompts(flags: WalletFlags): { signatures: number; transactions: number } {
  const typed = Object.values(flags.typedDataRequests).reduce((n, v) => n + v, 0);
  return { signatures: typed + flags.messageRequests, transactions: flags.sentTransactions };
}

/** Adds figures to the run's file, keeping what earlier tasks wrote. */
export function record(figures: Record<string, number>): void {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  let now: Record<string, number> = {};
  try {
    now = JSON.parse(fs.readFileSync(FIGURES_FILE, 'utf8')) as Record<string, number>;
  } catch {
    /* first task of the run */
  }
  fs.writeFileSync(FIGURES_FILE, JSON.stringify({ ...now, ...figures }, null, 2) + '\n');
}

/**
 * One task's figures, from its start (before the page opens) to the moment
 * its finish card shows the measured outcome.
 */
export class TaskMeter {
  private readsAtStart: number;
  private promptsAtStart: { signatures: number; transactions: number };
  private quoteFrom?: number;
  quoteMs?: number;

  constructor(
    readonly name: string,
    private readonly meter: PageMeter,
    private readonly flags: WalletFlags,
  ) {
    this.readsAtStart = meter.readCount;
    this.promptsAtStart = prompts(flags);
  }

  /** The user asks for the review (the amount is typed). */
  quoteAsked(): void {
    this.quoteFrom = Date.now();
  }

  /** The review shows figures that can be sent. */
  quoteShown(): void {
    if (this.quoteFrom !== undefined) this.quoteMs = Date.now() - this.quoteFrom;
  }

  /** The finish card shows the new state: records the task's figures. */
  finished(): Record<string, number> {
    const at = Date.now();
    const p = prompts(this.flags);
    const figures: Record<string, number> = {
      [`${this.name}.signatures`]: p.signatures - this.promptsAtStart.signatures,
      [`${this.name}.transactions`]: p.transactions - this.promptsAtStart.transactions,
      [`${this.name}.reads`]: this.meter.readCount - this.readsAtStart,
    };
    if (this.quoteMs !== undefined) figures[`${this.name}.quoteMs`] = this.quoteMs;
    const receipt = this.meter.lastReceiptBefore(at);
    if (receipt !== undefined) figures[`${this.name}.confirmToScreenMs`] = at - receipt;
    record(figures);
    return figures;
  }
}
