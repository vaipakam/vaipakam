/**
 * The daily run's settings, read from the environment the workflow gives it
 * (.github/workflows/cert-watch.yml), and the two lists the look-alike rule
 * needs. Nothing here prints a setting's value: the workflow's log is public.
 */
import { parseConfusables } from './confusables.mjs';
import { parsePsl } from './psl.mjs';

const DEFAULTS = {
  CONFUSABLES_URL: 'https://www.unicode.org/Public/security/latest/confusables.txt',
  PSL_URL: 'https://publicsuffix.org/list/public_suffix_list.dat',
};

/** @returns {{cfg: object, errors: string[]}} */
export function readConfig(env) {
  const errors = [];
  const ownDomains = String(env.CERT_WATCH_OWN_DOMAINS ?? '')
    .split(',')
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean);
  if (!ownDomains.length) errors.push('CERT_WATCH_OWN_DOMAINS is empty: list the official domains and the pre-registered look-alikes');
  if (ownDomains.some((d) => !/^[a-z0-9.-]+\.[a-z0-9-]+$/.test(d))) errors.push('CERT_WATCH_OWN_DOMAINS holds an entry that is not a domain');
  const mode = env.CERT_WATCH_MODE || 'silent';
  if (!['silent', 'armed'].includes(mode)) errors.push('CERT_WATCH_MODE must be silent or armed');
  const searchUrl = String(env.CERT_WATCH_SEARCH_URL ?? '').trim();
  if (!/^https:\/\/[^\s]+$/.test(searchUrl) || !searchUrl.includes('{q}')) {
    errors.push('CERT_WATCH_SEARCH_URL must be an https URL template containing {q}');
  }
  const stateFile = String(env.CERT_WATCH_STATE_FILE ?? '').trim();
  if (!stateFile) errors.push('CERT_WATCH_STATE_FILE is not set');
  const narrow = env.CERT_WATCH_NARROW === '1';
  const cfg = {
    ownDomains,
    armed: mode === 'armed',
    searchUrl,
    stateFile,
    narrow,
    // The official site whose live certificate must show in the search.
    probeHost: ownDomains[0] ?? null,
    token: env.TG_OPS_BOT_TOKEN || null,
    chatId: env.TG_OPS_CHAT_ID || null,
    urls: {
      confusables: env.CERT_WATCH_CONFUSABLES_URL || DEFAULTS.CONFUSABLES_URL,
      psl: env.CERT_WATCH_PSL_URL || DEFAULTS.PSL_URL,
    },
  };
  // Needed in both modes: the chat for the test alert, the token for the state's key.
  if (!cfg.token || !cfg.chatId) errors.push('the watch needs TG_OPS_BOT_TOKEN and TG_OPS_CHAT_ID');
  return { cfg, errors };
}

/** Fetches and parses the confusables table and the public suffix list; throws if either cannot be had. */
export async function loadLists(cfg, { fetchImpl = fetch } = {}) {
  const get = async (what, url, parse) => {
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return parse(await res.text());
    } catch (e) {
      throw new Error(`the ${what} could not be fetched (${e.message})`);
    }
  };
  return {
    confusables: await get('confusables table', cfg.urls.confusables, parseConfusables),
    psl: await get('public suffix list', cfg.urls.psl, parsePsl),
  };
}
