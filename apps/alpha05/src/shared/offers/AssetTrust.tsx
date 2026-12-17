/**
 * #3446 — a token's trust tier beside the pair picker, and the token search
 * that lists ranked tokens by name or symbol with their full address
 * (RB-ASSET-TRUST). The rule is `trust.ts`; this file only reads and says.
 */
import { useId, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { erc20Abi, isAddress } from 'viem';
import { cleanTokenLabel } from '@vaipakam/lib/tokenLabel';
import type { SupportedChain } from '../../chain/chains';
import { AddressActions } from '../address/AddressActions';
import { useCopy, type CopyKey } from '../copy/useCopy';
import { WhyLink } from '../help/WhyLink';
import { useAssetStandard } from '../nft/useStandard';
import { useChainRead } from '../reads/chainRead';
import { worldKey } from '../reads/identityKey';
import { useWorldRail } from '../reads/world/WorldRailContext';
import { assetName, type TokenMetaMap } from '../reads/tokens';
import { Notice } from '../ui/Notice';
import { useNow } from '../ui/useNow';
import { IssuerPowersLine } from './IssuerPowersLine';
import type { AssetClass } from './assets';
import { freshRankings, MAX_LIQUIDITY_TIER, readLiquidityTrust, shownSources, tierSize } from './liquidityTrust';
import { readNumeraireSymbol } from '../reads/numeraire';
import { formatBps, formatUtc } from '../ui/format';
import {
  classifyAsset,
  rankTier,
  readAssetRankings,
  readPriced,
  searchRanked,
  type RankTier,
  type RankingSource,
} from './trust';

type Hex = `0x${string}`;

/** The lists change once a day; an hour's cache matches the route's. */
const RANKINGS_STALE_MS = 60 * 60_000;

/** One network's rankings, read from the index when this build has one. */
export function useAssetRankings(chain: SupportedChain) {
  const world = useWorldRail();
  const configured = world.indexer.origin !== null;
  const q = useQuery({
    queryKey: worldKey(chain.chainId, 'assetRankings'),
    queryFn: () => readAssetRankings(world.indexerFor(chain.chainId), chain.chainId),
    enabled: configured,
    staleTime: RANKINGS_STALE_MS,
    retry: 1,
  });
  return {
    rankings: q.data ?? null,
    failed: !configured || q.status === 'error',
    error: configured ? q.error : null,
    reading: configured && q.data === undefined && q.status !== 'error',
  };
}

const TIER_KEY: Record<RankTier, CopyKey> = {
  blueChip: 'trust.tierBlueChip',
  top100: 'trust.tierTop100',
  top200: 'trust.tierTop200',
  top300: 'trust.tierTop300',
  top500: 'trust.tierTop500',
};

/** The trust line for a chosen ERC-20 (an NFT collection has none yet). */
export function AssetTrustLine({ asset, chain, meta, testToken }: { asset: Hex; chain: SupportedChain; meta: TokenMetaMap | null; testToken: boolean }) {
  const std = useAssetStandard(asset);
  if (std.data === null) return null;
  return (
    <>
      {std.data === 'erc20' && <TrustFor asset={asset} chain={chain} meta={meta} testToken={testToken} />}
      <IssuerPowersLine chain={chain} asset={asset} collection={std.data !== 'erc20'} />
    </>
  );
}

function TrustFor({ asset, chain, meta, testToken }: { asset: Hex; chain: SupportedChain; meta: TokenMetaMap | null; testToken: boolean }) {
  const { format } = useCopy();
  const name = assetName(asset, meta);
  const wrap = (kind: string, body: ReactNode) => (
    <div className="asset-trust" data-testid="asset-trust" data-trust={kind}>
      {body}
    </div>
  );
  if (testToken) return wrap('test', <WhyLink summaryKey="trust.test" detailKey="trust.why" vars={{ asset: name }} />);
  return wrap(
    'tier',
    <>
      <TierBadge asset={asset} chain={chain} name={name} />
      {chain.testnet && <p className="tier-b">{format('trust.testNetwork', { chain: chain.name })}</p>}
      <RankExtra asset={asset} chain={chain} meta={meta} name={name} />
    </>,
  );
}

/** What tier 0 says, by the asset class: only an illiquid token is worth
 *  nothing; a distrusted price states no value at all. */
const TIER_NONE_LINE = { liquid: 'trust.tierNoneLiquidLine', illiquid: 'trust.tierNoneLine', distrusted: 'trust.tierNoneDistrustedLine' } as const satisfies Record<AssetClass, CopyKey>;

/** #4077: the badge, from the protocol's own liquidity and confidence tiers. */
function TierBadge({ asset, chain, name }: { asset: Hex; chain: SupportedChain; name: string }) {
  const { text, format } = useCopy();
  const tierId = useId();
  const diamond = chain.diamondAddress;
  const read = useChainRead(['liquidityTrust', diamond, asset.toLowerCase()], (c) => readLiquidityTrust(c, diamond, asset));
  const unit = useChainRead(['numeraireSymbol', diamond], (c) => readNumeraireSymbol(c, diamond));
  if (read.state === 'reading') return <p className="tier-b">{text('trust.tierReading')}</p>;
  // A refresh that failed after an earlier answer keeps that answer cached;
  // the badge is then not shown as current, but stated as unread.
  const t = read.state === 'ready' && read.error === null ? read.data : null;
  if (t === null)
    return (
      <Notice tone="warn" tier="A">
        {format('trust.tierFailed', { asset: name, reason: read.error ?? '' })}
      </Notice>
    );
  const vars = {
    asset: name,
    tier: String(t.tier),
    max: String(MAX_LIQUIDITY_TIER),
    size: `${tierSize(t).toLocaleString('en-US')} ${unit.state === 'ready' && unit.data ? unit.data : text('home.exposureUnit')}`,
    slippage: `${formatBps(BigInt(t.slippageBps))}%`,
    confidence: String(t.confidence),
    effective: String(t.effective),
  };
  // A network whose tier-based loan limits are off says so beside the tier.
  const tiersOffNotice = t.tiersEnabled ? null : (
    <p className="tier-b" data-testid="trust-tiers-off">
      {text('trust.tiersOff')}
    </p>
  );
  if (t.tier === 0)
    return (
      <div data-testid="trust-tier" data-tier="0" data-class={t.assetClass} data-tiers-enabled={t.tiersEnabled}>
        <p>
          <span className="badge trust-badge" data-tier="none">
            {text('trust.tierNone')}
          </span>
        </p>
        <Notice tone="warn" tier="A">
          {format(TIER_NONE_LINE[t.assetClass], vars)}
        </Notice>
        {tiersOffNotice}
        <WhyLink summaryKey="trust.tierWhySummary" detailKey="trust.why" />
      </div>
    );
  return (
    <div data-testid="trust-tier" data-tier={t.tier} data-effective={t.effective} data-tiers-enabled={t.tiersEnabled}>
      <p>
        <span id={tierId} className="badge trust-badge" data-tier={`liquidity${t.tier}`}>
          {format('trust.tierBadge', vars)}
        </span>{' '}
        <WhyLink summaryKey="trust.tierWhySummary" detailKey="trust.tierDetails" vars={vars} contextId={tierId} />
      </p>
      {t.tiersEnabled && t.effective < t.tier && <p className="tier-b">{format('trust.loanTier', vars)}</p>}
      {tiersOffNotice}
    </div>
  );
}

/** #4077: outside market-size rankings, an optional extra. Shown only where
 *  a source's list is stored and fresh; otherwise nothing is said about rank,
 *  and a list that cannot be read is no warning. */
function RankExtra({ asset, chain, meta, name }: { asset: Hex; chain: SupportedChain; meta: TokenMetaMap | null; name: string }) {
  const { text, format } = useCopy();
  const { rankings } = useAssetRankings(chain);
  // Freshness is judged against a clock that moves on while the line stays
  // open, so a list that passes the age limit drops out without a reload.
  const now = Math.floor(useNow(60_000) / 1000);
  const priced = useChainRead(['priced', chain.diamondAddress, asset.toLowerCase()], (c) => readPriced(c, chain.diamondAddress, asset));
  // The token's own name, cleaned by the shared rule before it is compared
  // (a deployer-written string; '' when nothing usable is left).
  const tokenName = useChainRead(['tokenName', asset.toLowerCase()], (c) => c.readContract({ address: asset, abi: erc20Abi, functionName: 'name' }).then((n) => cleanTokenLabel(n, 'name')), {
    immutable: true,
  });
  if (rankings === null) return null;
  const fresh = freshRankings(rankings, now);
  if (fresh === null) return null;
  const own = fresh.byAddress.get(asset.toLowerCase()) ?? {};
  const sources = shownSources(fresh.sources, now);
  const t = classifyAsset({
    address: asset,
    rankings: fresh,
    testnet: chain.testnet,
    testToken: false,
    priced: priced.state === 'ready' ? priced.data : null,
    symbol: meta?.[asset.toLowerCase()]?.symbol ?? null,
    name: tokenName.state === 'ready' && tokenName.data ? tokenName.data : null,
  });
  const lines = sources.filter((s) => own[s] !== undefined);
  return (
    <div data-testid="trust-rank">
      {lines.map((s) => (
        <p key={s} className="tier-b" data-testid="trust-rank-line" data-source={s}>
          {format('trust.rankLine', { asset: name, rank: String(own[s]!.rank), chain: chain.name, date: formatUtc(fresh.sources[s].listFetchedAt!) })}{' '}
          {text(ATTRIBUTION_KEY[s])}
        </p>
      ))}
      {t.kind === 'unverified' && (
        <Notice tone="danger" tier="A">
          {format('trust.unverified', { symbol: t.best.symbol, chain: chain.name, address: asset, other: t.other.address })}
        </Notice>
      )}
      {t.kind === 'copy' && (
        <Notice tone="danger" tier="A">
          {format('trust.copy', { asset: name, ranked: `${t.of.symbol} (${t.of.name})`, rank: String(t.of.rank), address: t.of.address })}
        </Notice>
      )}
      {(t.kind === 'unverified' || t.kind === 'copy') && sources.map((s) => <p key={s} className="tier-b">{text(ATTRIBUTION_KEY[s])}</p>)}
    </div>
  );
}

/** The attribution each source asks for where its rank is shown. */
const ATTRIBUTION_KEY: Record<RankingSource, CopyKey> = { cg: 'trust.attributionCg', cp: 'trust.attributionCp' };

/** Ranked tokens matching what the reader typed, best rank first, each with
 *  its full address; a suggested token matching by symbol follows with its
 *  own label. Picking one fills the address; nothing is trusted by name. */
export function TokenSearch({
  query,
  chain,
  suggested,
  meta,
  onPick,
}: {
  query: string;
  chain: SupportedChain;
  suggested: readonly { address: Hex; test: boolean }[];
  meta: TokenMetaMap | null;
  onPick: (address: string) => void;
}) {
  const { text, format } = useCopy();
  const { rankings, failed, reading } = useAssetRankings(chain);
  const q = query.trim().toLowerCase();
  if (q.length < 2) return null;
  const hits = rankings ? searchRanked(rankings, q) : [];
  const ranked = new Set(hits.map((h) => h.address));
  const local = suggested.filter((s) => !ranked.has(s.address.toLowerCase()) && (meta?.[s.address.toLowerCase()]?.symbol ?? '').toLowerCase().includes(q));
  return (
    <div className="token-search" data-testid="token-search">
      {reading && <p className="tier-b">{text('trust.reading')}</p>}
      {failed && <p className="tier-b">{text('trust.searchUnavailable')}</p>}
      {hits.length + local.length > 0 && (
        <ul className="token-hits">
          {hits.map((h) => (
            <li key={h.address} className="token-hit" data-testid="token-hit">
              <button type="button" className="token-hit-select" onClick={() => onPick(h.address)}>
                <span className="token-hit-name">
                  {h.best.symbol} · {h.best.name}{' '}
                  {h.other ? (
                    <span className="badge trust-badge" data-tier="unverified">
                      {text('trust.hitUnverified')}
                    </span>
                  ) : (
                    <span className="badge">{format('trust.hitTier', { tier: text(TIER_KEY[rankTier(h.best.rank, null)]), rank: String(h.best.rank) })}</span>
                  )}
                </span>
              </button>
              {isAddress(h.address) ? <AddressActions address={h.address} explorer={chain.blockExplorer} token full /> : <code>{h.address}</code>}
            </li>
          ))}
          {local.map((s) => (
            <li key={s.address} className="token-hit" data-testid="token-hit">
              <button type="button" className="token-hit-select" onClick={() => onPick(s.address)}>
                <span className="token-hit-name">
                  {assetName(s.address, meta)} <span className="badge">{text(s.test ? 'borrow.testBadge' : 'trust.hitUnranked')}</span>
                </span>
              </button>
              <AddressActions address={s.address} explorer={chain.blockExplorer} token full />
            </li>
          ))}
        </ul>
      )}
      {!reading && !failed && hits.length + local.length === 0 && <p className="tier-b">{format('trust.noHits', { chain: chain.name })}</p>}
    </div>
  );
}
