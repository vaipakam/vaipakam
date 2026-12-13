/**
 * The daily cross-check (README §5): the public certificate search, asked
 * for the name and every spelling one edit away, over the last 2 days. A
 * certificate the search finds that the rule matches and the watch never
 * reported is a miss, and the ops chat is told, in both modes: a miss means
 * the watch is not seeing what it should.
 *
 * Only certificates the watch could have seen count: logged after it
 * started, and at least `lagMs` (2 hours, the stale-log limit) before the
 * check, so one still being read is not called missed. A missed domain is
 * then recorded as seen, so it is told once.
 */
import { countFirstSeen, searchSpellings } from './search.mjs';
import { day } from './state.mjs';

export const CROSS_CHECK_EVERY_MS = 24 * 60 * 60 * 1000;
export const CROSS_CHECK_WINDOW_MS = 2 * 24 * 60 * 60 * 1000;

/**
 * The rule-matching domains in `rows` the watch has not reported, and those
 * it has not reported whose rows carry no logging time (`untimed`): whether
 * they fall in the window is not known, so they are named, never judged.
 */
export function findMissed(rows, ctx, state, { now, lagMs, windowMs = CROSS_CHECK_WINDOW_MS }) {
  const started = Date.parse(state.startedAt ?? '');
  const since = Math.max(now - windowMs, Number.isFinite(started) ? started : now);
  const { domains, untimed } = countFirstSeen(rows, ctx, since);
  const missed = [...domains]
    .filter(([domain, v]) => v.t <= now - lagMs && !state.seen[domain])
    .map(([domain, v]) => ({ domain, ...v }));
  return { missed, untimed: untimed.filter((d) => !state.seen[d]) };
}

/**
 * One cross-check. `deps` as runPass's, plus `template` (the search URL),
 * `lagMs` and optionally `fetchImpl` and `delayMs`.
 */
export async function runCrossCheck(deps) {
  const { state, now, send, log } = deps;
  const startedAt = now();
  const { rows, failed, searches } = await searchSpellings({
    template: deps.template,
    delayMs: deps.delayMs,
    fetchImpl: deps.fetchImpl,
  });
  const { missed, untimed } = findMissed(rows, deps.ctx, state, { now: now(), lagMs: deps.lagMs });
  for (const m of missed) {
    const iso = new Date(m.t).toISOString();
    state.seen[m.domain] = { firstAt: new Date(now()).toISOString(), lastAt: new Date(now()).toISOString(), count: 1, step: m.step, names: [m.name], log: null, index: null, missedLoggedAt: iso };
    day(state, now()).missed = (day(state, now()).missed ?? 0) + 1;
    await send(
      `Certificate watch MISSED a look-alike: ${m.domain}\nMatched: ${m.step} (${m.name})\nLogged: ${iso}\n` +
        'The daily cross-check found it in the public certificate search; the watch never reported it. Check the watch, then follow the look-alike routine (#4324).',
    );
  }
  if (untimed.length) {
    await send(
      `Certificate watch cross-check incomplete: the search gave no logging time for ${untimed.length} look-alike domain(s) the watch has not reported, so whether they were missed is not known: ${untimed.slice(0, 25).join(', ')}${untimed.length > 25 ? `, and ${untimed.length - 25} more (all in the journal)` : ''}.`,
    );
    if (untimed.length > 25) log(`[cert-watch] cross-check untimed: ${untimed.join(', ')}`);
  }
  if (failed.length) {
    await send(`Certificate watch cross-check incomplete: ${failed.length} of ${searches} searches failed (first: ${failed[0]}). Misses among those are not known.`);
  }
  state.crossCheck = { lastRunAt: new Date(startedAt).toISOString(), searches, failed: failed.length, missed: missed.length, untimed: untimed.length };
  log(`[cert-watch] cross-check: ${searches} searches, ${failed.length} failed, ${rows.length} rows, ${missed.length} missed, ${untimed.length} untimed`);
  return { missed, failed, untimed };
}
