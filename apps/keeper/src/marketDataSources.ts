/**
 * marketDataSources.ts — the outside market-data sources the keeper reads,
 * each behind its own switch and its own key setting (#4077).
 *
 * Owner decision 2026-11-29: the free access of these sources does not cover
 * a commercial platform using them, so every source is optional. A paid plan
 * is bought from one source at a time, so each source has ONE switch and ONE
 * key setting, shared by every pass that reads it:
 *
 *   | Source      | Switch                          | Key                   | Read by                         |
 *   | ----------- | ------------------------------- | --------------------- | ------------------------------- |
 *   | CoinGecko   | `MARKET_DATA_COINGECKO_ENABLED`  | `COINGECKO_API_KEY`   | assetRankings, liquidityConfidence |
 *   | CoinPaprika | `MARKET_DATA_COINPAPRIKA_ENABLED`| `COINPAPRIKA_API_KEY` | assetRankings                   |
 *   | DeFiLlama   | `MARKET_DATA_DEFILLAMA_ENABLED`  | `DEFILLAMA_API_KEY`   | liquidityConfidence             |
 *
 * {@link sourcePosture} is the one rule, applied the same way at start-up
 * (`host/main.ts` states it once) and on every run:
 *   - switch not on (`'true'` or `'1'`, like every pass flag): OFF. The source
 *     is not read and each pass says so: the rankings write nothing for it,
 *     and the confidence tier does not ask it (outside data only ever holds
 *     a tier back, so a source not asked holds nothing back);
 *   - switch on with its key: read through the source's paid API;
 *   - switch on, no key, and the keeper serves no mainnet: the public keyless
 *     API, so testnets keep today's behaviour;
 *   - switch on, no key, and the keeper serves a mainnet: REFUSED by name. A
 *     mainnet uses a source only under a plan that allows it, and the key is
 *     the one sign of that plan the keeper can see.
 *
 * The key never reaches a log, a stored row or an error. CoinGecko and
 * CoinPaprika take it in a request header. DeFiLlama's paid API takes it in
 * the URL path, so a URL is never printed: callers describe a failure with
 * {@link SourceEndpoint.scrub}, which removes the key from any text.
 *
 * The paid hosts and key headers below are the sources' published ones;
 * confirm each against the plan actually bought before a mainnet source is
 * switched on.
 */
import { describeFlagValue } from './keeper';
import { mainnetRpcChainNames } from './env';

export type MarketDataSource = 'coingecko' | 'coinpaprika' | 'defillama';
export const MARKET_DATA_SOURCES: readonly MarketDataSource[] = ['coingecko', 'coinpaprika', 'defillama'];

/** Each source's display name, switch and key setting, named once. */
export const MARKET_DATA_SETTINGS = {
  coingecko: { name: 'CoinGecko', switchFlag: 'MARKET_DATA_COINGECKO_ENABLED', keySetting: 'COINGECKO_API_KEY' },
  coinpaprika: { name: 'CoinPaprika', switchFlag: 'MARKET_DATA_COINPAPRIKA_ENABLED', keySetting: 'COINPAPRIKA_API_KEY' },
  defillama: { name: 'DeFiLlama', switchFlag: 'MARKET_DATA_DEFILLAMA_ENABLED', keySetting: 'DEFILLAMA_API_KEY' },
} as const;

type SwitchFlag = (typeof MARKET_DATA_SETTINGS)[MarketDataSource]['switchFlag'];
type KeySetting = (typeof MARKET_DATA_SETTINGS)[MarketDataSource]['keySetting'];

/** How a source's request is built for a key, or for none. `base` is
 *  prefixed to the path; DeFiLlama's paid base carries the key itself. */
interface Access {
  readonly base: (key: string) => string;
  readonly headers: (key: string) => Record<string, string>;
}

const PUBLIC: Record<MarketDataSource, string> = {
  coingecko: 'https://api.coingecko.com/api/v3',
  coinpaprika: 'https://api.coinpaprika.com/v1',
  defillama: 'https://yields.llama.fi',
};

const PAID: Record<MarketDataSource, Access> = {
  coingecko: { base: () => 'https://pro-api.coingecko.com/api/v3', headers: (k) => ({ 'x-cg-pro-api-key': k }) },
  coinpaprika: { base: () => 'https://api-pro.coinpaprika.com/v1', headers: (k) => ({ authorization: k }) },
  defillama: { base: (k) => `https://pro-api.llama.fi/${encodeURIComponent(k)}/yields`, headers: () => ({}) },
};

/** Where one source is read from this run. `url` and `headers` may carry the
 *  key, so neither is ever logged; `access` is what a log says. */
export interface SourceEndpoint {
  readonly source: MarketDataSource;
  readonly access: 'paid' | 'public';
  /** The full URL for a path such as `/pools`. */
  readonly url: (path: string) => string;
  readonly headers: Readonly<Record<string, string>>;
  /** `text` with the key removed, for any reason or log line built from a
   *  request or its error. */
  readonly scrub: (text: string) => string;
}

/** What the settings say for one source. */
export type SourcePosture =
  | { readonly source: MarketDataSource; readonly state: 'off' | 'refused'; readonly why: string }
  | { readonly source: MarketDataSource; readonly state: 'on'; readonly endpoint: SourceEndpoint };

/** The settings the rule reads: the switches, the keys and the RPCs that say
 *  whether this keeper serves a mainnet. Plain strings, so the host can state
 *  the posture at start-up before any secret is resolved. */
export type MarketDataSettings = Partial<Record<SwitchFlag | KeySetting, string>> &
  Parameters<typeof mainnetRpcChainNames>[0];

function endpoint(source: MarketDataSource, key: string | null): SourceEndpoint {
  const scrub = (text: string): string => {
    if (key === null) return text;
    let out = text.split(key).join('[key]');
    const encoded = encodeURIComponent(key);
    if (encoded !== key) out = out.split(encoded).join('[key]');
    return out;
  };
  if (key === null) {
    return { source, access: 'public', url: (p) => `${PUBLIC[source]}${p}`, headers: {}, scrub };
  }
  const paid = PAID[source];
  return { source, access: 'paid', url: (p) => `${paid.base(key)}${p}`, headers: paid.headers(key), scrub };
}

/** One source's posture under the rule in the module header. */
export function sourcePosture(settings: MarketDataSettings, source: MarketDataSource): SourcePosture {
  const { name, switchFlag, keySetting } = MARKET_DATA_SETTINGS[source];
  const raw = settings[switchFlag];
  if (raw !== 'true' && raw !== '1') {
    return { source, state: 'off', why: `${name} off (${switchFlag} ${describeFlagValue(raw, false)})` };
  }
  const key = settings[keySetting]?.trim() ?? '';
  if (key !== '') return { source, state: 'on', endpoint: endpoint(source, key) };
  const mainnets = mainnetRpcChainNames(settings);
  if (mainnets.length > 0) {
    return {
      source,
      state: 'refused',
      why:
        `${name} refused: ${switchFlag} is on but ${keySetting} is unset, and this keeper serves ` +
        `a mainnet (${mainnets.join(', ')}); a mainnet uses a source only under a plan that allows ` +
        `it, so set the plan's key or switch the source off`,
    };
  }
  return { source, state: 'on', endpoint: endpoint(source, null) };
}

/** The postures of the given sources, in that order. */
export function sourcePostures(
  settings: MarketDataSettings,
  sources: readonly MarketDataSource[] = MARKET_DATA_SOURCES,
): SourcePosture[] {
  return sources.map((s) => sourcePosture(settings, s));
}

/** One line for some postures, naming no key. */
export function describePostures(postures: readonly SourcePosture[]): string {
  return postures
    .map((p) => (p.state === 'on' ? `${MARKET_DATA_SETTINGS[p.source].name} on (${p.endpoint.access} API)` : p.why))
    .join('; ');
}

/** The endpoint a source is read from this run, or why it is not read. */
export function sourceEndpoint(
  settings: MarketDataSettings,
  source: MarketDataSource,
): { endpoint: SourceEndpoint } | { why: string } {
  const p = sourcePosture(settings, source);
  return p.state === 'on' ? { endpoint: p.endpoint } : { why: p.why };
}
