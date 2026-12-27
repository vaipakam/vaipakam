/**
 * Delivery + persistence, with ONE contract instead of per-call-site
 * handling.
 *
 * This module exists because the same defect was found four times across
 * review rounds (#1443 r5 P2, r6 P1, r7 P1 twice), each time in a
 * different call site: a D1 read fails, or a D1 write fails, or the dedup
 * query fails, and the rejection escapes to the tick's outer catch, which
 * replaces every already-computed ledger finding with a generic
 * "watcher down" message. Complete evidence of a real violation, thrown
 * away because a bookkeeping call failed. Patching each site in turn kept
 * leaving the next one, so the rule is stated once and enforced here:
 *
 * 1. **Evidence already computed is always delivered.** No storage
 *    failure may prevent a send. The findings were computed from chain
 *    reads that already succeeded; D1 only decides whether to SUPPRESS a
 *    repeat, and "we could not check" must degrade to "send it" — never
 *    to "send nothing".
 * 2. **Dedup is best-effort.** If the query rejects, everything is sent
 *    unsuppressed.
 * 3. **Recording is best-effort.** If the write rejects, the alerts have
 *    already gone out; the tick must not then report itself as failed.
 * 4. **Degradation is reported, never swallowed.** A storage failure
 *    freezes the windowed detectors below their thresholds, so it is a
 *    health problem in its own right: it fails the tick and is announced
 *    on the same channel.
 */

import { describeFailure } from './errors';
import type { Finding } from './finding';
import type { AlertStore, DueAlert, StoreOp } from './store';
import { sendOpsMessage, TELEGRAM_MAX_CHARS, type TelegramTarget } from './telegram';

/** Between two findings packed into one message. */
export const ALERT_SEPARATOR = '\n\n━━━━━━━━━━\n\n';

/** One Telegram message: the findings it carries and its text. */
export interface AlertBatch {
  /** Advisory-only messages are sent without a notification. */
  silent: boolean;
  findings: Finding[];
  text: string;
}

/**
 * Pack findings into as few messages as fit under `maxChars`.
 *
 * Criticals and advisories never share a message, so a critical always
 * notifies and an advisory never does. Criticals go first. Order within a
 * severity is kept. A finding whose own text is over the limit gets a message
 * to itself, which `sendOpsMessage` truncates as it always has; it is never
 * cut to make room for another.
 */
export function packAlerts(
  findings: readonly Finding[],
  format: (finding: Finding) => string,
  maxChars: number,
): AlertBatch[] {
  const batches: AlertBatch[] = [];
  for (const silent of [false, true]) {
    let current: AlertBatch | null = null;
    for (const finding of findings) {
      if ((finding.severity === 'advisory') !== silent) continue;
      const body = format(finding);
      if (current && current.text.length + ALERT_SEPARATOR.length + body.length <= maxChars) {
        current.text += ALERT_SEPARATOR + body;
        current.findings.push(finding);
        continue;
      }
      current = { silent, findings: [finding], text: body };
      batches.push(current);
    }
  }
  return batches;
}

/**
 * Which parts of the alert state failed this tick, each with why, or `null`.
 */
export interface StorageRecord {
  /** Repeat suppression: checking it, or recording what was sent. */
  dedupe: string | null;
  /** The windowed runs, and clearing what no longer fires. */
  streaks: string | null;
  /** The event-alert scan positions. */
  cursors: string | null;
}

/**
 * The one record of what happened this tick. Health, the storage notice and
 * the summary are all read from it.
 */
export interface DeliveryReport {
  /** Findings delivered to the channel this tick. */
  sent: number;
  /**
   * Everything handed to the channel — findings, the probe and the storage
   * notice — and how each went. A finding counts as one, however many share
   * a message.
   */
  attempted: number;
  accepted: number;
  rejected: number;
  /** The probe's own result, `null` when none was sent. */
  probe: boolean | null;
  /** See {@link verdictOf}. */
  verified: boolean | null;
  storage: StorageRecord;
  /** Any part of {@link StorageRecord} failed. */
  stateDegraded: boolean;
  /**
   * Keys of the findings that reached the operator: sent this tick, or
   * suppressed because the same alert was already sent inside the repeat
   * window. A finding whose send failed, or that went only to the Worker
   * log because no destination is configured, is NOT here. The event-alert
   * scan advances its position only past these (`eventAlerts.ts`).
   */
  delivered: Set<string>;
}

/**
 * Whether delivery worked: `null` only when nothing was tried, `false` when
 * anything was rejected, whatever a later message says.
 */
export function verdictOf(attempted: number, rejected: number): boolean | null {
  if (rejected > 0) return false;
  return attempted > 0 ? true : null;
}

export interface DeliveryRequest {
  store: AlertStore;
  telegram: TelegramTarget | null;
  findings: readonly Finding[];
  repeatSeconds: number;
  now: number;
  /** `false` when the streak read already failed — skips dedup entirely. */
  dedupAvailable: boolean;
  /** Writes to persist, DESCRIBED not prepared — see `store.ts`. */
  writes: readonly StoreOp[];
  /** Event-scan positions, which follow what was delivered. */
  cursorWrites?: (delivered: ReadonlySet<string>) => readonly StoreOp[];
  /** Manual-verification probe text, or `null` on scheduled ticks. */
  probeText: string | null;
  format: (finding: Finding) => string;
}

export async function deliverFindings(
  req: DeliveryRequest,
): Promise<DeliveryReport> {
  const report: DeliveryReport = {
    sent: 0,
    attempted: 0,
    accepted: 0,
    rejected: 0,
    probe: null,
    verified: null,
    storage: {
      dedupe: req.dedupAvailable ? null : 'the alert state could not be read, so no repeat was checked',
      streaks: req.dedupAvailable ? null : 'the stored runs could not be read',
      cursors: null,
    },
    stateDegraded: !req.dedupAvailable,
    delivered: new Set<string>(),
  };

  const save = async (part: keyof StorageRecord, ops: readonly StoreOp[]) => {
    const committed = await req.store.commit(ops);
    if (!committed.ok) {
      report.storage[part] = describeFailure(committed.failure);
      report.stateDegraded = true;
    }
  };

  if (!req.telegram) {
    console.error(
      'DEGRADED: TG_OPS_BOT_TOKEN / TG_OPS_CHAT_ID unset — findings are being written to transient Worker logs and delivered to NO ONE.',
    );
    for (const f of req.findings) {
      console.error(`[${f.severity}] ${f.code} chain=${f.chainId}: ${f.title}\n${f.detail}`);
    }
    // The observations themselves are still valid, so the windowed
    // detectors keep accumulating: an unconfigured pager must not also
    // cost the runs their evidence, or restoring it would be followed by
    // another full window of silence (#1443 r8).
    await save('streaks', req.writes);
    await save('cursors', req.cursorWrites?.(report.delivered) ?? []);
    return report;
  }
  const telegram = req.telegram;
  const send = async (text: string, silent: boolean, count: number): Promise<boolean> => {
    const ok = await sendOpsMessage(telegram, text, silent);
    report.attempted += count;
    if (ok) report.accepted += count;
    else report.rejected += count;
    report.verified = verdictOf(report.attempted, report.rejected);
    return ok;
  };

  const candidates: DueAlert[] = req.findings.map((f) => ({
    key: f.key,
    fingerprint: f.fingerprint,
    once: f.once === true,
  }));

  // Rule 2 — dedup is best-effort. The store cannot throw, so there is
  // no path by which this decision escapes the boundary.
  let dueList = candidates;
  if (req.dedupAvailable && candidates.length > 0) {
    const picked = await req.store.selectDue(candidates, req.repeatSeconds, req.now);
    if (picked.ok) {
      dueList = picked.value;
      // Not due = sent before with this fingerprint inside the window.
      const due = new Set(dueList.map((c) => c.key));
      for (const c of candidates) if (!due.has(c.key)) report.delivered.add(c.key);
    } else {
      report.storage.dedupe = describeFailure(picked.failure);
      report.stateDegraded = true;
      dueList = candidates;
    }
  }

  // Rule 1 — deliver, packed into as few messages as fit (`packAlerts`).
  // Each message is one subrequest, and Workers Free allows 50 per tick, so
  // one message per finding let a burst of findings starve the tick's own
  // reads and the probe. Counts stay per FINDING: `sent` and `failures` say
  // how many findings were delivered or lost, not how many messages.
  const byKey = new Map(req.findings.map((f) => [f.key, f]));
  const due = dueList
    .map((s) => byKey.get(s.key))
    .filter((f): f is Finding => f !== undefined);
  const confirmed: StoreOp[] = [];
  for (const batch of packAlerts(due, req.format, TELEGRAM_MAX_CHARS)) {
    const ok = await send(batch.text, batch.silent, batch.findings.length);
    if (!ok) {
      // Rule 4, in miniature: the send failed, so this is the ONLY
      // surviving copy of the operands. A transient critical that clears
      // before the retry would otherwise lose its figures entirely.
      for (const finding of batch.findings) {
        console.error(
          `mesh-watcher: UNDELIVERED ${finding.severity} ${finding.code} chain=${finding.chainId}\n${req.format(finding)}`,
        );
      }
      continue;
    }
    for (const finding of batch.findings) {
      report.sent += 1;
      report.delivered.add(finding.key);
      confirmed.push({
        kind: 'recordAlert',
        key: finding.key,
        fingerprint: finding.fingerprint,
        at: req.now,
      });
    }
  }

  if (req.probeText) report.probe = await send(req.probeText, false, 1);

  // Rule 3 — recording is best-effort, and construction happens inside
  // the store's own guard (`store.ts`), not here. The runs are written
  // first: clearing what stopped firing must not remove what was just sent.
  await save('streaks', req.writes);
  await save('dedupe', confirmed);
  await save('cursors', req.cursorWrites?.(report.delivered) ?? []);

  // Rule 4 — announce the degradation, naming only the parts that failed. A
  // frozen streak table means both windowed detectors sit below their
  // thresholds indefinitely while everything else looks fine, so this must
  // reach the operator rather than living only in Worker logs.
  if (report.stateDegraded) {
    const { dedupe, streaks, cursors } = report.storage;
    const parts = [
      streaks &&
        `Windowed runs: ${streaks}. The windowed advisories (stuck-settlement, report-lag) cannot accumulate until this clears.`,
      dedupe && `Repeat suppression: ${dedupe}. Expect duplicates.`,
      cursors && `Event-alert position: ${cursors}. The same events will be read again.`,
    ].filter(Boolean);
    await send(
      `🔴 CRITICAL — VPFI recycling mesh\n` +
        `Alert state storage is degraded\n` +
        `chain: n/a\n\n` +
        `${parts.join('\n')}\n\n` +
        `Ledger findings are computed from chain reads and do not depend on storage.`,
      false,
      1,
    );
  }

  return report;
}
