/**
 * What the speed tier measures on one page (#4443 part 2): the phone and
 * network profile it runs under, the chain reads the app's read client
 * sends, the wallet prompts, and the moments a task's timings are taken
 * from. The figures go to `e2e/.state/perf-figures.json`, which
 * `scripts/perf-budget.mjs --source tasks` checks against the budgets.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Page, Request } from '@playwright/test';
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

type RpcCall = { id?: unknown; method?: string };

function rpcBody(req: Request): RpcCall[] {
  if (req.method() !== 'POST' || !/\/rpc\/\d+/.test(req.url())) return [];
  try {
    const body = JSON.parse(req.postData() ?? 'null') as RpcCall | RpcCall[] | null;
    return Array.isArray(body) ? body : body ? [body] : [];
  } catch {
    return [];
  }
}

/** Counts the app's chain reads and notes when it first sees each receipt. */
export class PageMeter {
  private reads = 0;
  private receiptIds = new Set<string>();
  readonly receiptsAt: number[] = [];

  constructor(page: Page) {
    page.on('request', (req) => {
      const calls = rpcBody(req);
      this.reads += calls.length;
      for (const c of calls) if (c.method === 'eth_getTransactionReceipt') this.receiptIds.add(JSON.stringify(c.id));
    });
    page.on('response', async (res) => {
      const calls = rpcBody(res.request());
      if (!calls.some((c) => c.method === 'eth_getTransactionReceipt')) return;
      const at = Date.now();
      try {
        const body = (await res.json()) as { id?: unknown; result?: unknown } | { id?: unknown; result?: unknown }[];
        const replies = Array.isArray(body) ? body : [body];
        if (replies.some((r) => this.receiptIds.has(JSON.stringify(r.id)) && r.result)) this.receiptsAt.push(at);
      } catch {
        /* not JSON: not a receipt */
      }
    });
  }

  /** Reads so far; take the difference across a task. */
  get readCount(): number {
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
