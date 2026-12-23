/** The repo `.env` as the owner's Backblaze scripts read it: names to values, one pair of quotes dropped. */
import { existsSync, readFileSync } from 'node:fs';

export function parseDotEnv(path) {
  const out = {};
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

/**
 * The account master key's id and secret, from the environment or else from
 * the file, or null. Whole from one place: never an id from one and a secret
 * from the other.
 */
export function masterPair(path, env = process.env) {
  const pick = (e) => (e.BACKBLAZE_MASTER_KEY_ID && e.BACKBLAZE_MASTER_APP_KEY ? [e.BACKBLAZE_MASTER_KEY_ID, e.BACKBLAZE_MASTER_APP_KEY] : null);
  return pick(env) ?? (existsSync(path) ? pick(parseDotEnv(path)) : null);
}
