/**
 * The decisions of `setup-backup-ledger.mjs`, apart from its network calls, so
 * they can be tested: how the watcher's keys are named, which keys on the
 * account are the watcher's, and when a run makes a new one.
 */

/** A key's own name plus the moment it was made: the console then shows which key is the older. */
export function datedKeyName(base, now) {
  return `${base}-${now.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}`;
}

/** Whether `keyName` is `base` (a key made before names carried a date) or `base` with a date. */
export function isKeyOf(base, keyName) {
  return keyName === base || (keyName.startsWith(`${base}-`) && /^\d{8}-\d{6}$/.test(keyName.slice(base.length + 1)));
}

/**
 * `gh secret list` as name -> its whole line, which carries the time the
 * secret was last written. GitHub never returns a value.
 */
export function secretLines(stdout) {
  return new Map(stdout.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => [l.split(/\s+/)[0], l]));
}

/**
 * Whether a failed store left part of the new pair behind, judged from the
 * environment's own listing before and after rather than from which write
 * reported the failure. An untouched pair still works and is kept; one that
 * changed holds one key's id with another key's secret, and is cleared.
 */
export function pairChanged(names, before, after) {
  return names.some((n) => after.has(n) && after.get(n) !== before.get(n));
}

/**
 * Whether a run makes a new key. B2 shows a key's secret once, so a key whose
 * two secrets are not BOTH stored in the environment is of no use to the
 * workflow, and a stored pair whose key is gone from the account is dead.
 * `forced` is the owner's rotation.
 */
export function needsNewKey({ idStored, secretStored, existing, forced }) {
  return forced || !idStored || !secretStored || existing.length === 0;
}
