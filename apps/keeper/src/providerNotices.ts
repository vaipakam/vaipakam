/**
 * providerNotices.ts — what an operator is told about a network's providers
 * (#4921). Pure: it reads the health `providers.ts` keeps and what was already
 * said, and answers with the notices due now.
 *
 *  - What only an operator can fix is said at once: refused credentials (HTTP
 *    401 or 403), a provider of another network, an entry that is no URL.
 *  - A provider that has kept faulting for {@link OUTAGE_NOTICE_MS} is said
 *    when the network has another one, because then nothing else shows it: the
 *    keeper goes on working. With a single provider every pass of that
 *    network already says what it could not read.
 *  - A standing one is said again every {@link NOTICE_REPEAT_MS}, whatever it
 *    changes to meanwhile. Only an outage that turns into something an operator
 *    must fix is said once more before that.
 *  - The end is said only for a provider whose fault was said, and only once
 *    it has answered again.
 *
 * A notice names the network and the provider's position, never its URL.
 */
import type { FaultKind, NetworkHealth, ProviderOutage } from './providers';

/** How long a provider keeps faulting before an operator is told. */
export const OUTAGE_NOTICE_MS = 5 * 60_000;

/** How often a standing fault is said again. */
export const NOTICE_REPEAT_MS = 6 * 3_600_000;

/** A fault that was said: which kind, since when, and when it was last said. */
export interface Noticed {
  kind: FaultKind;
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

const KINDS: ReadonlySet<unknown> = new Set<FaultKind>(['fault', 'auth', 'network', 'setting']);

const minutes = (ms: number): string => `${Math.max(1, Math.round(ms / 60_000))} min`;

const OPERATOR_FIX: Readonly<Record<Exclude<FaultKind, 'fault'>, string>> = {
  auth: 'It is tried last until it accepts them; check its key on the machine.',
  network: 'It is not used; check the network its address belongs to.',
  setting: "It is not used; check the entry in the network's RPC setting.",
};

function line(who: string, net: NetworkHealth, position: number, o: ProviderOutage): string {
  const now = net.serving === null ? 'No provider of this network has answered yet.' : `Provider ${net.serving} answered last.`;
  if (o.kind === 'fault') return `${who} has kept failing for ${minutes(o.lastMs - o.sinceMs)} (last: ${o.why}). ${now}`;
  const what = o.kind === 'auth' ? `refused the credentials it was sent (${o.why})` : o.why;
  return `${who} ${what}. ${OPERATOR_FIX[o.kind]} ${now}`;
}

/** The notices due at `nowMs`, in network and position order. `service` is who speaks. */
export function providerNotices(health: readonly NetworkHealth[], memory: NoticeMemory, nowMs: number, service = 'Keeper'): ProviderNotice[] {
  const out: ProviderNotice[] = [];
  for (const net of health) {
    for (const { position, outage, answeredMs } of net.providers) {
      const key = `${net.chainId}:${position}`;
      const said = memory[key];
      const who = `${service} network ${net.chainId}: provider ${position} of ${net.of}`;
      if (outage === null) {
        if (said && answeredMs !== null) {
          out.push({ key, text: `${who} is answering again.`, then: null });
        }
        continue;
      }
      const due = outage.kind !== 'fault' || (net.of > 1 && outage.lastMs - outage.sinceMs >= OUTAGE_NOTICE_MS);
      if (!due) continue;
      // Said before, and nothing has faulted since: there is no news to repeat.
      const worse = said?.kind === 'fault' && outage.kind !== 'fault';
      if (said && !worse && (nowMs - said.saidMs < NOTICE_REPEAT_MS || outage.lastMs <= said.saidMs)) continue;
      out.push({ key, text: line(who, net, position, outage), then: { kind: outage.kind, sinceMs: outage.sinceMs, saidMs: nowMs } });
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
    if (!KINDS.has(n.kind) || !Number.isSafeInteger(n.sinceMs) || !Number.isSafeInteger(n.saidMs)) continue;
    out[key] = { kind: n.kind!, sinceMs: n.sinceMs!, saidMs: n.saidMs! };
  }
  return out;
}
