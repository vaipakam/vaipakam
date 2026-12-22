/**
 * providerNotices.ts — what an operator is told about a network's providers
 * (#4921). Pure: it reads the health `providers.ts` keeps and what was already
 * said, and answers with the notices due now.
 *
 *  - Refused credentials (HTTP 401 or 403) are said at once: only an operator
 *    can fix them.
 *  - A provider that has kept faulting for {@link OUTAGE_NOTICE_MS} is said
 *    when the network has another one, because then nothing else shows it: the
 *    keeper goes on working. With a single provider every pass of that
 *    network already says what it could not read.
 *  - A standing one is said again every {@link NOTICE_REPEAT_MS}.
 *  - The end is said only for a provider whose fault was said, and only once
 *    it has answered again.
 *
 * A notice names the network and the provider's position, never its URL.
 */
import type { NetworkHealth, ProviderOutage } from './providers';

/** How long a provider keeps faulting before an operator is told. */
export const OUTAGE_NOTICE_MS = 5 * 60_000;

/** How often a standing fault is said again. */
export const NOTICE_REPEAT_MS = 6 * 3_600_000;

/** A fault that was said: which kind, since when, and when it was last said. */
export interface Noticed {
  kind: ProviderOutage['kind'];
  sinceMs: number;
  saidMs: number;
}

/** By `chainId:position`. */
export type NoticeMemory = Readonly<Record<string, Noticed>>;

export interface ProviderNotice {
  /** The memory's key for this provider. */
  key: string;
  text: string;
  /** What the memory holds once this notice is accepted; null forgets it. */
  then: Noticed | null;
}

const minutes = (ms: number): string => `${Math.max(1, Math.round(ms / 60_000))} min`;

function line(net: NetworkHealth, position: number, o: ProviderOutage): string {
  const who = `Keeper network ${net.chainId}: provider ${position} of ${net.of}`;
  const now = net.serving === null ? 'No provider of this network has answered yet.' : `Provider ${net.serving} answered last.`;
  return o.kind === 'auth'
    ? `${who} refused the keeper's credentials (${o.why}). It is tried last until it accepts them; check that provider's key on the machine. ${now}`
    : `${who} has kept failing for ${minutes(o.lastMs - o.sinceMs)} (last: ${o.why}). ${now}`;
}

/** The notices due at `nowMs`, in network and position order. */
export function providerNotices(health: readonly NetworkHealth[], memory: NoticeMemory, nowMs: number): ProviderNotice[] {
  const out: ProviderNotice[] = [];
  for (const net of health) {
    for (const { position, outage, answeredMs } of net.providers) {
      const key = `${net.chainId}:${position}`;
      const said = memory[key];
      if (outage === null) {
        if (said && answeredMs !== null) {
          out.push({ key, text: `Keeper network ${net.chainId}: provider ${position} of ${net.of} is answering again.`, then: null });
        }
        continue;
      }
      const due = outage.kind === 'auth' || (net.of > 1 && outage.lastMs - outage.sinceMs >= OUTAGE_NOTICE_MS);
      if (!due) continue;
      // Said before, and nothing has faulted since: there is no news to repeat.
      const repeat = said !== undefined && said.kind === outage.kind;
      if (repeat && (nowMs - said.saidMs < NOTICE_REPEAT_MS || outage.lastMs <= said.saidMs)) continue;
      out.push({ key, text: line(net, position, outage), then: { kind: outage.kind, sinceMs: outage.sinceMs, saidMs: nowMs } });
    }
  }
  return out;
}

/** Which provider answered last on each network: `84532 2/2, 421614 1/1`. */
export function servingText(health: readonly NetworkHealth[]): string {
  return health.map((n) => `${n.chainId} ${n.serving ?? 'none'}/${n.of}`).join(', ');
}

/** The memory as read back from disk; anything that does not read as one is left out. */
export function parseNoticeMemory(raw: unknown): NoticeMemory {
  if (typeof raw !== 'object' || raw === null) return {};
  const out: Record<string, Noticed> = {};
  for (const [key, v] of Object.entries(raw)) {
    const n = v as Partial<Noticed> | null;
    if (!/^\d+:\d+$/.test(key) || typeof n !== 'object' || n === null) continue;
    if ((n.kind !== 'auth' && n.kind !== 'fault') || !Number.isSafeInteger(n.sinceMs) || !Number.isSafeInteger(n.saidMs)) continue;
    out[key] = { kind: n.kind, sinceMs: n.sinceMs!, saidMs: n.saidMs! };
  }
  return out;
}
