#!/usr/bin/env node
// review-findings-check.mjs — the launch check `review findings closed`
// (#3937, ReviewCoveragePassDesign section 8).
//
// A mainnet launch is refused while any of these holds:
//   1. a review-only pull request is still open;
//   2. a thread on one is unresolved, or resolved with no closing line;
//   3. a closing line names a commit that is not in the code being launched;
//   4. a `review-finding` card is open, in either repository;
//   5. the coverage report is below 100% and an uncovered declaration is not
//      listed with the owner's acceptance.
// The coverage report must have been made from the launched commit: it names
// the commit and a hash of what it counted, and both must be the launch's.
// The check also refuses when the committed findings report is stale:
// anything it shows, the launched commit and the coverage figures included,
// is no longer what this run reads. So the report the auditors read is the
// one the launch was judged on.
//
// No answer is a refusal, never a pass: a missing or expired token, a failed
// request, a missing coverage report or a missing findings report all refuse.
//
// What counts as review-only is decided by the pull request's BASE branch, a
// name starting with `claude/review-`. Planted-fault pull requests
// (`claude/planted-`) and anything else are never read. No label or title is
// consulted.
//
// A closing line is the FIRST line of a thread's LAST reply, one of:
//   Closed: fixed in <commit>       the commit must be an ancestor of the
//                                   launched commit
//   Closed: refuted
//   Closed: accepted by the owner   the reply must link the owner's words
//   Deferred to #<n>                open until card <n> in the review
//                                   repository is closed and carries
//                                   `review-finding`
//
// THIS REPOSITORY IS PUBLIC. The verdict printed here is the verdict and
// counts per area, never the text of a thread, a card or a finding. The
// findings report (`--report <file>`) holds the findings; it is written to a
// local file for the review repository and must never be committed here or
// uploaded as an artifact of a public workflow.
//
// Inputs (environment):
//   REVIEW_REPO              owner/name of the private review repository
//   REVIEW_REPO_TOKEN        read-only token for it (also reads this public
//                            repository unless PUBLIC_REPO_TOKEN is set)
//   PUBLIC_REPO              owner/name of this repository (default:
//                            GITHUB_REPOSITORY)
//   PUBLIC_REPO_TOKEN        optional token for this repository
//   REVIEW_COVERAGE_JSON     path to the coverage report's JSON (see README)
//   REVIEW_REPORT_REF        branch of the review repository holding the
//                            committed findings report (default
//                            review-records)
//   REVIEW_REPORT_PATH       path of that report (default
//                            findings/findings-report.md)
//   LAUNCH_COMMIT            commit being launched (default HEAD of the
//                            checkout this runs in)
//
// Usage:
//   node review-findings-check.mjs                 verdict; exit 0 pass, 1 refuse
//   node review-findings-check.mjs --report <file> also write the findings report
//   node review-findings-check.mjs --report-only   weekly sweep: print, exit 0
//   node review-findings-check.mjs --selftest
// Any other argument, or --report with no file name, is an error (exit 2).

import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { commitId, countedAt } from '../../contracts/script/lib/coverage-identity.mjs';
import { isAccepted, MARKS } from '../../contracts/script/lib/review-marks.mjs';

export const REVIEW_BASE_PREFIX = 'claude/review-';
export const FINDING_LABEL = 'review-finding';
const API = 'https://api.github.com';

// ─── Pure rules ─────────────────────────────────────────────────────────

/** The unit (area) a review-only pull request belongs to, from its base
 *  branch `claude/review-<unit>-base`; null for any other base. */
export function reviewUnit(baseRefName) {
  if (typeof baseRefName !== 'string' || !baseRefName.startsWith(REVIEW_BASE_PREFIX)) return null;
  const rest = baseRefName.slice(REVIEW_BASE_PREFIX.length);
  const unit = rest.endsWith('-base') ? rest.slice(0, -'-base'.length) : rest;
  return unit.length > 0 ? unit : null;
}

/** Parse a closing line from the body of a thread's last reply. */
export function parseClosing(body) {
  const first = String(body ?? '').replace(/^﻿/, '').split(/\r?\n/, 1)[0].trim();
  let m = first.match(/^Closed: fixed in ([0-9a-fA-F]{7,40})\.?$/);
  if (m) return { kind: 'fixed', commit: m[1].toLowerCase() };
  if (/^Closed: refuted\.?$/.test(first)) return { kind: 'refuted' };
  if (/^Closed: accepted by the owner\.?$/.test(first)) {
    return /https:\/\/\S+/.test(String(body)) ? { kind: 'accepted' } : { kind: 'accepted-no-link' };
  }
  m = first.match(/^Deferred to #(\d+)\.?$/);
  if (m) return { kind: 'deferred', card: Number(m[1]) };
  return { kind: 'none' };
}

/** Severity from a review comment's opening badge (P1/P2/P3), or 'unknown'. */
export function severityOf(body) {
  const m = String(body ?? '').match(/\bP([123])\b/);
  return m ? `P${m[1]}` : 'unknown';
}

/**
 * Judge the collected state. Pure: no network, no git.
 * @param {object} s
 * @param {Array|null} s.pulls      null when not read, else [{number, state, baseRefName, threads:[{id, isResolved,
 *                                   firstBody, lastBody, updatedAt}]}]
 * @param {object} s.cards          {review: [{number}], public: [{number}]} open cards,
 *                                   each null when not read
 * @param {Map}    s.reviewCards    card number -> {state, labelled} in the review repo
 * @param {function} s.isLaunched   commit -> boolean (ancestor of the launched commit)
 * @param {{commit: string|null, countedHash: string|null}} s.launch  the launched
 *                                   commit and the hash of what a coverage report
 *                                   of it counts
 * @param {object|null} s.coverage  the coverage report, or null when unavailable
 * @param {object} s.report         {committedDigest: string|null}
 * @param {string[]} s.unreadable   parts that could not be read
 */
export function evaluate(s) {
  const areas = new Map();
  const area = (u) => {
    if (!areas.has(u)) {
      areas.set(u, { openPulls: 0, unresolved: 0, noClosingLine: 0, notLaunched: 0, deferredOpen: 0, closed: 0 });
    }
    return areas.get(u);
  };
  const findings = [];
  for (const p of s.pulls ?? []) {
    const unit = reviewUnit(p.baseRefName);
    if (!unit) continue;
    const a = area(unit);
    if (p.state === 'OPEN') a.openPulls++;
    for (const t of p.threads) {
      const c = parseClosing(t.lastBody);
      let status;
      if (!t.isResolved) status = 'unresolved';
      else if (c.kind === 'fixed') status = s.isLaunched(c.commit) ? 'closed' : 'not-launched';
      else if (c.kind === 'refuted' || c.kind === 'accepted') status = 'closed';
      else if (c.kind === 'deferred') {
        const card = s.reviewCards.get(c.card);
        status = card && card.state === 'CLOSED' && card.labelled ? 'closed' : 'deferred-open';
      } else status = 'no-closing-line';
      if (status === 'unresolved') a.unresolved++;
      else if (status === 'no-closing-line') a.noClosingLine++;
      else if (status === 'not-launched') a.notLaunched++;
      else if (status === 'deferred-open') a.deferredOpen++;
      else a.closed++;
      findings.push({
        pull: p.number,
        unit,
        thread: t.id,
        severity: severityOf(t.firstBody),
        closing: c.kind === 'fixed' ? `fixed in ${c.commit}` : c.kind === 'deferred' ? `deferred to #${c.card}` : c.kind,
        status,
        updatedAt: t.updatedAt ?? '',
        firstLine: String(t.firstBody ?? '').split(/\r?\n/, 1)[0].slice(0, 200),
      });
    }
  }

  const cov = coverageVerdict(s.coverage, s.launch);
  const count = (list) => (list === null ? null : list.length);
  const openCards = { review: count(s.cards.review), public: count(s.cards.public) };
  const notRead = [...s.unreadable];
  if (!notRead.length && (s.pulls === null || openCards.review === null || openCards.public === null)) notRead.push('a source');

  const totals = { openPulls: 0, unresolved: 0, noClosingLine: 0, notLaunched: 0, deferredOpen: 0, closed: 0 };
  for (const a of areas.values()) for (const k of Object.keys(totals)) totals[k] += a[k];

  const reasons = [];
  if (notRead.length) reasons.push(`not read: ${notRead.join(', ')}`);
  if (totals.openPulls) reasons.push(`${totals.openPulls} review-only pull request(s) open`);
  if (totals.unresolved) reasons.push(`${totals.unresolved} thread(s) unresolved`);
  if (totals.noClosingLine) reasons.push(`${totals.noClosingLine} resolved thread(s) with no closing line`);
  if (totals.notLaunched) reasons.push(`${totals.notLaunched} closing line(s) naming a commit not in the launched code`);
  if (totals.deferredOpen) reasons.push(`${totals.deferredOpen} deferral(s) whose card is not closed`);
  if (openCards.review) reasons.push(`${openCards.review} open ${FINDING_LABEL} card(s) in the review repository`);
  if (openCards.public) reasons.push(`${openCards.public} open ${FINDING_LABEL} card(s) in this repository`);
  if (!cov.pass) reasons.push(cov.reason);

  // What the findings report shows. It cannot show whether it is itself the
  // committed one, so the reasons so far are the ones it carries.
  const body = renderBody({ findings, pullsRead: s.pulls !== null, openCards, coverage: cov.summary, reasons: [...reasons], launch: s.launch });
  const digest = createHash('sha256').update(body).digest('hex');
  if (s.report.committedDigest !== digest) {
    reasons.push(s.report.committedDigest === null ? 'findings report not committed' : 'findings report is stale');
  }

  return {
    verdict: reasons.length === 0 ? 'pass' : 'refuse',
    reasons,
    pullsRead: s.pulls !== null,
    totals,
    areas: Object.fromEntries([...areas.entries()].sort(([x], [y]) => x.localeCompare(y))),
    openCards,
    coverage: cov.summary,
    findings,
    body,
    digest,
  };
}

/**
 * The coverage report's JSON, produced by the coverage tooling:
 *   { "commit": "<the commit it was made on>",
 *     "countedHash": "<hash of what it counted, lib/coverage-identity.mjs>",
 *     "covered": <bytes of normalized declaration text with every mark>,
 *     "total": <bytes of all normalized declaration text>,
 *     "declarations": <pieces counted>, "declarationsCovered": <of them covered>,
 *     "marks": [ the marks the report required, every one in MARKS at least ],
 *     "uncovered": [ { "declaration": "<src path>:<label>",
 *                      "ownerAcceptance": { "reason": "...", "owner": "..." } | null } ] }
 * plus per-mark, per-area and per-file shares, exclusions and the
 * combinations-limit line, which this check does not read. It is evidence for
 * the commit it names and no other. The counts must agree with each other and
 * with the length of the list. Point 5 passes when every uncovered
 * declaration carries an acceptance (which includes the 100% case, where the
 * list is empty).
 */
export function coverageVerdict(c, launch) {
  if (!c || typeof c !== 'object') {
    return { pass: false, reason: 'coverage report not available', summary: 'unknown' };
  }
  const unread = { pass: false, reason: 'coverage report unreadable', summary: 'unknown' };
  if (!launch?.commit || !launch.countedHash || c.commit !== launch.commit || c.countedHash !== launch.countedHash) {
    return { ...unread, reason: 'coverage report is for another commit' };
  }
  const { covered, total, declarations, declarationsCovered, uncovered } = c;
  const counts = [covered, total, declarations, declarationsCovered];
  if (!counts.every((n) => Number.isSafeInteger(n) && n >= 0) || total === 0 || covered > total || declarationsCovered > declarations) return unread;
  if (!Array.isArray(uncovered) || uncovered.some((u) => typeof u?.declaration !== 'string' || u.declaration === '')) return unread;
  if (uncovered.length !== declarations - declarationsCovered) {
    return { ...unread, reason: 'coverage report lists another number of uncovered declarations than it counts' };
  }
  // A report that did not ask for every mark would read complete too early.
  const unasked = MARKS.filter((m) => !Array.isArray(c.marks) || !c.marks.includes(m));
  if (unasked.length) return { pass: false, reason: `coverage report does not require: ${unasked.join(', ')}`, summary: 'unknown' };
  const pct = Math.floor((covered / total) * 10000) / 100;
  const unaccepted = uncovered.filter((u) => !isAccepted(u?.ownerAcceptance));
  if (covered < total && uncovered.length === 0) {
    return { pass: false, reason: 'coverage below 100% with no uncovered declarations listed', summary: `${pct}%` };
  }
  if (unaccepted.length) {
    return { pass: false, reason: `coverage ${pct}%: ${unaccepted.length} uncovered declaration(s) without the owner's acceptance`, summary: `${pct}%` };
  }
  return { pass: true, reason: '', summary: `${pct}%, ${uncovered.length} accepted exception(s)` };
}

/** Everything the findings report shows but its digest and the time it was
 *  written: what the digest is taken over, so nothing shown can change without
 *  the committed report going stale. */
export function renderBody({ findings, pullsRead, openCards, coverage, reasons, launch }) {
  const cell = (v) => String(v).replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  const n = (v) => (v === null ? 'not read' : v);
  const lines = [
    `Launched commit: ${launch?.commit ?? 'not read'}. Counted code: ${launch?.countedHash ?? 'not read'}.`,
    `Coverage: ${coverage}. Open ${FINDING_LABEL} cards: ${n(openCards.review)} in the review repository, ${n(openCards.public)} in the public one.`,
    '',
    reasons.length ? 'Reasons to refuse a launch, this report itself aside:' : 'No reason to refuse a launch, this report itself aside.',
    ...reasons.map((r) => `- ${r}`),
    '',
    'Read from the review threads; never edited by hand.',
    '',
  ];
  if (!pullsRead) lines.push('The review pull requests were not read, so no finding is listed.');
  else {
    lines.push('| Pull request | Thread | Unit | Severity | Closing | Status | Last change | Finding (first line) |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const f of [...findings].sort((a, b) => a.pull - b.pull || (a.thread < b.thread ? -1 : 1))) {
      lines.push(`| #${f.pull} | ${cell(f.thread)} | ${cell(f.unit)} | ${f.severity} | ${cell(f.closing)} | ${f.status} | ${cell(f.updatedAt)} | ${cell(f.firstLine)} |`);
    }
  }
  return `${lines.join('\n')}\n`;
}

/** The findings report (private). Embeds the digest the check compares. */
export function renderReport(result, meta) {
  return ['# Review pass: findings report', '', `<!-- review-findings-digest: ${result.digest} -->`, '', `Generated ${meta.generatedAt}.`, '', result.body].join('\n');
}

/** Read the digest a committed report carries, or null. */
export function reportDigest(text) {
  const m = String(text ?? '').match(/<!--\s*review-findings-digest:\s*([0-9a-f]{64})\s*-->/);
  return m ? m[1] : null;
}

/** The public verdict: verdict and counts per area, never finding text. */
export function renderVerdict(result) {
  const out = [`REVIEW_FINDINGS_VERDICT=${result.verdict}`];
  for (const r of result.reasons) out.push(`  - ${r}`);
  out.push(`coverage: ${result.coverage}`);
  if (!result.pullsRead) out.push('areas: not read');
  for (const [unit, a] of Object.entries(result.areas)) {
    out.push(`area ${unit}: open PRs ${a.openPulls}, unresolved ${a.unresolved}, no closing line ${a.noClosingLine}, commit not launched ${a.notLaunched}, deferred open ${a.deferredOpen}, closed ${a.closed}`);
  }
  return out.join('\n');
}

// ─── Reading GitHub (read-only) ─────────────────────────────────────────

async function gql(token, query, variables) {
  const res = await fetch(`${API}/graphql`, {
    method: 'POST',
    headers: { authorization: `bearer ${token}`, 'content-type': 'application/json', 'user-agent': 'review-findings-check' },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) throw new Error(`GraphQL HTTP ${res.status}`);
  const body = await res.json();
  if (body.errors?.length) throw new Error(`GraphQL error: ${body.errors[0].type ?? 'unknown'}`);
  return body.data;
}

const PULLS_Q = `query($owner:String!,$name:String!,$after:String){repository(owner:$owner,name:$name){
  pullRequests(first:50,after:$after,orderBy:{field:CREATED_AT,direction:ASC}){pageInfo{hasNextPage endCursor}
    nodes{number state baseRefName}}}}`;
const THREADS_Q = `query($owner:String!,$name:String!,$number:Int!,$after:String){repository(owner:$owner,name:$name){
  pullRequest(number:$number){reviewThreads(first:50,after:$after){pageInfo{hasNextPage endCursor}
    nodes{id isResolved first:comments(first:1){nodes{body}} last:comments(last:1){nodes{body updatedAt}}}}}}}`;
const CARDS_Q = `query($owner:String!,$name:String!,$label:String!,$after:String){repository(owner:$owner,name:$name){
  issues(first:100,after:$after,labels:[$label],states:[OPEN,CLOSED]){pageInfo{hasNextPage endCursor}
    nodes{number state}}}}`;

async function readPulls(token, owner, name) {
  const pulls = [];
  let after = null;
  do {
    const d = await gql(token, PULLS_Q, { owner, name, after });
    const conn = d.repository.pullRequests;
    for (const p of conn.nodes) if (reviewUnit(p.baseRefName)) pulls.push({ ...p, threads: [] });
    after = conn.pageInfo.hasNextPage ? conn.pageInfo.endCursor : null;
  } while (after);
  for (const p of pulls) {
    let tAfter = null;
    do {
      const d = await gql(token, THREADS_Q, { owner, name, number: p.number, after: tAfter });
      const conn = d.repository.pullRequest.reviewThreads;
      for (const t of conn.nodes) {
        const last = t.last.nodes[0] ?? {};
        p.threads.push({
          id: t.id,
          isResolved: t.isResolved,
          firstBody: t.first.nodes[0]?.body ?? '',
          lastBody: last.body ?? '',
          updatedAt: last.updatedAt ?? '',
        });
      }
      tAfter = conn.pageInfo.hasNextPage ? conn.pageInfo.endCursor : null;
    } while (tAfter);
  }
  return pulls;
}

/** Every labelled card (open and closed): number -> {state, labelled}. */
async function readCards(token, owner, name) {
  const cards = new Map();
  let after = null;
  do {
    const d = await gql(token, CARDS_Q, { owner, name, label: FINDING_LABEL, after });
    const conn = d.repository.issues;
    for (const c of conn.nodes) cards.set(c.number, { state: c.state, labelled: true });
    after = conn.pageInfo.hasNextPage ? conn.pageInfo.endCursor : null;
  } while (after);
  return cards;
}

async function readCommittedReport(token, owner, name, ref, path) {
  const url = `${API}/repos/${owner}/${name}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(ref)}`;
  const res = await fetch(url, { headers: { authorization: `bearer ${token}`, accept: 'application/vnd.github.raw', 'user-agent': 'review-findings-check' } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`report HTTP ${res.status}`);
  return reportDigest(await res.text());
}

function splitRepo(v, what) {
  const m = String(v ?? '').match(/^([\w.-]+)\/([\w.-]+)$/);
  if (!m) throw new Error(`${what} is not set as owner/name`);
  return [m[1], m[2]];
}

function makeIsLaunched(launchCommit) {
  return (commit) => {
    try {
      execFileSync('git', ['merge-base', '--is-ancestor', commit, launchCommit], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  };
}

async function collect(env) {
  const unreadable = [];
  const state = {
    pulls: null,
    cards: { review: null, public: null },
    reviewCards: new Map(),
    launch: { commit: null, countedHash: null },
    coverage: null,
    report: { committedDigest: null },
    unreadable,
  };
  const reviewToken = env.REVIEW_REPO_TOKEN;
  const publicToken = env.PUBLIC_REPO_TOKEN || reviewToken;
  let review = null;
  let pub = null;
  try { review = splitRepo(env.REVIEW_REPO, 'REVIEW_REPO'); } catch { unreadable.push('review repository (not configured)'); }
  try { pub = splitRepo(env.PUBLIC_REPO || env.GITHUB_REPOSITORY, 'PUBLIC_REPO'); } catch { unreadable.push('this repository (not configured)'); }
  if (!reviewToken) unreadable.push('review repository (no token)');

  if (review && reviewToken) {
    try { state.pulls = await readPulls(reviewToken, ...review); } catch { unreadable.push('review pull requests'); }
    try {
      state.reviewCards = await readCards(reviewToken, ...review);
      state.cards.review = [...state.reviewCards.entries()].filter(([, c]) => c.state === 'OPEN').map(([n]) => ({ number: n }));
    } catch { unreadable.push('review repository cards'); }
    try {
      state.report.committedDigest = await readCommittedReport(
        reviewToken, ...review,
        env.REVIEW_REPORT_REF || 'review-records',
        env.REVIEW_REPORT_PATH || 'findings/findings-report.md',
      );
    } catch { unreadable.push('committed findings report'); }
  }
  if (pub && publicToken) {
    try {
      const cards = await readCards(publicToken, ...pub);
      state.cards.public = [...cards.entries()].filter(([, c]) => c.state === 'OPEN').map(([n]) => ({ number: n }));
    } catch { unreadable.push('this repository cards'); }
  } else if (pub) unreadable.push('this repository cards (no token)');

  const covPath = env.REVIEW_COVERAGE_JSON;
  if (covPath && existsSync(covPath)) {
    try { state.coverage = JSON.parse(readFileSync(covPath, 'utf8')); } catch { state.coverage = {}; }
  }
  return state;
}

// ─── Selftest ───────────────────────────────────────────────────────────

function selftest() {
  let failed = 0;
  const check = (name, cond) => { if (!cond) { failed++; console.error(`FAIL ${name}`); } else console.log(`ok   ${name}`); };
  const launch = { commit: 'a'.repeat(40), countedHash: 'b'.repeat(64) };
  const full = { ...launch, covered: 10, total: 10, declarations: 2, declarationsCovered: 2, marks: MARKS, uncovered: [] };
  const partly = (...accepted) => ({
    ...full, covered: 9, declarations: 3, declarationsCovered: 3 - accepted.length,
    uncovered: accepted.map((ownerAcceptance, i) => ({ declaration: `src/A.sol:A.f${i}`, ownerAcceptance })),
  });
  const words = { reason: 'vendored', owner: 'https://example.test/words' };
  const base = (over = {}) => ({
    pulls: [], cards: { review: [], public: [] }, reviewCards: new Map(),
    isLaunched: (c) => c === 'abc1234', launch, coverage: full, report: { committedDigest: null }, unreadable: [], ...over,
  });
  const thread = (over = {}) => ({ id: 'T1', isResolved: true, firstBody: 'P2 Badge something', lastBody: 'Closed: refuted\nquote', updatedAt: '2026-11-22T00:00:00Z', ...over });
  const pass = (s) => { const r = evaluate(s); s.report.committedDigest = r.digest; return evaluate(s); };

  check('unit from base', reviewUnit('claude/review-profile-facet-base') === 'profile-facet');
  check('planted base is not review-only', reviewUnit('claude/planted-3-base') === null);
  check('main is not review-only', reviewUnit('main') === null);
  check('closing fixed', parseClosing('Closed: fixed in ABC1234\nmore').commit === 'abc1234');
  check('closing accepted needs a link', parseClosing('Closed: accepted by the owner').kind === 'accepted-no-link');
  check('closing accepted with link', parseClosing('Closed: accepted by the owner\nhttps://example.test/x').kind === 'accepted');
  check('closing on a later line is not a closing line', parseClosing('thanks\nClosed: refuted').kind === 'none');

  const s0 = base();
  check('nothing open, 100%, report fresh: pass', pass(s0).verdict === 'pass');
  check('no report committed: refuse', evaluate(base()).reasons.includes('findings report not committed'));

  const open = base({ pulls: [{ number: 1, state: 'OPEN', baseRefName: 'claude/review-a-base', threads: [] }] });
  check('open review-only PR refuses', pass(open).verdict === 'refuse');

  const planted = base({ pulls: [{ number: 2, state: 'OPEN', baseRefName: 'claude/planted-1-base', threads: [thread({ isResolved: false })] }] });
  check('planted PR not counted', pass(planted).verdict === 'pass');

  const mk = (t) => base({ pulls: [{ number: 3, state: 'CLOSED', baseRefName: 'claude/review-a-base', threads: [t] }] });
  check('unresolved thread refuses', pass(mk(thread({ isResolved: false }))).totals.unresolved === 1);
  check('resolved without closing line refuses', pass(mk(thread({ lastBody: 'done' }))).totals.noClosingLine === 1);
  check('fixed commit not launched refuses', pass(mk(thread({ lastBody: 'Closed: fixed in deadbee' }))).totals.notLaunched === 1);
  check('fixed commit launched passes', pass(mk(thread({ lastBody: 'Closed: fixed in abc1234' }))).verdict === 'pass');
  const def = mk(thread({ lastBody: 'Deferred to #9' }));
  check('deferral with card open refuses', pass(def).totals.deferredOpen === 1);
  def.reviewCards = new Map([[9, { state: 'CLOSED', labelled: true }]]);
  check('deferral with card closed passes', pass(def).verdict === 'pass');

  check('open card in review repo refuses', pass(base({ cards: { review: [{ number: 5 }], public: [] } })).verdict === 'refuse');
  check('open card in public repo refuses', pass(base({ cards: { review: [], public: [{ number: 6 }] } })).verdict === 'refuse');
  check('no answer refuses', pass(base({ unreadable: ['review repository (no token)'] })).verdict === 'refuse');
  check('a report that asks for no second security read refuses', pass(base({ coverage: { ...full, marks: MARKS.filter((m) => m !== 'secondRead') } })).verdict === 'refuse');
  check('no coverage report refuses', pass(base({ coverage: null })).verdict === 'refuse');
  check('coverage below 100% unaccepted refuses', pass(base({ coverage: partly(null) })).verdict === 'refuse');
  check('coverage below 100% all accepted passes', pass(base({ coverage: partly(words, words) })).verdict === 'pass');
  for (const [what, a] of Object.entries({ 'no reason': { ...words, reason: '' }, 'a name for the owner': { ...words, owner: 'ok' }, 'a date for the owner': { ...words, owner: 'the owner, 2026-11-22' }, 'a bare link': words.owner })) {
    check(`an acceptance with ${what} refuses`, pass(base({ coverage: partly(words, a) })).verdict === 'refuse');
  }
  const other = (over, reason) => { const r = pass(base({ coverage: { ...full, ...over } })); return r.verdict === 'refuse' && r.reasons.join() === reason; };
  const elsewhere = 'coverage report is for another commit';
  check('coverage of another commit refuses', other({ commit: 'c'.repeat(40) }, elsewhere) && other({ commit: undefined }, elsewhere));
  check('coverage of other code at the same commit refuses', other({ countedHash: 'c'.repeat(64) }, elsewhere) && other({ countedHash: undefined }, elsewhere));
  check('an unknown launch commit refuses the coverage', pass(base({ launch: { commit: null, countedHash: null }, coverage: { ...full, commit: null, countedHash: null } })).verdict === 'refuse');
  for (const over of [{ covered: 1.5 }, { covered: 11 }, { covered: -1 }, { total: 0, covered: 0 }, { declarationsCovered: 3 }, { declarations: undefined }, { uncovered: undefined }, { declarationsCovered: 1, uncovered: [{}] }]) {
    check(`counts that cannot be are refused: ${JSON.stringify(over)}`, other(over, 'coverage report unreadable'));
  }
  check('a list shorter than its count refuses', other({ declarationsCovered: 1 }, 'coverage report lists another number of uncovered declarations than it counts'));
  check('extra coverage fields are ignored', pass(base({ coverage: { ...full, layers: {}, areas: {}, files: {}, exclusions: [], limit: 'text' } })).verdict === 'pass');

  const stale = mk(thread());
  const r1 = pass(stale);
  stale.pulls[0].threads.push(thread({ id: 'T2' }));
  check('thread added after the report: stale', evaluate(stale).reasons.includes('findings report is stale') && r1.verdict === 'pass');

  const secret = mk(thread({ firstBody: 'P1 SECRET-FINDING-TEXT', isResolved: false }));
  check('public verdict carries no finding text', !renderVerdict(pass(secret)).includes('SECRET-FINDING-TEXT'));
  // Everything the report shows is under the digest: change one and the
  // committed report is stale. The time of writing is not.
  const shown = (change) => {
    const st = mk(thread());
    pass(st);
    change(st);
    return evaluate(st).reasons.includes('findings report is stale');
  };
  check('unchanged: not stale', !shown(() => {}));
  check('an edited opening line: stale', shown((st) => { st.pulls[0].threads[0].firstBody = 'P2 Badge something else'; }));
  check('an edited severity: stale', shown((st) => { st.pulls[0].threads[0].firstBody = 'P1 Badge something'; }));
  check('another launched commit: stale', shown((st) => { st.launch = { ...launch, commit: 'd'.repeat(40) }; st.coverage = { ...full, ...st.launch }; }));
  check('other coverage figures: stale', shown((st) => { st.coverage = partly(words); }));
  check('a card opened: stale', shown((st) => { st.cards.public = [{ number: 1 }]; }));
  const at = (generatedAt) => reportDigest(renderReport(evaluate(stale), { generatedAt }));
  check('the time of writing: not stale', at('now') === at('later'));

  const blind = base({ cards: { review: [{ number: 5 }], public: null }, unreadable: ['this repository cards'] });
  check('an unread count is told, never 0', renderReport(evaluate(blind), { generatedAt: 'now' }).includes('1 in the review repository, not read in the public one'));
  check('unread pull requests are told', renderReport(evaluate(base({ pulls: null })), { generatedAt: 'now' }).includes('were not read') && renderVerdict(evaluate(base({ pulls: null }))).includes('areas: not read'));
  check('an unread source refuses even unnamed', pass(base({ pulls: null })).verdict === 'refuse');

  const bad = (...a) => parseArgs(a) === null;
  check('--report needs a file name', bad('--report') && bad('--report', '') && bad('--report', '--report-only'));
  check('an unknown argument is an error', bad('--repotr', 'x') && bad('x') && bad('--selftest', '--report-only'));
  check('the documented forms', parseArgs(['--report', 'f']).reportFile === 'f' && parseArgs(['--report-only']).reportOnly && parseArgs([]).reportFile === null);
  check('report carries the digest', reportDigest(renderReport(pass(secret), { generatedAt: 'now' })) === evaluate(secret).digest);

  if (failed) { console.error(`${failed} failed`); process.exit(1); }
  console.log('selftest passed');
}

// ─── Main ───────────────────────────────────────────────────────────────

/** The command line as one of the documented forms, or null. */
export function parseArgs(argv) {
  const out = { selftest: false, reportOnly: false, reportFile: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--selftest' && argv.length === 1) out.selftest = true;
    else if (argv[i] === '--report-only') out.reportOnly = true;
    else if (argv[i] === '--report' && argv[i + 1] && !argv[i + 1].startsWith('--')) out.reportFile = argv[++i];
    else return null;
  }
  return out;
}

async function main({ reportOnly, reportFile }) {
  const env = process.env;
  const root = resolve(fileURLToPath(import.meta.url), '..', '..', '..');
  const state = await collect(env);
  const commit = commitId(root, env.LAUNCH_COMMIT || 'HEAD');
  state.launch = { commit, countedHash: commit && countedAt(root, commit) };
  if (!state.launch.countedHash) state.unreadable.push('launched commit');
  state.isLaunched = commit ? makeIsLaunched(commit) : () => false;

  const result = evaluate(state);
  console.log(renderVerdict(result));
  if (reportFile) {
    writeFileSync(reportFile, renderReport(result, { generatedAt: new Date().toISOString() }));
    console.log(`findings report written to ${reportFile} (private: commit it only to the review repository)`);
  }
  if (env.GITHUB_STEP_SUMMARY) {
    appendFileSync(env.GITHUB_STEP_SUMMARY, '```\n' + renderVerdict(result) + '\n```\n');
  }
  if (!reportOnly && result.verdict !== 'pass') process.exit(1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const args = parseArgs(process.argv.slice(2));
  if (args === null) {
    console.error('usage: review-findings-check.mjs [--report <file>] [--report-only] | --selftest');
    process.exit(2);
  } else if (args.selftest) selftest();
  else {
    main(args).catch(() => {
      // Never print the error object: it can carry a request's text.
      console.log('REVIEW_FINDINGS_VERDICT=refuse');
      console.log('  - the check could not run');
      process.exit(args.reportOnly ? 0 : 1);
    });
  }
}
