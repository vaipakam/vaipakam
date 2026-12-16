/**
 * Token selector: curated per-chain suggestions with live on-chain
 * symbols, plus a paste-an-address escape hatch. The curated-first
 * shape exists because making naive users find contract addresses
 * was a top finding of the 2026-07-02 browser audit (F-20260702-002).
 *
 * On TEST networks the list additionally offers the faucet's mock
 * ERC-20s (user directive 2026-07-06): the faucet page mints tLIQ /
 * mUSDC / mWETH / tILQ / tILQ2 precisely so people can try lending and
 * borrowing, but the pickers then made them paste those addresses
 * back by hand. Faucet rows are badged so it stays obvious they are
 * test tokens; addresses come from the same deployments bundle the
 * faucet page reads, symbols resolved live like the curated set.
 */
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { erc20Abi } from 'viem';
import { usePublicClient } from 'wagmi';
import { getCanonicalAssetsForChain } from '@vaipakam/lib';
import { getDeployment } from '@vaipakam/contracts/deployments';
import { pickerUnknownText, useTokenSecurity } from '../data/tokenSecurity';
import { RANK_SOURCES, tierStatement, useLiquidityTiers, useRankLines } from '../data/assetTrust';
import { formatDate } from '../lib/format';
import { copy } from '../content/copy';
import { useActiveChain } from '../chain/useActiveChain';
import { shortAddress } from '../lib/format';
import { isAddressLike } from '../contracts/erc20';
import { SelectMenu, type SelectMenuOption } from './SelectMenu';

interface PickerToken {
  address: `0x${string}`;
  symbol: string;
  faucet: boolean;
}

/** The testnetMocks keys that are mintable faucet ERC-20s — the same
 *  five the /faucet page offers. Feeds, pools, NFTs, and swap infra
 *  stay out of a TOKEN picker. */
const FAUCET_ERC20_KEYS = [
  'liquidToken',
  'liquidToken2',
  'mWeth',
  'illiquidToken',
  'illiquidToken2',
] as const;

/** Suggested tokens for the read chain: curated canonical assets
 *  first, then (testnets only) the faucet mocks. Symbols resolved
 *  live; tokens whose reads fail (not deployed / not ERC-20) are
 *  dropped; a faucet token that is ALSO curated dedupes to the
 *  curated row. */
function usePickerTokens(): PickerToken[] {
  const { readChain } = useActiveChain();
  const publicClient = usePublicClient({ chainId: readChain.chainId });

  const { data } = useQuery({
    queryKey: ['curatedTokens', readChain.chainId],
    enabled: Boolean(publicClient),
    staleTime: Infinity,
    queryFn: async (): Promise<PickerToken[]> => {
      const curated = getCanonicalAssetsForChain(readChain.chainId).map(
        (address) => ({ address, faucet: false }),
      );
      const mocks = readChain.testnet
        ? getDeployment(readChain.chainId)?.testnetMocks
        : undefined;
      const seen = new Set(curated.map((c) => c.address.toLowerCase()));
      const faucet = FAUCET_ERC20_KEYS.flatMap((key) => {
        const address = (mocks as Record<string, string> | undefined)?.[key];
        return address && !seen.has(address.toLowerCase())
          ? [{ address, faucet: true }]
          : [];
      });
      const rows = await Promise.all(
        [...curated, ...faucet].map(async ({ address, faucet: isFaucet }) => {
          try {
            const symbol = await publicClient!.readContract({
              address: address as `0x${string}`,
              abi: erc20Abi,
              functionName: 'symbol',
            });
            return {
              address: address as `0x${string}`,
              symbol,
              faucet: isFaucet,
            };
          } catch {
            return null;
          }
        }),
      );
      return rows.filter((r): r is PickerToken => r !== null);
    },
  });

  return data ?? [];
}

const CUSTOM = '__custom__';

export function AssetPicker({
  id,
  label,
  hint,
  value,
  onChange,
  searchable = false,
}: {
  id: string;
  label: string;
  hint?: string;
  /** Current token address ('' = none picked). */
  value: string;
  onChange: (address: string) => void;
  searchable?: boolean;
}) {
  const tokens = usePickerTokens();
  const [search, setSearch] = useState('');
  const { readChain } = useActiveChain();
  // Case-insensitive match, but the menu needs the option's EXACT
  // casing — a lowercased address set programmatically (deep links)
  // must still light up the right suggested option.
  const curatedMatch = useMemo(
    () => tokens.find((t) => t.address.toLowerCase() === value.toLowerCase()),
    [tokens, value],
  );
  const [customOpen, setCustomOpen] = useState(false);
  const showCustom = customOpen || (value !== '' && curatedMatch === undefined);
  // #1036 — screen NON-curated pasted addresses through GoPlus. The
  // picker WARNS at entry; the flows' gates enforce blocking, because
  // a malicious offer can also arrive from the contract path where no
  // picker was ever involved.
  const security = useTokenSecurity(
    readChain.chainId,
    showCustom && isAddressLike(value) ? value : undefined,
  );
  // #4077 — beside the security verdict, the platform's own liquidity tier
  // (read on chain, depends on nobody), then any outside rank the keeper
  // has stored for a switched-on source. The browser calls no market-data
  // provider itself.
  const pasted = showCustom && isAddressLike(value) ? value : undefined;
  const tiers = useLiquidityTiers(pasted);
  const ranks = useRankLines(pasted);

  const menuOptions = useMemo<SelectMenuOption[]>(
    () => [
      ...tokens.map((t) => ({
        value: t.address as string,
        label: t.symbol,
        sub: shortAddress(t.address),
        controlLabel: `${t.symbol} (${shortAddress(t.address)})`,
        ...(t.faucet
          ? { badge: { text: copy.assetPicker.faucetBadge, tone: 'info' as const } }
          : {}),
      })),
      { value: CUSTOM, label: copy.assetPicker.pasteOption },
    ],
    [tokens],
  );

  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {searchable ? (
        <input className="input" type="search" aria-label={copy.marketplace.tokenSearch}
          placeholder={copy.marketplace.tokenSearch} value={search}
          onChange={(event) => setSearch(event.target.value)} />
      ) : null}
      <SelectMenu
        id={id}
        placeholder={copy.assetPicker.placeholder}
        options={searchable && search.trim()
          ? menuOptions.filter((option) =>
              option.value === CUSTOM || option.value === curatedMatch?.address ||
              (option.label + ' ' + option.value).toLowerCase().includes(search.trim().toLowerCase()))
          : menuOptions}
        value={showCustom ? CUSTOM : (curatedMatch?.address ?? value)}
        onChange={(next) => {
          if (next === CUSTOM) {
            setCustomOpen(true);
            onChange('');
          } else {
            setCustomOpen(false);
            onChange(next);
          }
        }}
      />
      {showCustom ? (
        <input
          aria-label={copy.assetPicker.contractAddressAria(label)}
          className={`input ${value !== '' && !isAddressLike(value) ? 'input-invalid' : ''}`}
          placeholder="0x…"
          value={value}
          onChange={(e) => onChange(e.target.value.trim())}
          spellCheck={false}
          autoComplete="off"
        />
      ) : null}
      {/* UX-017 — a bad/half-typed paste got only a red border and
          silence; say WHAT's expected instead of signalling by colour
          alone. */}
      {showCustom && value !== '' && !isAddressLike(value) ? (
        <span className="field-hint" style={{ color: 'var(--danger)' }}>
          {copy.assetPicker.invalidAddress}
        </span>
      ) : null}
      {showCustom && isAddressLike(value) && security.data ? (
        security.data.kind === 'block' ? (
          <span className="field-hint" style={{ color: 'var(--danger)' }}>
            {copy.tokenSecurity.pickerBlock(security.data.reasons.join('; '))}
          </span>
        ) : security.data.kind === 'warn' ? (
          <span className="field-hint" style={{ color: 'var(--danger)' }}>
            {copy.tokenSecurity.pickerWarn(security.data.reasons.join('; '))}
          </span>
        ) : security.data.kind === 'unsupported' ? (
          <span className="field-hint">{copy.tokenSecurity.pickerUnsupported}</span>
        ) : null
      ) : showCustom && isAddressLike(value) && security.isError ? (
        <span className="field-hint">{pickerUnknownText()}</span>
      ) : null}
      {/* The error first: a failed refetch keeps the last tier in `data`,
          and showing it would present an old reading as the current one. */}
      {pasted !== undefined && tiers.isError ? (
        <span className="field-hint">{copy.tokenSecurity.tierUnread}</span>
      ) : pasted !== undefined && tiers.data ? (
        <TierHint statement={tierStatement(tiers.data)} />
      ) : null}
      {pasted !== undefined
        ? (ranks.data ?? []).map((r) => (
            <span key={r.source} className="field-hint" data-testid={`asset-rank-${r.source}`}>
              {copy.tokenSecurity.rankLine(String(r.rank), RANK_SOURCES[r.source], formatDate(r.listedAt))}
            </span>
          ))
        : null}
      {hint ? <span className="field-hint">{hint}</span> : null}
    </div>
  );
}

/** The tier line, and why a lower tier applies when the confidence check
 *  holds it below what the pools measure. */
function TierHint({ statement }: { statement: ReturnType<typeof tierStatement> }) {
  if (statement.kind === 'tierZero') {
    return (
      <span className="field-hint" data-testid="asset-tier">
        {copy.tokenSecurity.tierIlliquid} {copy.tokenSecurity.tierConfidenceHelp}
      </span>
    );
  }
  return (
    <span className="field-hint" data-testid="asset-tier">
      {copy.tokenSecurity.tierLine(String(statement.tier))}
      {statement.heldBy
        ? ` ${copy.tokenSecurity.tierHeld(String(statement.heldBy.measured), String(statement.heldBy.confirmed))}`
        : null}
      {` ${copy.tokenSecurity.tierConfidenceHelp}`}
    </span>
  );
}
