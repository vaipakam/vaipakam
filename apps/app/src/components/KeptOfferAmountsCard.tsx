/**
 * #3744 — the Claims page's card for offer amounts kept for the wallet's
 * offer positions, and for those of the accounts it manages. Each line says
 * how much, in which token (its contract address, and a mark when the app does
 * not list it), whose vault it goes to, and offers the collection only when a
 * simulation says it would go through. Nothing visible when nothing is kept.
 */
import { useState } from 'react';
import { Inbox } from 'lucide-react';
import { usePublicClient } from 'wagmi';
import { useQueryClient } from '@tanstack/react-query';
import type { Address, PublicClient } from 'viem';
import { copy } from '../content/copy';
import { useActiveChain } from '../chain/useActiveChain';
import { beginFlow } from '../chainOnly/walletReads';
import { useDiamondWrite } from '../contracts/diamond';
import { useTokenMeta } from '../contracts/erc20';
import {
  KEPT_LINES_STEP,
  collectArgs,
  readKeptAmount,
  useKeptOfferAmounts,
  type KeptOfferAmount,
} from '../data/keptOfferAmounts';
import { captureTxError, protocolErrorText } from '../lib/errors';
import { ShowMoreButton } from '../lib/visibleWindow';
import { CopyAddress } from './CopyAddress';
import { formatTokenAmountExact, shortAddress } from '../lib/format';

const c = copy.keptOfferAmounts;
const lineKey = (r: KeptOfferAmount) => `${r.positionTokenId}|${r.asset}|${r.tokenId}`;

function useAmountText(row: KeptOfferAmount): string {
  const meta = useTokenMeta(row.assetKind === 0 ? row.asset : undefined);
  if (row.assetKind === null) return c.unknownAsset(shortAddress(row.asset));
  if (row.assetKind !== 0) return `${row.amount} × ${shortAddress(row.asset)} #${row.tokenId}`;
  if (meta.data) return `${formatTokenAmountExact(row.amount, meta.data.decimals)} ${meta.data.symbol}`;
  return meta.isError ? copy.claims.row.amountUnreadableInline : copy.claims.row.amountLoadingInline;
}

function KeptRow({ row, onCollected }: { row: KeptOfferAmount; onCollected: (offerId: number) => void }) {
  const { address, walletChain, readChain, onSupportedChain } = useActiveChain();
  const client = usePublicClient({ chainId: walletChain?.chainId });
  const { write } = useDiamondWrite();
  const queryClient = useQueryClient();
  const what = useAmountText(row);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The amount just collected: while the read still shows the line, it has
  // not caught up, so the step stays hidden.
  const [done, setDone] = useState(false);
  const managed = address !== undefined && row.holder.toLowerCase() !== address.toLowerCase();

  async function collect() {
    const flow = beginFlow();
    if (!address || !walletChain || !client || row.assetKind === null) return;
    setBusy(true);
    setError(null);
    try {
      // The line is a cached read: the amount, the holder and the outcome
      // are asked again just before signing.
      const live = await readKeptAmount(
        { client: client as PublicClient, diamond: walletChain.diamondAddress as Address, wallet: address as Address },
        walletChain.chainId,
        row.holder,
        {
          positionTokenId: row.positionTokenId.toString(), offerId: row.offerId, assetKind: row.assetKind,
          asset: row.asset, tokenId: row.tokenId.toString(), amount: row.amount.toString(), heldSince: 0,
        },
      );
      if (live === null) throw new Error(c.gone);
      if (live.amount !== row.amount) throw new Error(c.changed);
      if (live.collect.kind === 'refused') throw new Error(live.collect.reason);
      if (live.collect.kind !== 'ready') throw new Error(c.checkFailed);
      await write(flow, 'collectOfferRefund', [...collectArgs({ ...row, assetKind: row.assetKind })]);
      setDone(true);
      onCollected(row.offerId);
    } catch (err) {
      setError(captureTxError(err, { message: protocolErrorText(err) }));
    } finally {
      setBusy(false);
      void queryClient.invalidateQueries({ queryKey: ['keptOfferAmounts'] });
    }
  }

  const note = done
    ? null
    : row.collect.kind === 'refused'
      ? c.refused(row.collect.reason)
      : row.collect.kind === 'kind-unknown'
        ? c.kindUnknown
        : row.collect.kind === 'unknown'
          ? c.checkFailed
          : null;
  return (
    <li
      className="item-row"
      style={{ alignItems: 'flex-start' }}
      data-token={row.positionTokenId.toString()}
      data-collect={done ? 'stale' : row.collect.kind}
      data-busy={busy ? 'true' : 'false'}
    >
      <span className="row-main">
        <span className="row-title" style={{ overflowWrap: 'anywhere' }}>
          {what}
          {row.listed ? null : (
            <>
              {' '}
              <span className="badge badge-warn" data-testid="kept-amount-unlisted">{c.unlisted}</span>
            </>
          )}
        </span>
        <span className="row-sub" style={{ display: 'block' }}>
          {c.token} <CopyAddress address={row.asset} explorerBase={readChain.blockExplorer} />
        </span>
        <span className="row-sub" style={{ display: 'block' }}>
          {c.from(String(row.offerId), row.positionTokenId.toString())}
        </span>
        <span className="row-sub" style={{ display: 'block', overflowWrap: 'anywhere' }}>
          {managed ? c.toManaged(row.holder) : c.toYou}
        </span>
        {note ? <span className="row-sub" style={{ display: 'block' }}>{note}</span> : null}
        {error ? (
          <span className="row-sub" role="alert" style={{ display: 'block', color: 'var(--danger)' }}>
            {error}
          </span>
        ) : null}
      </span>
      {row.collect.kind === 'ready' && !done ? (
        <button
          type="button"
          className="btn btn-primary btn-sm"
          data-testid="kept-amount-collect"
          disabled={busy || !onSupportedChain}
          onClick={() => void collect()}
        >
          {busy ? c.collecting : c.collect}
        </button>
      ) : null}
    </li>
  );
}

function KeptCard() {
  const [steps, setSteps] = useState(1);
  const kept = useKeptOfferAmounts(steps);
  const more = () => setSteps((n) => n + 1);
  // This session's collections, listed by the card so each outlives its row.
  const [collected, setCollected] = useState<readonly number[]>([]);
  const data = kept.isError ? null : kept.data;
  const state =
    data === undefined ? 'loading'
    : data === null ? 'unavailable'
    : data.rows.length === 0 && data.unread === 0 && data.notRead === 0 && !data.truncated ? 'empty'
    : 'listed';
  const marker = <span hidden data-testid="kept-offer-amounts-state" data-state={state} data-unread={data?.unread ?? 0} />;
  if (collected.length === 0 && (state === 'loading' || state === 'empty')) return marker;
  return (
    <section className="card" style={{ marginBottom: 16 }} data-testid="kept-offer-amounts">
      {marker}
      <div className="card-title">
        <Inbox aria-hidden />
        <h2 style={{ margin: 0 }}>{c.title}</h2>
      </div>
      <p className="muted">{state === 'unavailable' ? c.unavailable : c.lede}</p>
      {data?.rows.some((r) => !r.listed) ? <p className="muted">{c.unlistedNote}</p> : null}
      {data && data.rows.length > 0 ? (
        <ul className="row-list" style={{ listStyle: 'none', padding: 0 }}>
          {data.rows.map((r) => (
            <KeptRow key={lineKey(r)} row={r} onCollected={(id) => setCollected((ids) => [...ids, id])} />
          ))}
        </ul>
      ) : null}
      {data && data.unread > 0 ? <p className="muted">{c.unread(String(data.unread))}</p> : null}
      {data?.truncated ? (
        <>
          <p className="muted">{c.truncated}</p>
          <button
            type="button"
            className="btn btn-secondary"
            data-testid="kept-amounts-older"
            disabled={kept.isPlaceholderData}
            onClick={more}
          >
            {kept.isPlaceholderData ? c.checkingOlder : c.older}
          </button>
        </>
      ) : data ? (
        <ShowMoreButton
          hasMore={data.notRead > 0}
          hiddenCount={data.notRead}
          nextCount={Math.min(data.notRead, KEPT_LINES_STEP)}
          onClick={more}
        />
      ) : null}
      {collected.map((id, i) => (
        <div
          key={`${id}-${i}`}
          className="banner banner-info"
          role="status"
          style={{ marginTop: 12 }}
          data-testid="kept-amount-collected"
        >
          <span className="banner-body">{c.collected(String(id))}</span>
        </div>
      ))}
    </section>
  );
}

/** One card per wallet and network, so an outcome never shows for another. */
export function KeptOfferAmountsCard() {
  const { address, readChain } = useActiveChain();
  return <KeptCard key={`${readChain.chainId}|${address?.toLowerCase() ?? ''}`} />;
}
