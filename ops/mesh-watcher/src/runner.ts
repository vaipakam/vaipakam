/**
 * Tick orchestration: read the mesh, evaluate both tiers, deliver what is
 * due, persist what the windowed signals need next time.
 */

import { assertAbiShape } from './abi';
import {
  deploymentAddressLabels,
  deploymentFor,
  isCoverageGap,
  resolveChain,
  verifyChainIdentity,
  type CoverageGap,
} from './chains';
import { deliverFindings, verdictOf } from './deliver';
import { classify, describeFailure } from './errors';
import {
  EVENT_ALERT_CODES,
  WATCHED,
  assertEventAbiShape,
  eventCursorWrites,
  eventStartWrites,
  scanEvents,
  type EventScan,
  type WatchedContractId,
} from './eventAlerts';
import { hashIdentity, makeFinding } from './finding';
import { assessHealth } from './health';
import { unjudgedCodes } from './judged';
import { stepSignal, type Observation } from './signal';
import { AlertStore, type StoreOp } from './store';
import {
  readAlertRepeatFallback,
  readConfig,
  readTelegramTarget,
  type Env,
} from './env';
import {
  checkHardInvariants,
  checkSaleVenues,
  fmt,
  lagPairs,
  lagLabels,
  reportLagConditions,
  stuckSettlementCondition,
  type Finding,
  type StreakState,
} from './invariants';
import { observeMesh } from './mesh';
import {
  MANUAL_SLOT_STEP_SECONDS,
  ownedAlertChainIds,
  resolveTickScope,
  slotIndex,
  type TickRequest,
} from './rotation';
import { JOB_ALERT_CODES } from './scheduledJobs';
import { makeBaseRedactor } from './redact';
import { formatAlert, sendOpsMessage } from './telegram';

const STUCK_SIGNAL = 'stuck-settlement';
const REPORT_LAG_SIGNAL = 'report-lag';

/**
 * Why the stuck-settlement advisory is not a pager, restated in every
 * alert so the operator does not have to remember it.
 */
const STUCK_CAVEAT =
  'ADVISORY — this condition is NECESSARY but NOT SUFFICIENT. A chain with no claims, forfeits or expiries falling due in the window satisfies it legitimately: commitments stay reserved until a user or horizon event retires them. The settlement-EXPECTED qualifier that would make this pageable is open design work on vaipakam#5184. Treat as a prompt to look, not as evidence of a fault.';

export interface TickSummary {
  ok: boolean;
  /**
   * Whether an alert DESTINATION is configured.
   *
   * Surfaced because alert delivery is the whole point of the Worker: a
   * tick that found nothing and a tick whose findings went into transient
   * Worker logs look identical otherwise, so the documented post-deploy
   * `POST /run` check could not tell a working pager from one that will
   * discard every future alert (Codex #1443 r3). A tick is never `ok`
   * while this is false.
   */
  deliveryConfigured: boolean;
  /**
   * Whether delivery was actually EXERCISED and succeeded this tick.
   *
   * `deliveryConfigured` only says a token and chat id are present —
   * nonempty but invalid credentials, or a wrong chat id, still read as
   * configured, and a healthy tick with no findings never calls Telegram
   * at all. The documented post-deploy check would then certify a pager
   * that cannot deliver (Codex #1443 r4). `POST /run` therefore sends a
   * probe, so a green verification means a message actually landed.
   * `null` on cron ticks that had nothing to send.
   */
  deliveryVerified: boolean | null;
  /** Sends attempted this tick that Telegram rejected. */
  deliveryFailures: number;
  /** Any alert-state read or write failed — see `deliver.ts` rule 4. */
  stateDegraded: boolean;
  /** Which health preconditions failed. Empty when `ok`. */
  unhealthyBecause: string[];
  chainsObserved: number;
  /** The chain this tick observed — see `rotation.ts`. `null` when none. */
  observedChainId: number | null;
  /** The full rotation, canonical first; each tick observes one entry. */
  rotation: number[];
  critical: number;
  advisory: number;
  coverageGaps: number;
  sent: number;
  /**
   * The event-alert pass (`eventAlerts.ts`): whether it is armed, and what
   * it read this tick. `scanned` is empty when it is off, when the
   * observed chain carries none of the watched contracts, or when the read
   * failed (then a coverage gap says why). `backlogBlocks` is how many
   * finalized blocks are still to read after this tick.
   */
  eventAlerts: {
    armed: boolean;
    scanned: { contract: string; fromBlock: string; toBlock: string; events: number }[];
    backlogBlocks: string;
  };
  findings: { severity: string; code: string; chainId: number; title: string }[];
  error?: string;
}

/** The deployment keys the event pass reads addresses from. */
const EVENT_CONTRACT_KEYS: readonly WatchedContractId[] = WATCHED.map((c) => c.id);

/**
 * Run the event-alert pass on the chain this tick observed.
 *
 * Skipped (returns `null`) where the mesh read already reported the chain
 * unusable: no deployment, no RPC, or an endpoint that answers as another
 * network. And the pass confirms the endpoint's chain id ITSELF before
 * reading (Codex #3301 r3): an endpoint whose `eth_chainId` merely failed
 * is not proven to be this chain, and an empty log read through another
 * network would move this chain's position past events never read. The
 * check runs beside the position read, so it costs no round trip.
 */
async function runEventScan(
  env: Env,
  config: ReturnType<typeof readConfig>,
  store: AlertStore,
  chainId: number,
  meshGaps: readonly CoverageGap[],
): Promise<EventScan | null> {
  if (meshGaps.some((g) => g.chainId === chainId && g.reason === 'chain-mismatch')) return null;
  const row = deploymentFor(chainId);
  const target = resolveChain(env, chainId);
  if (!row || isCoverageGap(target)) return null;

  const addresses: Partial<Record<WatchedContractId, `0x${string}`>> = {};
  for (const key of EVENT_CONTRACT_KEYS) {
    const value = row[key];
    if (typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value)) {
      addresses[key] = value as `0x${string}`;
    }
  }
  if (Object.keys(addresses).length === 0) return null;

  const [identityGap, cursors] = await Promise.all([
    verifyChainIdentity(target, 'event-logs'),
    store.loadEventCursors(chainId),
  ]);
  if (identityGap) {
    return { findings: [], scans: [], starts: [], backlogBlocks: 0n, gap: identityGap };
  }
  if (!cursors.ok) {
    // Without the stored position the pass would restart its look-back and
    // re-send old events, so it does not read at all, and says so.
    return {
      findings: [],
      scans: [],
      starts: [],
      backlogBlocks: 0n,
      gap: {
        chainId,
        reason: 'no-rpc',
        source: 'event-logs',
        detail: `event alerts not read this tick — ${describeFailure(cursors.failure)}`,
        mark: `positions:${cursors.failure.kind}`,
      },
    };
  }

  return scanEvents({
    client: target.client,
    chainId,
    addresses,
    deployBlock: typeof row.deployBlock === 'number' ? BigInt(row.deployBlock) : null,
    cursors: cursors.value,
    logRange: config.eventAlerts.logRange,
    initialLookback: config.eventAlerts.initialLookback,
    labels: deploymentAddressLabels(chainId),
  });
}

/** Translate a signal transition into a store operation, if any. */
function pushStreak(
  into: StoreOp[],
  signal: string,
  chainId: number,
  transition: { action: 'save'; state: StreakState } | { action: 'clear' } | { action: 'keep' },
  at: number,
  slot: number,
): void {
  if (transition.action === 'save') {
    into.push({ kind: 'saveStreak', signal, chainId, state: transition.state, at, slot });
  } else if (transition.action === 'clear') {
    into.push({ kind: 'clearStreak', signal, chainId, slot });
  }
  // 'keep' — deliberately no write.
}

function chainLabel(chainId: number): string {
  const row = deploymentFor(chainId);
  return row ? `${row.chainSlug} (${chainId})` : `chain ${chainId}`;
}

/** Run one full tick. Never throws — failures surface as the summary's
 *  `error` plus an infrastructure alert, because a thrown scheduled
 *  handler is invisible outside the Cloudflare logs. */
export async function runTick(
  env: Env,
  options: {
    probeDelivery?: boolean;
    persistState?: boolean;
    /** Which chain to observe. Defaults to the wall-clock manual slot. */
    scope?: TickRequest;
  } = {},
): Promise<TickSummary> {
  // Manual `POST /run` reads the windowed state but never ADVANCES it.
  // The 6- and 130-tick windows are denominated in CRON observations, so
  // an operator running the endpoint a few times — during a delivery
  // outage, say — could otherwise manufacture a stuck-settlement
  // advisory advertised as 1.5 hours of stasis (Codex #1443 r6).
  const persistState = options.persistState ?? true;
  const now = Math.floor(Date.now() / 1000);
  // The scheduled time this run is counted under, so one firing delivered
  // twice advances a windowed run once.
  const slot = options.scope?.kind === 'cron' ? options.scope.scheduledTimeMs : Date.now();

  try {
    // Fail before any read if the compiled ABI no longer matches what the
    // readers assume — a mislabelled ledger figure would otherwise be
    // checked against the wrong invariant and reported as healthy.
    assertAbiShape();
    assertEventAbiShape();

    const config = readConfig(env);
    // Resolved INSIDE the try: an unsupported cron throws a configuration
    // failure here, which pages as a failed tick (#3144).
    const scope = resolveTickScope(
      options.scope ?? { kind: 'slot', index: slotIndex(Date.now(), MANUAL_SLOT_STEP_SECONDS) },
    );
    const obs = await observeMesh(env, config, scope);

    const findings: Finding[] = checkHardInvariants(
      obs,
      config.bucketCoverageToleranceWei,
      config.compositionSlackToleranceWei,
    );
    findings.push(...checkSaleVenues(obs));

    // ── Windowed advisories ──────────────────────────────────────────
    //
    // D1 FAILS OPEN. The hard invariants above are already computed and
    // stateless — a database outage must not discard a real ledger
    // violation whose complete evidence we already hold (Codex #1443 r5).
    // A failed load means the windowed advisories are skipped this tick
    // (their runs restart, which only delays them), the dedup layer is
    // bypassed so criticals go out unsuppressed, and the outage is
    // reported as its own critical finding.
    const store = new AlertStore(env.DB);
    let stuckPrior = new Map<number, StreakState>();
    const lagPrior = new Map<string, StreakState>();
    let stateAvailable = true;

    const loaded = await Promise.all([
      store.loadStreaks(STUCK_SIGNAL),
      ...lagLabels.map((l) => store.loadStreaks(`${REPORT_LAG_SIGNAL}/${l}`)),
    ]);
    const firstFailure = loaded.find((r) => !r.ok);
    if (firstFailure && !firstFailure.ok) {
      stateAvailable = false;
      findings.push(
        makeFinding({
          code: 'watcher-state-unavailable',
          variant: 'load',
          identity: [firstFailure.failure.kind],
          severity: 'critical',
          chainId: 0,
          title: 'Alert state database unreachable',
          detail:
            `The streak/dedup database could not be read, so the windowed advisories are NOT being evaluated this tick and repeat-suppression is bypassed.\n` +
            `Any hard ledger findings in this batch were computed BEFORE the failure and are still valid.\n\n` +
            describeFailure(firstFailure.failure),
        }),
      );
    } else {
      const first = loaded[0];
      if (first?.ok) stuckPrior = first.value;
      lagLabels.forEach((label, i) => {
        const r = loaded[i + 1];
        if (!r?.ok) return;
        for (const [chainId, st] of r.value) lagPrior.set(`${chainId}/${label}`, st);
      });
    }

    const streakWrites: StoreOp[] = [];

    for (const books of stateAvailable ? obs.books : []) {
      // Base's own books are inert by construction, so neither windowed
      // signal has a meaning there — `base-self-inert` is what guards
      // that chain id.
      if (books.chainId === obs.canonicalChainId) continue;

      const local = obs.freshLocals.get(books.chainId);

      const stuck = stuckSettlementCondition(books, local);
      // Judged against Base's mesh as it is now, or not at all.
      const stuckObs: Observation = !obs.membershipCurrent
        ? { state: 'unknown' }
        : stuck.holds
          ? { state: 'holds', marker: stuck.marker }
          : { state: 'clear' };
      const stuckOutcome = stepSignal(
        stuckPrior.get(books.chainId) ?? null,
        stuckObs,
        // Base-only observations move solely through day-close reports,
        // so they are judged on the report-cycle window — the short one
        // would fire once per cycle on a healthy chain.
        stuck.windowKind === 'local'
          ? config.stuckWindowTicks
          : config.reportLagWindowTicks,
        persistState,
        slot,
      );
      pushStreak(streakWrites, STUCK_SIGNAL, books.chainId, stuckOutcome.transition, now, slot);
      if (stuckOutcome.fire) {
        findings.push(makeFinding({
          code: STUCK_SIGNAL,
          variant: stuck.source,
          severity: 'advisory',
          chainId: books.chainId,
          title: 'Recycled commitments outstanding with no retirement',
          // The FIGURES THE BODY SHOWS — never the observation count,
          // which rises every tick and would defeat the quiet window.
          identity: [
            local ? local.outstandingRecycled : books.outstanding,
            local ? local.localRetired : books.retired,
            books.released,
            books.avail,
            local ? local.bucket : 0n,
          ],
          detail:
            `outstanding > 0 and retirement flat across the window\n` +
            `  outstanding       = ${fmt(local ? local.outstandingRecycled : books.outstanding)}\n` +
            `  retired (${stuck.source === 'chain' ? "chain's own" : 'base copy'})  = ${fmt(local ? local.localRetired : books.retired)}\n` +
            `  released          = ${fmt(books.released)}\n` +
            `  availability      = ${fmt(books.avail)}\n` +
            (local
              ? `  chain bucket      = ${fmt(local.bucket)}\n`
              : `  (chain unreachable this tick — retirement read from Base's copy, which also moves only when a report lands)\n`),
        }));
      }

      // One run PER CUMULATIVE. A single combined run reset every time an
      // unrelated field advanced, so a permanently-stuck one never fired.
      // With no local snapshot the lag conditions are UNKNOWN, not
      // false — and clearing a run on an unknown observation lets
      // intermittent RPC gaps erase up to 32.5 hours of valid evidence
      // repeatedly (Codex #1443 r7). Both sides are monotonic, so the
      // next real observation decides whether the run continues.
      const lagObservable = local !== undefined && obs.membershipCurrent;
      const firing = reportLagConditions(books, local).filter((c) => {
        // No local snapshot ⇒ UNKNOWN, not false. `stepSignal` keeps the
        // run rather than erasing it — see `signal.ts`.
        const obs: Observation = !lagObservable
          ? { state: 'unknown' }
          : c.holds
            ? { state: 'holds', marker: c.marker }
            : { state: 'clear' };
        const outcome = stepSignal(
          lagPrior.get(`${books.chainId}/${c.label}`) ?? null,
          obs,
          config.reportLagWindowTicks,
          persistState,
          slot,
        );
        pushStreak(
          streakWrites,
          `${REPORT_LAG_SIGNAL}/${c.label}`,
          books.chainId,
          outcome.transition,
          now,
          slot,
        );
        return outcome.fire;
      });

      if (firing.length > 0 && local) {
        findings.push(makeFinding({
          code: REPORT_LAG_SIGNAL,
          variant: firing.map((c) => c.label).join('+'),
          identity: [
            books.reported, books.retired, books.released,
            local.reportedCumulative, local.localRetired, local.localReleased,
          ],
          severity: 'advisory',
          chainId: books.chainId,
          title: 'Base has not accepted a newer report from this chain',
          // Figures only, for the same reason as the stuck signal above.
          // Every pair a day-close report carries, each marked with
          // whether it is the one lagging. Showing absorption alone
          // printed `behind by = 0` whenever retirement or release was
          // what actually triggered the advisory — omitting the only
          // evidence of the lag (Codex #1443 r2).
          detail:
            `Frozen and behind for the full window: ${firing.map((c) => c.label).join(', ')}\n` +
            lagPairs(books, local)
              .map(
                (p) =>
                  `  ${p.behind ? 'BEHIND' : '  ok  '} ${p.label.padEnd(11)} base = ${fmt(p.base)} | chain = ${fmt(p.chain)}` +
                  (p.behind ? `\n           behind by = ${fmt(p.chain - p.base)}` : ''),
              )
              .join('\n'),
        }));
      }
    }

    // ── Event alerts (#3239 item 3, #3237) ────────────────────────────
    // Off unless EVENT_ALERTS_ENABLED is exactly 'true'. Reads only the
    // chain this tick observed, like everything else here.
    const eventScan =
      config.eventAlerts.enabled && obs.observedChainId !== null
        ? await runEventScan(env, config, store, obs.observedChainId, obs.gaps)
        : null;
    if (eventScan) findings.push(...eventScan.findings);
    const gaps: CoverageGap[] = [...obs.gaps, ...(eventScan?.gap ? [eventScan.gap] : [])];

    // ── Coverage gaps ────────────────────────────────────────────────
    // Always surfaced. A watcher that quietly narrows its scope reports
    // "all clear" for chains it never looked at.
    for (const gap of gaps) {
      findings.push(makeFinding({
        code: 'coverage-gap',
        // Reason AND source: one chain can fail both its Base-side and
        // its own-ledger read in a tick, and both are `no-rpc`.
        variant: `${gap.reason}/${gap.source}`,
        // NOT the detail — a stale-head detail carries an age that rises
        // every tick and would defeat the quiet window (#1443 r8).
        //
        // The observed chain IS in the identity, for `chain-mismatch` only
        // (#1464 r4). Re-pointing a mirror from one wrong network to a
        // different wrong one changes the diagnosis an operator must act
        // on, while `[reason, source]` alone is unchanged — so the second
        // alert was suppressed for the full repeat window and the operator
        // kept working from the first chain id. Scoped to this reason
        // rather than added generally: it is a stable discriminator here
        // (a fixed observation about a configuration), not a rising value
        // like a stale-head age, so it cannot defeat the window.
        identity:
          gap.reason === 'chain-mismatch' && gap.observedChainId !== undefined
            ? [gap.reason, gap.source, String(gap.observedChainId)]
            : gap.mark
              ? [gap.reason, gap.source, gap.mark]
              : [gap.reason, gap.source],
        severity: 'advisory',
        chainId: gap.chainId,
        title: 'Chain not covered this tick',
        detail: gap.detail,
      }));
    }

    if (stateAvailable && persistState && obs.membershipCurrent) {
      streakWrites.push(
        // Runs for chains that have LEFT the mesh are stale — a later
        // re-add must serve its full window, not resume the old count.
        // Keyed on the EXPECTED set, not the successfully-read one: a
        // chain whose read merely failed is still in the mesh.
        // Chain 0 holds the job watch's run, which is not a chain's.
        { kind: 'pruneStreaks', keepChainIds: [0, ...obs.expectedChainIds] },
        // Only the observed chain's records (and chain 0's): another
        // chain's alerts were not evaluated this tick, so their absence
        // here says nothing about whether they cleared.
        {
          kind: 'retainAlerts',
          keepKeys: findings.map((f) => f.key),
          ownedChainIds: ownedAlertChainIds(obs.observedChainId),
          // Also spared: whatever this tick could not judge.
          spareCodes: [
            ...EVENT_ALERT_CODES,
            // The hourly job watch keeps its own records (`scheduledJobs.ts`).
            ...JOB_ALERT_CODES,
            ...unjudgedCodes(obs, gaps),
          ],
        },
      );
    }

    // ── Deliver ─────────────────────────────────────────────────────
    // One pipeline, one fail-open contract — see `deliver.ts` for why
    // this is not inline any more.
    const delivery = await deliverFindings({
      store,
      telegram: config.telegram,
      findings,
      repeatSeconds: config.alertRepeatSeconds,
      now,
      dedupAvailable: stateAvailable,
      writes: streakWrites,
      // The event pass's position moves only after delivery, and only past
      // what was delivered (`eventCursorWrites`). A manual run never moves
      // it, like the streaks: the next cron tick reads the same events, and
      // repeat suppression keeps an alert this run already sent from going
      // out twice. What a manual run does store is a FIRST start block
      // (`eventStartWrites`), or each run would start from a later one.
      cursorWrites:
        eventScan && stateAvailable && obs.observedChainId !== null
          ? (delivered) => [
              ...eventStartWrites(obs.observedChainId!, eventScan, now),
              ...(persistState
                ? eventCursorWrites(obs.observedChainId!, eventScan, delivered, now)
                : []),
            ]
          : undefined,
      probeText: options.probeDelivery
        ? `✅ vaipakam-mesh-watcher delivery probe — manual POST /run. ` +
          `Chain observed: ${obs.observedChainId === null ? 'none' : chainLabel(obs.observedChainId)} ` +
          `(rotation ${obs.rotation.join(', ')}). ` +
          `Critical: ${findings.filter((f) => f.severity === 'critical').length}. ` +
          `Advisory: ${findings.filter((f) => f.severity === 'advisory').length}. ` +
          `If you can read this, the ops pager works.`
        : null,
      format: (finding) =>
        formatAlert({
          severity: finding.severity,
          title: finding.title,
          chainLabel: chainLabel(finding.chainId),
          detail: finding.detail,
          footer: finding.code === STUCK_SIGNAL ? STUCK_CAVEAT : undefined,
        }),
    });

    if (delivery.storage.cursors) {
      // Not lost: the events are read again next tick and suppressed as
      // already sent. Reported so the position does not silently stall.
      console.error(`mesh-watcher: event-alert position not saved — ${delivery.storage.cursors}`);
    }

    const critical = findings.filter((f) => f.severity === 'critical').length;
    // An event alert is news, not a broken ledger: a queued governance
    // change must page, but it does not make the watcher unhealthy.
    const ledgerCritical = findings.filter(
      (f) => f.severity === 'critical' && !f.code.startsWith('event-alert'),
    ).length;
    const deliveryConfigured = config.telegram !== null;
    const health = assessHealth({
      criticalFindings: ledgerCritical,
      deliveryConfigured,
      deliveryFailures: delivery.rejected,
      deliveryVerified: delivery.verified,
      coverageGaps: gaps.length,
      stateDegraded: delivery.stateDegraded,
    });
    return {
      // Undeliverable alerts are not a healthy state, however clean the
      // ledgers are — so an unconfigured destination, a REJECTED send, or
      // a failed probe all fail the tick and the post-deploy check with
      // it. A silent pager is the one failure this Worker cannot report.
      // Coverage gaps keep their non-paging severity, but a watcher that
      // is not observing its full mesh is not HEALTHY — `curl --fail` on
      // a first-deploy verification with a missing mirror RPC must not
      // certify it (Codex #1443 r6).
      ok: health.ok,
      unhealthyBecause: health.failing,
      deliveryConfigured,
      deliveryVerified: delivery.verified,
      deliveryFailures: delivery.rejected,
      stateDegraded: delivery.stateDegraded,
      chainsObserved: obs.books.length,
      observedChainId: obs.observedChainId,
      rotation: [...obs.rotation],
      critical,
      advisory: findings.length - critical,
      coverageGaps: gaps.length,
      sent: delivery.sent,
      eventAlerts: {
        armed: config.eventAlerts.enabled,
        scanned: (eventScan?.scans ?? []).map((s) => ({
          contract: s.contract,
          fromBlock: s.from.toString(),
          toBlock: s.to.toString(),
          events: s.events.length,
        })),
        backlogBlocks: (eventScan?.backlogBlocks ?? 0n).toString(),
      },
      findings: findings.map((f) => ({
        severity: f.severity,
        code: f.code,
        chainId: f.chainId,
        title: f.title,
      })),
    };
  } catch (err) {
    // REDACT before this string touches a log or an alert: a failed
    // canonical read carries the provider URL, API key included.
    // CLASSIFIED, not forwarded — see `errors.ts`. The redactor is a
    // second layer only.
    const message = makeBaseRedactor(env)(
      describeFailure(classify(err, 'mesh watcher tick')),
    );
    console.error(`mesh-watcher tick failed: ${message}`);

    // Resolve the destination WITHOUT re-parsing the configuration that
    // may itself be what failed — see `readTelegramTarget`. The repeat
    // window falls back to its default here for the same reason.
    const telegram = readTelegramTarget(env);
    // The operator's configured cadence, resolved independently of
    // whatever knob made the tick throw.
    const repeat = readAlertRepeatFallback(env);
    const config = { telegram, alertRepeatSeconds: repeat.seconds };
    let attempted = 0;
    let rejected = 0;
    let stateDegraded = false;
    if (config.telegram) {
      // Route the self-failure alert through the same quiet window where
      // possible: an RPC or config outage lasts hours, and one message per
      // tick would bury the ledger alerts this Worker exists to deliver.
      // If D1 is itself the thing that is broken, fall back to sending —
      // noise beats silence when the watcher is blind.
      const store = new AlertStore(env.DB);
      const candidate = {
        key: 'watcher-tick-failed/tick:0',
        fingerprint: hashIdentity(['watcher-tick-failed', message]),
      };
      // The store cannot throw, and a failed check degrades to "send it".
      const picked = await store.selectDue(
        [candidate],
        config.alertRepeatSeconds,
        now,
      );
      const due = picked.ok ? picked.value.length > 0 : true;
      stateDegraded = !picked.ok;

      if (due) {
        const ok = await sendOpsMessage(
          config.telegram,
          formatAlert({
            severity: 'critical',
            title: 'Mesh watcher tick failed',
            chainLabel: 'n/a',
            detail: message,
            footer:
              'The watcher itself is down — every invariant it checks is UNVERIFIED until this clears.' +
              (repeat.fallbackUsed
                ? ` ALERT_REPEAT_SECONDS could not be read, so this alert repeats on the default of ${repeat.seconds} s.`
                : ''),
          }),
        );
        attempted += 1;
        if (!ok) rejected += 1;
        if (ok) {
          const committed = await store.commit([
            { kind: 'recordAlert', key: candidate.key, fingerprint: candidate.fingerprint, at: now },
          ]);
          if (!committed.ok) stateDegraded = true;
        }
      }
    }

    return {
      ok: false,
      deliveryConfigured: telegram !== null,
      deliveryVerified: verdictOf(attempted, rejected),
      deliveryFailures: rejected,
      stateDegraded,
      unhealthyBecause: ['tick failed before completion'],
      chainsObserved: 0,
      observedChainId: null,
      rotation: [],
      critical: 0,
      advisory: 0,
      coverageGaps: 0,
      sent: 0,
      eventAlerts: { armed: env.EVENT_ALERTS_ENABLED === 'true', scanned: [], backlogBlocks: '0' },
      findings: [],
      error: message,
    };
  }
}
