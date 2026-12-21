/**
 * Chain-only mode (#4850): the per-network spend cap (Security condition 5).
 *
 * While the mode runs, nothing in a database bounds what the keeper may send,
 * so the machine bounds it locally. Each send is charged, before it is signed,
 * at the most its fee can cost (gas limit × fee per gas, the same figure the
 * signing guard bounds by `GAS_MAX_TX_FEE_WEI`), against two budgets per
 * network: one per rolling hour and one for the whole stay in the mode. Both
 * are counted in that network's own fee ceiling, so one setting means the
 * same on every network:
 *
 *   hour budget = CHAIN_ONLY_SENDS_PER_HOUR × the network's max fee per send
 *   mode budget = CHAIN_ONLY_SENDS_PER_MODE × the network's max fee per send
 *
 * A send that would pass either budget is refused unsigned, and the refusal
 * is what the mode's alert names. Charging the worst case, not the fee paid,
 * keeps the bound true without waiting for a receipt.
 */

export const DEFAULT_SENDS_PER_HOUR = 20;
export const DEFAULT_SENDS_PER_MODE = 200;
const HOUR_MS = 60 * 60_000;

/** Read a positive whole number of sends, or the default when unset. Null when malformed. */
export function readSendCount(raw: string | undefined, dflt: number): number | null {
  if (raw === undefined || raw.trim() === '') return dflt;
  const t = raw.trim();
  if (!/^[0-9]+$/.test(t)) return null;
  const n = Number(t);
  return Number.isSafeInteger(n) && n >= 1 && n <= 10_000 ? n : null;
}

/** The spend as stored on disk. */
export type SpendSnapshot = { chainId: number; total: string; charges: { atMs: number; wei: string }[] }[];

interface Charge {
  atMs: number;
  wei: bigint;
}

/** The spend of one stay in the mode, per network. */
export class ChainOnlySpend {
  private readonly charges = new Map<number, Charge[]>();
  private readonly total = new Map<number, bigint>();

  constructor(
    private readonly sendsPerHour: number,
    private readonly sendsPerMode: number,
    /** Told after every charge, before the send is signed, so the host can
     *  keep the spend on disk and a restart mid-stay does not reset it. */
    private readonly onCharge?: (snapshot: SpendSnapshot) => void,
  ) {}

  /** The spend as plain data (wei as decimal strings). */
  snapshot(): SpendSnapshot {
    const ids = new Set([...this.charges.keys(), ...this.total.keys()]);
    return [...ids]
      .sort((a, b) => a - b)
      .map((chainId) => ({
        chainId,
        total: (this.total.get(chainId) ?? 0n).toString(),
        charges: (this.charges.get(chainId) ?? []).map((c) => ({ atMs: c.atMs, wei: c.wei.toString() })),
      }));
  }

  /**
   * A spend read back from disk, or null when it is malformed (the host then
   * sends nothing: a spend it cannot read is never taken as zero).
   */
  static restore(raw: unknown, sendsPerHour: number, sendsPerMode: number, onCharge?: (s: SpendSnapshot) => void): ChainOnlySpend | null {
    if (!Array.isArray(raw)) return null;
    const out = new ChainOnlySpend(sendsPerHour, sendsPerMode, onCharge);
    const wei = (v: unknown): bigint | null => (typeof v === 'string' && /^[0-9]{1,78}$/.test(v) ? BigInt(v) : null);
    for (const row of raw) {
      if (typeof row !== 'object' || row === null) return null;
      const r = row as Record<string, unknown>;
      if (!Number.isSafeInteger(r.chainId) || out.total.has(r.chainId as number)) return null;
      const total = wei(r.total);
      if (total === null || !Array.isArray(r.charges)) return null;
      const charges: Charge[] = [];
      for (const c of r.charges) {
        if (typeof c !== 'object' || c === null) return null;
        const cc = c as Record<string, unknown>;
        const w = wei(cc.wei);
        if (!Number.isSafeInteger(cc.atMs) || w === null) return null;
        charges.push({ atMs: cc.atMs as number, wei: w });
      }
      out.total.set(r.chainId as number, total);
      out.charges.set(r.chainId as number, charges);
    }
    return out;
  }

  /**
   * Charge one send of at most `costWei`, against budgets built from the
   * network's max fee per send. Returns why it is refused (nothing is charged
   * then), or null when it was charged.
   */
  charge(chainId: number, costWei: bigint, maxTxFeeWei: bigint, nowMs: number): string | null {
    if (costWei <= 0n || maxTxFeeWei <= 0n) return 'the send has no bounded fee';
    const hourBudget = maxTxFeeWei * BigInt(this.sendsPerHour);
    const modeBudget = maxTxFeeWei * BigInt(this.sendsPerMode);
    // A charge stamped after `nowMs` (the wall clock was set back) is kept:
    // it was just spent, and dropping it would refill the hour. It ages out
    // once the clock passes its stamp by an hour.
    const recent = (this.charges.get(chainId) ?? []).filter((c) => nowMs - c.atMs < HOUR_MS);
    const hour = recent.reduce((s, c) => s + c.wei, 0n);
    const stay = this.total.get(chainId) ?? 0n;
    if (stay + costWei > modeBudget) {
      return `the chain-only spend cap for this stay is reached on network ${chainId} (${stay} wei charged of ${modeBudget})`;
    }
    if (hour + costWei > hourBudget) {
      return `the chain-only hourly spend cap is reached on network ${chainId} (${hour} wei charged in the last hour of ${hourBudget})`;
    }
    recent.push({ atMs: nowMs, wei: costWei });
    this.charges.set(chainId, recent);
    this.total.set(chainId, stay + costWei);
    this.onCharge?.(this.snapshot());
    return null;
  }

  /** Wei charged on `chainId` during this stay. */
  spent(chainId: number): bigint {
    return this.total.get(chainId) ?? 0n;
  }
}

/** The most a prepared request's fee can cost, or null when it is unbounded. */
export function worstCaseFee(request: { gas?: bigint; gasPrice?: bigint; maxFeePerGas?: bigint }): bigint | null {
  const perGas = request.maxFeePerGas ?? request.gasPrice;
  if (typeof request.gas !== 'bigint' || typeof perGas !== 'bigint') return null;
  return request.gas * perGas;
}
