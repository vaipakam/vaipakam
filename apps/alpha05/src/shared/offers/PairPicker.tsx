import { useId, useState } from 'react';
import type { SupportedChain } from '../../chain/chains';
import { useCopy, type CopyKey } from '../copy/useCopy';
import type { AcceptRole } from './model';
import { WhyLink } from '../help/WhyLink';
import { parsePasted, readOpeningClass, suggestedAssets, suggestedCollateral } from './assets';
import { useAssetStandard } from '../nft/useStandard';
import { useChainRead } from '../reads/chainRead';
import { assetName, type TokenMetaMap } from '../reads/tokens';
import { FormField } from '../ui/FormField';
import { Notice } from '../ui/Notice';
import { AssetTrustLine, TokenSearch } from './AssetTrust';

type Hex = `0x${string}`;

const OTHER = 'other';

/** The lines that name the reader's side; every other line of the picker
 *  reads the same from either side. */
const KEYS = {
  borrower: { step: 'borrow.stepPair', lending: 'borrow.pickLending', collateral: 'borrow.pickCollateral', same: 'borrow.sameAsset', lendingNft: 'borrow.lendingNft' },
  lender: { step: 'lend.stepPair', lending: 'lend.pickLending', collateral: 'lend.pickCollateral', same: 'lend.sameAsset', lendingNft: 'lend.lendingNft' },
} as const satisfies Record<AcceptRole, Record<string, CopyKey>>;

/** One leg of the pair: a suggested token, or a pasted address. */
export function AssetChoice({
  label,
  value,
  chain,
  meta,
  onChange,
  testId,
  leg,
  role,
}: {
  role: AcceptRole;
  label: string;
  value: Hex | null;
  chain: SupportedChain;
  meta: TokenMetaMap | null;
  onChange: (asset: Hex | null) => void;
  testId: string;
  /** The collateral leg also offers the test NFT collections (NFT-13) to a
   *  borrower, who can lock one; a lender's guided flow funds token
   *  collateral only. */
  leg: 'lending' | 'collateral';
}) {
  const { text, format } = useCopy();
  const id = useId();
  const suggested = leg === 'collateral' && role === 'borrower' ? suggestedCollateral(chain) : suggestedAssets(chain).map((c) => ({ ...c, nft: false }));
  // The list's own spelling of the value: an address arrives in any case
  // (a kit link carries it lower-cased, #3773), and the select matches
  // its options exactly.
  const match = value !== null ? suggested.find((c) => c.address.toLowerCase() === value.toLowerCase()) : undefined;
  const isSuggested = match !== undefined;
  const [other, setOther] = useState(value !== null && !isSuggested);
  const [pasted, setPasted] = useState(value !== null && !isSuggested ? value : '');
  // What the reader types is a search unless it starts like an address;
  // an address attempt that does not parse is refused as before.
  const addressAttempt = /^0x/i.test(pasted.trim());
  const invalid = other && addressAttempt && parsePasted(pasted) === null;
  const testToken = value !== null && suggested.some((c) => c.test && c.address.toLowerCase() === value.toLowerCase());

  return (
    <div className="asset-choice" data-testid={testId}>
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        value={other ? OTHER : (match?.address ?? value ?? '')}
        onChange={(e) => {
          const v = e.target.value;
          if (v === OTHER) {
            setOther(true);
            onChange(parsePasted(pasted));
          } else {
            setOther(false);
            onChange(v === '' ? null : (v as Hex));
          }
        }}
      >
        <option value="">{text('borrow.pickChoose')}</option>
        {suggested.map((c) => (
          <option key={c.address} value={c.address}>
            {assetName(c.address, meta)}
            {c.nft ? ` (${text('borrow.testNftBadge')})` : c.test ? ` (${text('borrow.testBadge')})` : ''}
          </option>
        ))}
        <option value={OTHER}>{text('borrow.pickOther')}</option>
      </select>
      {other && (
        <FormField label={text('borrow.searchLabel')} error={invalid ? text('borrow.pasteInvalid') : null} hint={text('borrow.searchHint')}>
          {({ id: inputId, describedBy, invalid: bad }) => (
            <input
              id={inputId}
              type="text"
              inputMode="text"
              autoComplete="off"
              spellCheck={false}
              placeholder={text('borrow.searchPlaceholder')}
              value={pasted}
              aria-describedby={describedBy}
              aria-invalid={bad}
              onChange={(e) => {
                setPasted(e.target.value);
                onChange(parsePasted(e.target.value));
              }}
            />
          )}
        </FormField>
      )}
      {other && !addressAttempt && (
        <TokenSearch
          query={pasted}
          chain={chain}
          suggested={suggested}
          meta={meta}
          onPick={(a) => {
            setPasted(a);
            onChange(parsePasted(a));
          }}
        />
      )}
      {suggested.length === 0 && <p className="tier-b">{text('borrow.pickNone')}</p>}
      {value !== null && <AssetStandardLine asset={value} meta={meta} leg={leg} role={role} />}
      {value !== null && <AssetClassLine asset={value} chain={chain} meta={meta} />}
      {value !== null && <AssetTrustLine asset={value} chain={chain} meta={meta} testToken={testToken} />}
      {value === null && !other && suggested.length > 0 && <p className="tier-b">{format('borrow.pickHint', { chain: chain.name })}</p>}
    </div>
  );
}

/** NFT-13 — the standard the asset's contract claims, said only when it is
 *  an NFT (an ERC-20 needs no line) or could not be read. */
function AssetStandardLine({ asset, meta, leg, role }: { asset: Hex; meta: TokenMetaMap | null; leg: 'lending' | 'collateral'; role: AcceptRole }) {
  const { format } = useCopy();
  const std = useAssetStandard(asset);
  const name = assetName(asset, meta);
  if (std.state === 'reading' || std.data === 'erc20') return null;
  if (std.state === 'failed' || std.data === null)
    return (
      <Notice tone="warn" tier="A">
        {format('borrow.pairStandardFailed', { asset: name })}{' '}
        <button type="button" className="link" onClick={std.refetch} disabled={std.refreshing}>{format('borrow.retryAsset', { asset: name })}</button>
      </Notice>
    );
  if (leg === 'lending' || role === 'lender')
    return (
      <Notice tone="warn" tier="A">
        {format(leg === 'lending' ? KEYS[role].lendingNft : 'lend.collateralNft', { asset: name })}
      </Notice>
    );
  return (
    <div data-asset-standard={std.data}>
      <WhyLink summaryKey={std.data === 'erc721' ? 'borrow.nft721' : 'borrow.nft1155'} detailKey="borrow.nftWhy" vars={{ asset: name }} />
    </div>
  );
}

/** OFF-03 — what the protocol says about the asset now, read live. */
function AssetClassLine({ asset, chain, meta }: { asset: Hex; chain: SupportedChain; meta: TokenMetaMap | null }) {
  const { format } = useCopy();
  const cls = useChainRead(['assetClass', chain.diamondAddress, asset.toLowerCase()], (c) => readOpeningClass(c, chain.diamondAddress, asset));
  const name = assetName(asset, meta);
  if (cls.state === 'reading') return <p className="tier-b">{format('borrow.classReading', { asset: name })}</p>;
  if (cls.state === 'failed' || cls.data === null)
    return (
      <Notice tone="warn" tier="A">
        {format('borrow.classFailed', { asset: name })}{' '}
        <button type="button" className="link" onClick={cls.refetch} disabled={cls.refreshing}>{format('borrow.retryPrice', { asset: name })}</button>
      </Notice>
    );
  const vars = { asset: name, chain: chain.name };
  if (cls.data === 'distrusted')
    return (
      <Notice tone="danger" tier="A">
        {format('borrow.classDistrusted', vars)}
      </Notice>
    );
  return (
    <div data-asset-class={cls.data}>
      <WhyLink summaryKey={cls.data === 'liquid' ? 'borrow.classLiquid' : 'borrow.classIlliquid'} detailKey="borrow.classWhy" vars={vars} />
    </div>
  );
}

/** OFF-02 — the pair the reader picks: what to borrow and what to lock,
 *  or what to lend and what collateral to accept. */
export function PairPicker({
  role,
  chain,
  meta,
  lending,
  collateral,
  onChange,
}: {
  role: AcceptRole;
  chain: SupportedChain;
  meta: TokenMetaMap | null;
  lending: Hex | null;
  collateral: Hex | null;
  onChange: (pair: { lending: Hex | null; collateral: Hex | null }) => void;
}) {
  const { text } = useCopy();
  const k = KEYS[role];
  const same = lending !== null && collateral !== null && lending.toLowerCase() === collateral.toLowerCase();
  return (
    <section className="borrow-section pair-picker" aria-labelledby="borrow-pair">
      <h2 id="borrow-pair" className="sr-only">
        {text(k.step)}
      </h2>
      <div className="pair-grid">
        <AssetChoice
          label={text(k.lending)}
          role={role}
          value={lending}
          chain={chain}
          meta={meta}
          onChange={(a) => onChange({ lending: a, collateral })}
          testId="pick-lending"
          leg="lending"
        />
        <AssetChoice
          label={text(k.collateral)}
          role={role}
          value={collateral}
          chain={chain}
          meta={meta}
          onChange={(a) => onChange({ lending, collateral: a })}
          testId="pick-collateral"
          leg="collateral"
        />
      </div>
      {same && (
        <Notice tone="danger" tier="A">
          {text(k.same)}
        </Notice>
      )}
    </section>
  );
}
