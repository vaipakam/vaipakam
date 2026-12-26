#!/usr/bin/env node
/**
 * #2443 — the SANCTIONS ADDER: one unattended run of the OFAC → `SanctionsList`
 * update, signed by the list's ADDER key and limited to what that key may do.
 *
 * The list splits its signers by direction (owner decision 2026-10-18, "Bot
 * adds, Safe removes"): the adder may only list addresses or record a
 * publication; delisting needs the remover, a multisig. This runner is the
 * adder half, run once a day by a systemd timer on an always-on machine
 * (ops/sanctions/). Each run:
 *
 *   1. downloads Treasury's SDN Advanced XML ONCE to the state directory and
 *      keeps it, named by publication date and hash, as the record of what
 *      was parsed — the remover's later run needs the SAME bytes;
 *   2. parses it once, in pieces (never the whole file in memory), so every
 *      chain is updated from the same publication;
 *   3. for every configured chain, concurrently and independently: reads the
 *      list at the finalized block, builds the update in ADDER-ONLY mode
 *      (every addition, in batches, and for a new publication its delistings
 *      DECLARED outstanding on-chain but not applied), simulates and sends
 *      each call, then waits until one reading of the list at the finalized
 *      block holds exactly the planned update (see {@link awaitFinality}) —
 *      only then is that chain "applied";
 *   4. reports once: the journal always, the ops Telegram chat when
 *      configured, and last-run.json, with one section per chain and whether
 *      the alert was delivered. A chain that stops part-way names what it
 *      already sent; one chain's failure never stops another's update.
 *      Outstanding delistings are reported on every run until the remover
 *      has applied them, since each is a compliance action someone owes.
 *
 * Which chains run: every chain in `SERVICE_CHAINS` whose RPC is set
 * (`RPC_<CHAIN>`, the keeper's names) and whose `sanctionsList` this release's
 * deployments.json records. The list address is never configured by hand: it
 * comes from the committed, reviewed artifact, as the keeper's Diamond does.
 * A chain with an RPC but no recorded list is reported as skipped.
 *
 * What it refuses, and leaves for a person: every refusal the diff tool makes
 * (a malformed or moved record, an unwitnessed delisting, too many
 * delistings, an older or conflicting publication), a list that moved past
 * the finalized block, a key that is not the list's adder ALONE (also a
 * remover, the owner or the pending owner), a daily limit it cannot read, and
 * an RPC that serves a different chain. `SERVICE_CHAINS` holds testnets only: the
 * mainnet adder host is not decided (#2443). It never delists and never
 * rolls back.
 *
 * Configuration is environment only, one file for every chain
 * (ops/sanctions/sanctions-adder.env.example):
 *   SANCTIONS_ADDER_PRIVATE_KEY  the adder key; nothing else may hold it
 *   RPC_<CHAIN>                  one per chain to update (carries an API key)
 *   SANCTIONS_ADDER_STATE_DIR    where publications and the last report go
 *                                (default: $STATE_DIRECTORY, set by systemd)
 *   SANCTIONS_ADDER_KEEP_FILES   publications kept on disk (default 14)
 *   SANCTIONS_ADDER_MAX_REMOVE   delistings a publication may declare (default 10)
 *   TG_OPS_BOT_TOKEN, TG_OPS_CHAT_ID  the ops-internal bot; optional
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { getAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { isEntryPoint } from './entry-point.mjs';
import {
  DEFAULT_MAX_CHANGES_PER_CALL,
  DEFAULT_MAX_REMOVE,
  OFAC_SDN_ADVANCED_URL,
  buildUpdate,
  downloadToFile,
  parseSdnAdvancedFile,
  parseUintArg,
  readCurrentFromChain,
  samePublication,
  sanctionsListAbi,
} from './ofac-sanctions-diff.mjs';
import {
  MAINNET_RPC_ENVS,
  SERVICE_CHAINS,
  chainClients,
  configuredChains,
  keepPublication,
  lacksFunction,
  listRoleRefusal,
  loadDeployments,
  notifyOps,
  privateKeySecret,
  readListRoles,
  readPrivateKey,
  redact,
  sendTransaction,
  sleep,
  writeStateFile,
} from './sanctions-service.mjs';

export const DEFAULT_KEEP_FILES = 14;

/** How long a run waits for its transactions to become final. */
export const FINALITY_TIMEOUT_MS = 40 * 60_000;

/** How often it reads the chain again while it waits. */
export const FINALITY_POLL_MS = 15_000;

/** Download (via `fetchSource`), parse and keep one publication. */
export async function loadPublication({ fetchSource, stateDir, keepFiles = DEFAULT_KEEP_FILES }) {
  const downloaded = await fetchSource();
  const { parsed, sourceHash, byteLength } = await parseSdnAdvancedFile(downloaded);
  const file = keepPublication(downloaded, stateDir, parsed.publicationDate, sourceHash, keepFiles);
  return {
    parsed,
    sourceHash,
    source: { file, sha256: sourceHash, bytes: byteLength, publicationId: parsed.publicationId, publicationDate: parsed.publicationDate, evmAddressCount: parsed.addresses.length },
  };
}

/**
 * The update of ONE chain's list from an already-parsed publication, with
 * every effect injected so the rule is testable:
 *   readCurrent()   → the list at the finalized block (readCurrentFromChain)
 *   latestVersion() → `listVersion` at the latest block
 *   roles()         → the signing key's roles on the list:
 *                     { adder, remover, owner, pendingOwner } (booleans)
 *   additionsLeftToday()
 *                   → how many addresses the list lets the adder list today,
 *                     Infinity when it has no such limit; throws when that
 *                     cannot be read (see {@link readAdditionsLeft})
 *   send(call, { onSubmitted })
 *                   → simulates, signs and sends one call and waits for it to
 *                     be INCLUDED; calls `onSubmitted(hash)` with the signed
 *                     transaction's hash BEFORE broadcasting it, so a send
 *                     whose outcome is unknown (the connection dropped while
 *                     the node accepted it) is still reported by hash; returns
 *                     { hash, blockNumber, blockHash }
 *   finality        → optional { timeoutMs, pollMs, now, wait } for
 *                     {@link awaitFinality}
 *
 * `progress` (an array the caller passes in and keeps) receives one entry per
 * call before it is broadcast, and each entry's `state` says what its send
 * established: `submitted` (signed, broadcast attempted), `included`,
 * `reverted` or `rejected`. The caller reads it after a failure, so a chain
 * that stops part-way says what it already sent and what may still land,
 * rather than reporting a refusal as if nothing had happened.
 *
 * Finality is a fact about the LIST, never about a transaction: the chain is
 * `applied` when one reading of the list at the finalized block holds exactly
 * the update this run planned (see {@link awaitFinality}), however its sends
 * ended. No reading of the list can say which transaction produced its
 * state, so the report names the transactions sent and the reading that
 * holds the update, and claims no more.
 *
 * Returns the chain's report; throws on any refusal, before anything is sent
 * if the refusal is the tool's, and on any outcome short of `applied` after
 * a broadcast. Whatever it throws carries `chainContext`: the last finalized
 * reading of the list (null when none could be taken after the last
 * broadcast), the finality outcome when the wait ran, this publication, and
 * the delistings this run computed together with the list state they were
 * computed from, so the failure report still states what the list declares
 * outstanding (see {@link failureReport}).
 */
export async function runChain({ publication, readCurrent, latestVersion, roles, additionsLeftToday = async () => Infinity, send, finality = {}, progress = [], maxRemove = DEFAULT_MAX_REMOVE, maxChangesPerCall = DEFAULT_MAX_CHANGES_PER_CALL, abi = sanctionsListAbi() }) {
  const { parsed, sourceHash } = publication;
  const thisPublication = { date: parsed.publicationDate, hash: sourceHash };
  const current = await readCurrent();
  // `withheld` stays null until the update is computed: no delistings are
  // known for any reading before then.
  const context = { list: current, publication: thisPublication, withheld: null, computedFrom: stateOf(current) };
  try {
    // The update is computed from the finalized state and sent at the latest
    // block. If the list has moved in between — another update not yet final —
    // the calls would be built on a stale version; wait for it to finalize.
    const latest = await latestVersion();
    if (BigInt(latest) !== BigInt(current.version)) {
      throw new Error(`the list is at version ${latest} but the finalized block shows ${current.version}; an update is not yet final — the next run retries`);
    }
    // The key must hold the adder role and nothing more: the runbook's bound on
    // a stolen key (it can list, never delist or appoint) holds only while
    // that is true, so a role granted to it later stops the service.
    const r = await roles();
    if (!r.adder) throw new Error('the signing key is not an adder of this SanctionsList — the owner appoints it with setAdder');
    const extraRole = listRoleRefusal(r, { job: 'the adder', own: 'adder' });
    if (extraRole) throw new Error(extraRole);
    const update = buildUpdate({
      parsed,
      sourceHash,
      current: current.addresses,
      currentVersion: current.version,
      recordedDate: current.recordedDate,
      recordedHash: current.recordedHash,
      recordedPendingAdditions: current.recordedPendingAdditions,
      recordedPendingDelistings: current.recordedPendingDelistings,
      signers: 'adder',
      maxRemove,
      maxChangesPerCall,
      adderAllowance: await additionsLeftToday(),
      abi,
    });
    context.withheld = update.withheldRemovals;
    const report = (list) => ({
      list: summary(current),
      publicationOrder: update.order,
      added: update.addNow,
      // Additions the list's daily cap holds for a later UTC day (#3239).
      ...(update.addNow.length < update.add.length ? { heldForLaterDay: update.add.length - update.addNow.length } : {}),
      // What reached the network, and nothing else: an attempt never sent, or
      // refused by the node, did not touch the list.
      sent: progress.filter(broadcast),
      ...outstandingFrom(list, thisPublication, update.withheldRemovals),
    });
    if (update.calls.length === 0) return { status: 'up-to-date', ...report(current) };

    // The state the list holds once every call has applied, from the reading
    // the calls were built on: the adder never delists, and the last call
    // declares what the publication leaves outstanding.
    const last = update.calls[update.calls.length - 1];
    const target = {
      version: BigInt(current.version) + BigInt(update.calls.length),
      addresses: [...current.addresses, ...update.addNow],
      sourceHash,
      publicationDate: parsed.publicationDate,
      pendingAdditions: last.additionsLeft,
      pendingDelistings: last.delistingsLeft,
    };
    const applied = (list, finalizedBlock) => ({ status: 'applied', finalizedAt: finalizedBlock, listAfter: summary(list), ...report(list) });

    let sendError = null;
    for (const call of update.calls) {
      const entry = { expectedVersion: call.expectedVersion.toString(), add: call.add, tx: null, state: 'submitting' };
      progress.push(entry);
      let included;
      try {
        included = await send(call, {
          onSubmitted: (hash) => {
            entry.tx = hash;
            entry.state = 'submitted';
          },
        });
      } catch (e) {
        // What the send is known to have done (sanctions-service SEND_OUTCOMES):
        // signed but refused by the node, or included and reverted. Later
        // calls are built on this one's version, so none is sent after it.
        if (e?.sendOutcome === 'refused') entry.state = 'rejected';
        else if (e?.sendOutcome === 'reverted') entry.state = 'reverted';
        sendError = e;
        break;
      }
      Object.assign(entry, { tx: included.hash, blockNumber: included.blockNumber?.toString(), blockHash: included.blockHash, state: 'included' });
    }
    if (sendError && !progress.some(broadcast)) throw sendError;

    // From the first broadcast on, the list decides what this run did, not the
    // send path: no reading of the list can say which transaction produced
    // its state, and a receipt is not consulted (see {@link awaitFinality}).
    // When every call was broadcast and none is known to have failed — the
    // last one's receipt may simply never have come — its transaction may
    // still land, so the run waits for finality exactly as when every receipt
    // came. Otherwise a call was never sent, or is known to have listed
    // nothing, and the update cannot apply as sent: one reading of the list
    // says what it holds. Either way a finalized reading that holds exactly
    // the planned update makes the chain applied, however its sends ended.
    const lastEntry = progress[progress.length - 1];
    const mayStillApply = progress.length === update.calls.length && (lastEntry.state === 'included' || lastEntry.state === 'submitted');
    if (mayStillApply) {
      let confirmed;
      try {
        confirmed = await awaitFinality({ target, readCurrent, ...finality });
      } catch (e) {
        // A wait that never read the list leaves what it holds unknown; the
        // reading the update was built on is not stated as current.
        context.list = e?.list ?? null;
        if (e?.finality) context.finality = e.finality;
        if (sendError) e.message = `${sendError.message ?? sendError}; then ${e.message}`;
        throw e;
      }
      return applied(confirmed.list, confirmed.finalizedBlock);
    }
    let reading = null;
    try {
      reading = await readCurrent();
    } catch {}
    context.list = reading;
    if (reading && finalityOf(reading, target) === 'applied') return applied(reading, { number: reading.blockNumber?.toString(), hash: reading.blockHash });
    throw sendError;
  } catch (e) {
    throw Object.assign(e instanceof Error ? e : new Error(String(e)), { chainContext: context });
  }
}

/** Whether a send entry reached the network: signed, and not refused. */
const broadcast = (e) => e.tx && e.state !== 'rejected';

/** A finalized reading of the list, as the report states it. */
function summary(l) {
  return { atVersion: l.version.toString(), finalizedBlock: l.blockNumber?.toString(), count: l.addresses.length };
}

const lower = (x) => String(x).toLowerCase();

/**
 * What one finalized reading of the list declares outstanding, and for which
 * publication. `publication` is this run's (`{ date, hash }`), or null when
 * the run loaded none. The reading's publication is `this`, `none` (a list
 * never updated), or `{ date, sha256, relation }`, where `relation` says how
 * it stands to this run's: `another` publication, `conflicting` (this file's
 * hash under another date, which the list's order rule never treats as this
 * publication), or `unknown` (this run has no publication to compare).
 *
 * `withheld` is the delistings this run computed, valid for exactly the list
 * state they were computed from or the update's planned outcome; the caller
 * passes `null` for any other reading. Even of the same publication, another
 * state may differ (a remover may have applied some of them), so they are
 * named only for a reading they were computed for — and only when they
 * account for the whole count the list declares. A larger count than they
 * account for (an earlier update overstated it; a smaller one is refused
 * when the update is built) is reported as `delistingsDisagree`, with what
 * this publication accounts for, never as a complete list of the remover's
 * work. `delistingsNamed` says whether they were named.
 */
export function outstandingFrom(list, publication, withheld) {
  const ofThisPublication = Boolean(publication) && samePublication(publicationOf(list), publication);
  const computed = ofThisPublication && Array.isArray(withheld);
  const named = computed && withheld.length === Number(list.recordedPendingDelistings);
  const relation = !publication ? 'unknown' : lower(list.recordedHash) === lower(publication.hash) ? 'conflicting' : 'another';
  return {
    outstandingAt: {
      finalizedBlock: list.blockNumber?.toString(),
      atVersion: list.version.toString(),
      publication: ofThisPublication
        ? 'this'
        : /^0x0{64}$/.test(lower(list.recordedHash))
          ? 'none'
          : { date: Number(list.recordedDate), sha256: list.recordedHash, relation },
    },
    pendingAdditions: Number(list.recordedPendingAdditions),
    pendingDelistings: Number(list.recordedPendingDelistings),
    delistingsForRemover: named ? withheld : [],
    delistingsNamed: named,
    ...(computed && !named ? { delistingsDisagree: { accountedFor: withheld } } : {}),
  };
}

/** The publication a reading records, as {@link samePublication} takes it. */
function publicationOf(reading) {
  return { date: reading.recordedDate, hash: reading.recordedHash };
}

/** The list state a reading records, in the shape {@link holds} compares. */
function stateOf(reading) {
  return {
    version: BigInt(reading.version),
    addresses: reading.addresses,
    sourceHash: reading.recordedHash,
    publicationDate: reading.recordedDate,
    pendingAdditions: reading.recordedPendingAdditions,
    pendingDelistings: reading.recordedPendingDelistings,
  };
}

/**
 * Whether reading `s` holds exactly the list state `state`: the same
 * version, exactly the same addresses (nothing more, nothing missing), the
 * same publication and the same outstanding counts. The one test of "the
 * list is in this state", used both for finality (the planned update) and
 * for whether this run's computed delistings still describe a reading (the
 * state they were computed from); a version alone does not establish it,
 * since two replicas may serve different lists at one version.
 */
function holds(s, state) {
  if (BigInt(s.version) !== BigInt(state.version)) return false;
  const held = new Set(s.addresses.map(lower));
  const expected = new Set(state.addresses.map(lower));
  return (
    held.size === expected.size &&
    [...expected].every((a) => held.has(a)) &&
    samePublication(publicationOf(s), { date: state.publicationDate, hash: state.sourceHash }) &&
    Number(s.recordedPendingAdditions) === Number(state.pendingAdditions) &&
    Number(s.recordedPendingDelistings) === Number(state.pendingDelistings)
  );
}

/**
 * What one reading `s` of the list, at the finalized block, shows of the
 * planned update `target`. The list keeps the publication and outstanding
 * counts of its latest update only, so a reading can show the whole update
 * only while that update is the latest — the list exactly at the target
 * version:
 *   pending   — not at the target version yet.
 *   applied   — at the target version, holding exactly the planned
 *               addresses (the reading the calls were built on plus every
 *               addition, nothing more and nothing removed), recording this
 *               publication and declaring the planned outstanding counts.
 *   displaced — at the target version, holding anything else: by this
 *               reading other updates took the versions the calls were
 *               built for, and the list takes an update only at the version
 *               it was computed against.
 *   overtaken — past the target version: by this reading later updates
 *               followed, and the list no longer records whether the
 *               planned update applied.
 * Only `applied` is a verdict. The others describe one reading, which
 * another server's reading of the finalized chain may contradict, so none
 * of them ends the wait.
 */
function finalityOf(s, target) {
  const version = BigInt(s.version);
  if (version < target.version) return 'pending';
  if (version > target.version) return 'overtaken';
  return holds(s, target) ? 'applied' : 'displaced';
}

/** What the last reading showed when the wait ran out, for the error it
 *  throws. */
const NOT_FINAL = {
  pending: (s, t) => `the list at finalized block ${s.blockNumber} is at version ${s.version}, not yet at this update's last version ${t.version}; its transactions may still land, or have been reorganized out`,
  displaced: (s, t) =>
    `the list at finalized block ${s.blockNumber} is at version ${s.version}, this update's last, but does not hold the planned update: other updates took the versions its transactions were built for, so on that reading it can never apply as planned`,
  overtaken: (s, t) =>
    `the list at finalized block ${s.blockNumber} is already at version ${s.version}, past this update's last version ${t.version}, so that reading no longer records whether this update applied: its outcome is unknown`,
  unread: () => 'the finalized list could not be read, so whether this update applied is unknown',
};

/**
 * Wait until one reading of the list at the finalized block holds exactly
 * the planned update `target` (`version`, `addresses`, `sourceHash`,
 * `publicationDate`, `pendingAdditions`, `pendingDelistings`), and return
 * `{ list, finalizedBlock, version }`: that reading and where it was taken.
 *
 * Each reading is `readCurrent`'s: one snapshot at the finalized block, every
 * read pinned to that block's hash — the same reading every update is
 * computed from. A transaction receipt is not consulted: a receipt and the
 * finalized head come from separate RPC calls, which a load-balanced RPC may
 * answer from replicas on different forks, and a reorg can include a
 * transaction again elsewhere. And each poll's reading decides alone; nothing
 * is carried from one reading to the next, since two may come from different
 * replicas. See {@link finalityOf} for what a reading can show.
 *
 * Only a reading that holds the update ends the wait early. Any other
 * reading — not there yet, another state at the update's last version, the
 * list already past it — or a failed read describes one server's view, which
 * another's may contradict, so the next poll reads again. At the deadline it
 * throws with `finality` ({ state, finalizedBlock, version } of the last
 * reading; `state` alone when that read failed) and `list` (the last
 * reading, when there is one).
 */
export async function awaitFinality({ target, readCurrent, timeoutMs = FINALITY_TIMEOUT_MS, pollMs = FINALITY_POLL_MS, now = Date.now, wait = sleep }) {
  const deadline = now() + timeoutMs;
  let list = null;
  let finality = { state: 'pending' };
  for (;;) {
    let reading = null;
    try {
      reading = await readCurrent();
    } catch {}
    if (reading) {
      list = reading;
      finality = { state: finalityOf(reading, target), finalizedBlock: { number: reading.blockNumber?.toString(), hash: reading.blockHash }, version: reading.version.toString() };
      if (finality.state === 'applied') return { list, finalizedBlock: finality.finalizedBlock, version: finality.version };
    } else finality = { state: 'unread' };
    if (now() >= deadline) {
      throw Object.assign(new Error(`no finalized reading of the list held this update within ${timeoutMs / 60_000} minutes: ${NOT_FINAL[finality.state](list, target)}`), { finality, list });
    }
    await wait(pollMs);
  }
}

/**
 * One run across every configured chain. `chains` is
 * `[{ slug, name, id, list, skipped?, effects }]`, where `effects` are
 * {@link runChain}'s injected effects and a chain carrying `skipped` (a
 * reason) is reported without being touched. The publication is loaded once.
 * When it cannot be loaded no chain can be updated, yet every chain is still
 * reported: `refused`, with what its list declares outstanding from one
 * finalized reading (or unknown), so a failed download never hides the work
 * someone owes. Otherwise each chain runs concurrently, and a chain that
 * throws is recorded as `refused` or `stopped` (see {@link failureReport})
 * without affecting the others. `redactError` cleans an error message before
 * it is recorded.
 */
export async function runAdder({ fetchSource, stateDir, keepFiles = DEFAULT_KEEP_FILES, maxRemove = DEFAULT_MAX_REMOVE, abi = sanctionsListAbi(), chains, redactError = (m) => m }) {
  let publication;
  try {
    publication = await loadPublication({ fetchSource, stateDir, keepFiles });
  } catch (e) {
    return unloadedReport(chains, redactError(String(e?.message ?? e)));
  }
  const results = await Promise.all(
    chains.map(async (c) => {
      const head = chainHead(c);
      if (c.skipped) return [c.slug, { ...head, status: 'skipped', reason: c.skipped }];
      const progress = [];
      try {
        return [c.slug, { ...head, ...(await runChain({ publication, ...c.effects, progress, maxRemove, abi })) }];
      } catch (e) {
        return [c.slug, { ...head, ...failureReport(redactError(String(e?.message ?? e)), progress, e?.chainContext) }];
      }
    }),
  );
  const byChain = Object.fromEntries(results);
  const statuses = Object.values(byChain).map((r) => r.status);
  return {
    // `ok` only when every chain that ran is applied or up to date; a skipped
    // chain is stated in its section, not counted as a failure.
    status: statuses.some((s) => s === 'refused' || s === 'stopped') ? 'failed' : 'ok',
    source: publication.source,
    malformedValues: publication.parsed.malformed,
    chains: byChain,
  };
}

/** The fields every chain's section starts with. */
function chainHead(c) {
  return { name: c.name, chainId: c.id, listAddress: c.list ?? null };
}

/**
 * The run's report when the publication could not be loaded: nothing was
 * computed or sent anywhere, and each chain that would have run states what
 * one finalized reading of its list declares outstanding, for the
 * publication the list records — there is no publication of this run's to
 * compare it with — or that the list could not be read.
 */
async function unloadedReport(chains, error) {
  const results = await Promise.all(
    chains.map(async (c) => {
      const head = chainHead(c);
      if (c.skipped) return [c.slug, { ...head, status: 'skipped', reason: c.skipped }];
      let list = null;
      try {
        list = await c.effects.readCurrent();
      } catch {}
      return [c.slug, { ...head, ...failureReport('the OFAC publication could not be loaded, so nothing was computed or sent on this chain', [], { list, publication: null }) }];
    }),
  );
  return { status: 'refused', error: `the OFAC publication could not be loaded: ${error}`, source: null, malformedValues: [], chains: Object.fromEntries(results) };
}

/** Whether a chain's list still declares part of its publication
 *  outstanding — additions or delistings — which someone owes. */
export function hasOutstanding(c) {
  return c.pendingAdditions > 0 || c.pendingDelistings > 0;
}

/** Whether a run's outcome calls for an ops alert, not just the journal. */
export function needsAlert(report) {
  if (report.status !== 'ok' || report.malformedValues?.length) return true;
  return Object.values(report.chains ?? {}).some((c) => c.status === 'applied' || hasOutstanding(c));
}

/**
 * The report for a chain whose update threw, built from what it had already
 * sent. A chain that sent nothing is `refused`; one that broadcast anything is
 * `stopped`, and says per transaction what its send established. `context`
 * (runChain's `chainContext`) adds the finality outcome when the wait ran,
 * and what the last finalized reading of the list declares outstanding, so a
 * failed run still reports the work someone owes (see {@link outstandingFrom});
 * its `publication` is null when the run loaded none.
 */
export function failureReport(reason, progress, context = {}) {
  const sent = progress.filter(broadcast);
  return {
    status: sent.length ? 'stopped' : 'refused',
    error: reason,
    sent,
    ...(context.finality ? { finality: context.finality } : {}),
    // The delistings this run computed describe the list state they were
    // computed from, and no other.
    ...(context.list
      ? outstandingFrom(context.list, context.publication, context.computedFrom && holds(context.list, context.computedFrom) ? context.withheld : null)
      : {}),
  };
}

/** The line naming the delistings the remover owes, and how to send them. */
function removerLine(c, sourceFile) {
  const file = sourceFile ?? '<the publication file this run kept>';
  if (c.delistingsDisagree) {
    const w = c.delistingsDisagree.accountedFor;
    return (
      `${c.pendingDelistings} delisting(s) are declared outstanding, but this publication accounts for ${w.length}${w.length ? ` (${w.join(', ')})` : ''}: ` +
      `the declared count and the publication disagree (an earlier update overstated the count), so a person must reconcile them before the remover acts. ` +
      `ofac-sanctions-diff.mjs --xml ${file} --chain-id ${c.chainId} --list ${c.listAddress} shows this publication's delistings against the list.`
    );
  }
  const which = c.delistingsNamed
    ? c.delistingsForRemover?.length
      ? `: ${c.delistingsForRemover.join(', ')}`
      : ''
    : ' (not named here: this run did not work them out for this state of the list; the command below does, from the list itself)';
  return (
    `${c.pendingDelistings} delisting(s) await the remover (the Safe)${which}. ` +
    `Confirm each against OFAC's Recent Actions notice, then run ofac-sanctions-diff.mjs --xml ${file} --chain-id ${c.chainId} --list ${c.listAddress} --confirm-delist … and send its remover calls from the Safe.`
  );
}

/** The lines a person reads for one chain that did not complete. */
export function summarizeFailure(report, sourceFile) {
  const lines = [];
  if (report.status === 'refused') lines.push(`REFUSED, nothing sent: ${report.error}`);
  else {
    const word = {
      included: 'included, NOT confirmed final',
      reverted: 'included but REVERTED — it listed nothing',
      submitted: 'signed and broadcast attempted, no receipt seen — it may still land',
    };
    lines.push(`STOPPED after broadcasting ${report.sent.length} transaction(s); later calls were not sent. ${report.error}`);
    for (const e of report.sent) lines.push(`  applyUpdate at version ${e.expectedVersion} (+${e.add.length}): ${e.tx} — ${word[e.state] ?? e.state}`);
    lines.push('  Check these on-chain before the next run; it rebuilds from the finalized list either way.');
  }
  const at = report.outstandingAt;
  if (!at) lines.push('  What the list declares outstanding is UNKNOWN: it could not be read.');
  else {
    const whose =
      at.publication === 'this'
        ? 'this publication'
        : at.publication === 'none'
          ? 'no publication yet (the list has never been updated)'
          : at.publication.relation === 'conflicting'
            ? `a record carrying this file's sha256 under another date (${at.publication.date}), which is not this publication — investigate before updating`
            : at.publication.relation === 'unknown'
              ? `the publication dated ${at.publication.date} (sha256 ${String(at.publication.sha256).slice(0, 18)}…); this run loaded no publication to compare it with`
              : `another publication (dated ${at.publication.date}, sha256 ${String(at.publication.sha256).slice(0, 18)}…), not this one`;
    lines.push(`  As last read (finalized block ${at.finalizedBlock}, version ${at.atVersion}), the list declares ${report.pendingAdditions} addition(s) and ${report.pendingDelistings} delisting(s) outstanding, for ${whose}.`);
    if (at.publication === 'this' && report.pendingDelistings > 0) lines.push(`  ${removerLine(report, sourceFile)}`);
  }
  return lines.join('\n');
}

/** The lines a person reads for one chain. */
export function summarizeChain(c, sourceFile) {
  if (c.status === 'skipped') return `skipped: ${c.reason}`;
  if (c.status === 'refused' || c.status === 'stopped') return summarizeFailure(c, sourceFile);
  const lines = [];
  if (c.status === 'applied') {
    // The list decides, not the receipts: a send that ended without one, or
    // reverted, is still named, beside the reading that holds the update.
    const word = { submitted: 'no receipt seen', reverted: 'reverted' };
    const unconfirmed = c.sent.filter((e) => e.state !== 'included');
    const note = unconfirmed.length ? ` Not confirmed by their own receipts: ${unconfirmed.map((e) => `${e.tx} (${word[e.state] ?? e.state})`).join(', ')}; the list itself shows the update.` : '';
    lines.push(`final: the list at finalized block ${c.finalizedAt.number} holds exactly this update, including its ${c.added.length} new address(es). Transactions sent: ${c.sent.map((e) => e.tx).join(', ')}.${note}`);
  } else if (c.heldForLaterDay) lines.push("the list's daily cap on the adder's listings is spent for today; nothing sent.");
  else lines.push(c.pendingAdditions > 0 ? 'nothing left to list from this publication; nothing sent.' : 'already follows this publication; nothing sent.');
  // The additions the list declares outstanding are of two kinds, each stated
  // with its own number: those this publication has and the list's daily cap
  // (#3239) holds back, and any beyond them.
  const waiting = c.heldForLaterDay ?? 0;
  if (waiting > 0) {
    lines.push(`${waiting} addition(s) of this publication wait under the list's daily cap on the adder; the runs of one or more later UTC days list them, or the remover can apply them now.`);
  }
  const unexplained = c.pendingAdditions - waiting;
  if (unexplained > 0) {
    // The list declares more additions than the publication has: an earlier
    // update overstated the count. The adder cannot lower a recorded count,
    // so this needs the owner.
    lines.push(`the list still declares ${unexplained} addition(s) outstanding that this publication does not supply — an earlier update overstated the count, and the list will not read as current until a person corrects it.`);
  }
  if (c.pendingDelistings > 0) lines.push(removerLine(c, sourceFile));
  return lines.join('\n  ');
}

/** The summary a person reads, in the journal and the chat: the
 *  publication, then one section per chain. */
export function summarize(report) {
  const s = report.source;
  const lines = [s ? `OFAC ${s.publicationId} (sha256 ${s.sha256.slice(0, 18)}…): ${s.evmAddressCount} EVM addresses.` : `REFUSED, nothing sent on any chain: ${report.error}.`];
  for (const [slug, c] of Object.entries(report.chains)) lines.push(`${c.name ?? slug}: ${summarizeChain(c, s?.file)}`);
  if (report.malformedValues?.length) lines.push(`${report.malformedValues.length} malformed digital-currency value(s) need review: ${report.malformedValues.map((m) => JSON.stringify(m.value)).join(', ')}.`);
  return lines.join('\n');
}

/** Read and check the configuration; throws naming every missing setting. */
export function readConfig(env) {
  const missing = [];
  if (!env.SANCTIONS_ADDER_PRIVATE_KEY) missing.push('SANCTIONS_ADDER_PRIVATE_KEY');
  const chains = configuredChains(env);
  if (chains.length === 0) missing.push(`an RPC for at least one chain (${SERVICE_CHAINS.map((c) => c.rpcEnv).join(', ')})`);
  const stateDir = env.SANCTIONS_ADDER_STATE_DIR || env.STATE_DIRECTORY;
  if (!stateDir) missing.push('SANCTIONS_ADDER_STATE_DIR (or systemd StateDirectory=)');
  if (missing.length) throw new Error(`not configured: ${missing.join(', ')}`);
  const privateKey = readPrivateKey('SANCTIONS_ADDER_PRIVATE_KEY', env.SANCTIONS_ADDER_PRIVATE_KEY);
  return {
    chains,
    ignoredMainnetRpcs: MAINNET_RPC_ENVS.filter((k) => env[k]),
    privateKey,
    // Colon-separated by systemd when several are configured; ours is one.
    stateDir: stateDir.split(':')[0],
    keepFiles: env.SANCTIONS_ADDER_KEEP_FILES ? Number(parseUintArg('SANCTIONS_ADDER_KEEP_FILES', env.SANCTIONS_ADDER_KEEP_FILES, { min: 1n, max: 1000n })) : DEFAULT_KEEP_FILES,
    maxRemove: env.SANCTIONS_ADDER_MAX_REMOVE ? Number(parseUintArg('SANCTIONS_ADDER_MAX_REMOVE', env.SANCTIONS_ADDER_MAX_REMOVE, { max: 1_000_000n })) : DEFAULT_MAX_REMOVE,
    tgToken: env.TG_OPS_BOT_TOKEN || '',
    tgChatId: env.TG_OPS_CHAT_ID || '',
  };
}

/**
 * Each configured chain with the list this release records for it, or the
 * reason it is skipped. The address comes only from deployments.json — the
 * committed, reviewed artifact — never from configuration.
 */
export function planChains(chains, deployments) {
  return chains.map((c) => {
    const recorded = deployments[String(c.id)]?.sanctionsList;
    if (!recorded) {
      return { ...c, skipped: `no SanctionsList is recorded for chain ${c.id} in this release's deployments.json — deploy one (DeploySanctionsList), export deployments, merge, and install that commit` };
    }
    return { ...c, list: getAddress(recorded) };
  });
}

/**
 * `--check`: prove an installed release can run, without configuration or
 * network — its modules load, the compiled ABI is present, and the streaming
 * parser reads the committed fixture. install.sh runs it before switching
 * `current` to a new release.
 */
async function check() {
  const abi = sanctionsListAbi();
  if (!abi.some((e) => e.name === 'applyUpdate')) throw new Error('the SanctionsList ABI has no applyUpdate');
  const fixture = new URL('./fixtures/sdn_advanced.sample.xml', import.meta.url);
  const { parsed } = await parseSdnAdvancedFile(fixture);
  if (parsed.addresses.length === 0) throw new Error('the fixture parsed to no addresses');
  console.log(`sanctions-adder: release ok (fixture ${parsed.publicationId}, ${parsed.addresses.length} addresses)`);
}

/**
 * How many addresses `list` lets the adder list today (#3239), or Infinity
 * for a list PROVEN to be built before that limit. A failed read is not a
 * limit of none: an update planned past the limit is refused whole, and the
 * day would list nothing. So any other failure throws, which stops this
 * chain's run before anything is sent, and the next run reads again.
 */
export async function readAdditionsLeft(client, list, abi) {
  try {
    return Number(await client.readContract({ address: list, abi, functionName: 'adderAdditionsLeftToday' }));
  } catch (e) {
    const why = (x) => x?.shortMessage ?? x?.message ?? x;
    const older = await lacksFunction(client, list, 'adderAdditionsLeftToday()').catch((codeError) => {
      throw new Error(`how many addresses the list still takes today could not be read (${why(e)}), nor whether it has a daily limit (${why(codeError)})`);
    });
    if (older) return Infinity;
    throw new Error(`how many addresses the list still takes today could not be read (${why(e)}); the next run reads it again`);
  }
}

/** {@link runChain}'s effects for one chain, against its RPC. */
function chainEffects(c, account, abi) {
  const { client, wallet } = chainClients(c, account);
  return {
    // Checks the RPC serves chain `c.id` before reading anything.
    readCurrent: () => readCurrentFromChain(client, c.list, abi, BigInt(c.id)),
    latestVersion: () => client.readContract({ address: c.list, abi, functionName: 'listVersion' }),
    roles: () => readListRoles(client, { list: c.list, abi, key: account.address }),
    additionsLeftToday: () => readAdditionsLeft(client, c.list, abi),
    send: async (call, { onSubmitted }) => {
      const label = `applyUpdate at version ${call.expectedVersion}`;
      const included = await sendTransaction({ client, wallet, account, to: c.list, data: call.calldata, onSubmitted, label });
      console.log(`${c.name}: ${label}: +${call.add.length}, included in ${included.hash} (block ${included.blockNumber})`);
      return included;
    },
  };
}

async function main() {
  if (process.argv.includes('--check')) return check();
  // Settings that cannot be read leave nowhere to report but the journal:
  // there is no state directory or chat to trust yet.
  const cfg = readConfig(process.env);
  const secrets = [...cfg.chains.map((c) => c.rpc), privateKeySecret(cfg.privateKey), cfg.tgToken];
  const clean = (m) => redact(m, secrets);
  if (!cfg.tgToken || !cfg.tgChatId) console.log('TG_OPS_BOT_TOKEN / TG_OPS_CHAT_ID unset: this run reports to the journal only.');
  if (cfg.ignoredMainnetRpcs.length) console.log(`ignored ${cfg.ignoredMainnetRpcs.join(', ')}: the adder runs on testnets only until a hardened mainnet host is decided (#2443).`);
  mkdirSync(cfg.stateDir, { recursive: true });

  // EVERY outcome leaves through here: the journal, the chat when the
  // outcome calls for it, and last-run.json — written after the chat, so it
  // records whether the alert was delivered. The unit fails when any chain
  // failed, the alert was not delivered or last-run.json could not be
  // written, so each shows in `systemctl --failed` rather than nowhere. The
  // write never throws (writeStateFile), so a full disk cannot replace the
  // run's own outcome with its error.
  const finish = async (report, text, alert) => {
    console.log(text);
    const delivery = alert ? await notifyOps({ label: 'sanctions adder', token: cfg.tgToken, chatId: cfg.tgChatId, text }) : { skipped: true, reason: 'nothing to alert' };
    const unsaved = writeStateFile(cfg.stateDir, 'last-run.json', { at: new Date().toISOString(), ...report, alert: delivery });
    const problems = [];
    if (report.status !== 'ok') problems.push(`the run finished as "${report.status}"`);
    if (delivery.delivered === false) problems.push(`its ops alert was not delivered: ${delivery.reason}`);
    if (unsaved) problems.push(`last-run.json was not written: ${clean(unsaved)}`);
    if (problems.length) throw new Error(problems.join('; '));
  };

  const plan = planChains(cfg.chains, loadDeployments());
  if (plan.every((c) => c.skipped)) {
    // Nothing to update: stop before downloading 128 MB for no chain.
    const report = { status: 'refused', error: 'no configured chain has a SanctionsList recorded in this release', chains: Object.fromEntries(plan.map((c) => [c.slug, { name: c.name, chainId: c.id, listAddress: null, status: 'skipped', reason: c.skipped }])) };
    return finish(report, `REFUSED, nothing sent: ${report.error}.\n${plan.map((c) => `${c.name}: skipped: ${c.skipped}`).join('\n')}`, true);
  }

  let report;
  try {
    const abi = sanctionsListAbi();
    const account = privateKeyToAccount(cfg.privateKey);
    report = await runAdder({
      stateDir: cfg.stateDir,
      keepFiles: cfg.keepFiles,
      maxRemove: cfg.maxRemove,
      abi,
      redactError: clean,
      fetchSource: async () => {
        const part = join(cfg.stateDir, 'download.xml');
        await downloadToFile(OFAC_SDN_ADVANCED_URL, part);
        return part;
      },
      chains: plan.map((c) => (c.skipped ? c : { ...c, effects: chainEffects(c, account, abi) })),
    });
  } catch (e) {
    // Only the setup gets here: a publication that cannot be loaded, and each
    // chain's own failure, are reported per chain by runAdder. Nothing has
    // been read or sent, and every chain is still named, its list's state
    // unknown. The message has the RPC URLs, the key and the bot token removed.
    const chains = Object.fromEntries(
      plan.map((c) => [c.slug, { ...chainHead(c), ...(c.skipped ? { status: 'skipped', reason: c.skipped } : failureReport('the run could not be set up, so nothing was read or sent on this chain', [])) }]),
    );
    const failed = { status: 'refused', error: `the run could not be set up: ${clean(e.message)}`, source: null, malformedValues: [], chains };
    return finish(failed, summarize(failed), true);
  }
  await finish(report, summarize(report), needsAlert(report));
}

if (isEntryPoint(import.meta)) {
  main().catch((e) => {
    console.error(`sanctions-adder: ${redact(e.message, [...SERVICE_CHAINS.map((c) => process.env[c.rpcEnv]), privateKeySecret(process.env.SANCTIONS_ADDER_PRIVATE_KEY), process.env.TG_OPS_BOT_TOKEN])}`);
    process.exit(1);
  });
}
