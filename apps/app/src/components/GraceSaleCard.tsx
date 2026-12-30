/**
 * #3334 — the loan page's grace-period sale card (ERC-20 collateral and
 * lending asset).
 *
 * Shows, for anyone looking at an active loan the grace sale covers:
 *  - the order now open, if any: who posted it, the collateral offered, its
 *    price now and how it moves, its end, a named buyer, and whether buyers
 *    are shown it ("yes" only when the order relay acknowledged it; no
 *    record reads "unknown", never as listed);
 *  - for the borrower position's holder: cancel their own order, opt the loan
 *    out of (or back into) the order by anyone, and post their own order;
 *  - for anyone, inside the grace period: the order anyone may post, with the
 *    route the network reads now, the collateral it would offer, and its
 *    start and end price, all from `planGraceSaleByAnyone`.
 *
 * Every figure is read from the chain; the card adds no rule of its own and
 * gives no advice on whether to post.
 */
import { useState } from 'react';
import { Tag } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import { isAddress, zeroAddress, type Address, type PublicClient } from 'viem';
import type { ReceiptData } from './ReviewReceipt';
import { freshGraceOrderFields } from '@vaipakam/lib/graceSaleOrder';
import { copy } from '../content/copy';
import { ConfirmReceipt } from './ConfirmReceipt';
import { useActiveChain } from '../chain/useActiveChain';
import { useNowSec } from '../hooks/useNowSec';
import { useDiamondWrite } from '../contracts/diamond';
import { captureTxError } from '../lib/errors';
import { formatDateTime, formatTokenAmount, formatTokenAmountExact, parseExactUnits, shortAddress } from '../lib/format';
import { freshData } from '../lib/freshData';
import {
  ROUTE_NOT_READ,
  graceRelayBlock,
  graceOrderExpired,
  gracePostingOpen,
  readGraceExtension,
  graceOrderSending,
  useAnyonePlan,
  useGraceRelay,
  useGraceRelayPosture,
  useGraceSale,
  type GraceFillBlock,
  type GraceOrderSending,
  type GraceRelayBlock,
  type GraceSaleOrder,
  DEFAULT_ROUTE,
} from '../data/graceSale';
import { beginFlow, type ReadGeneration } from '../chainOnly/walletReads';

type Meta = { decimals: number; symbol: string } | undefined;
type Confirm = 'cancel' | 'opt' | 'own' | 'anyone' | null;

function amt(raw: bigint, meta: Meta): string {
  return meta ? `${formatTokenAmount(raw, meta.decimals)} ${meta.symbol}` : '…';
}
function exact(raw: bigint, meta: Meta): string {
  return meta ? `${formatTokenAmountExact(raw, meta.decimals)} ${meta.symbol}` : '…';
}

/** A `datetime-local` value as unix seconds, or null. */
export function localDateTimeToSeconds(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

/** The holder's own order as typed, checked against the window; null fields
 *  name what is wrong. */
export function checkOwnOrder(input: {
  lot: string;
  start: string;
  min: string;
  end: string;
  buyer: string;
  collateralDecimals: number;
  principalDecimals: number;
  pledged: bigint;
  graceEnd: number;
  now: number;
}): {
  lot: bigint | null;
  start: bigint | null;
  min: bigint | null;
  end: number | null;
  buyer: Address | null | 'invalid';
} {
  const lotP = parseExactUnits(input.lot, input.collateralDecimals);
  const lot = typeof lotP === 'bigint' && lotP > 0n && lotP <= input.pledged ? lotP : null;
  const s = parseExactUnits(input.start, input.principalDecimals);
  const m = parseExactUnits(input.min, input.principalDecimals);
  const pricesOk = typeof s === 'bigint' && typeof m === 'bigint' && s > 0n && m <= s;
  const end = localDateTimeToSeconds(input.end);
  const endOk = end !== null && end > input.now && end < input.graceEnd ? end : null;
  const b = input.buyer.trim();
  // The contract reads the zero address as "anyone may buy", so a typed one is
  // no buyer: only an empty field opens the order to everyone.
  const buyer: Address | null | 'invalid' =
    b === '' ? null : isAddress(b) && b.toLowerCase() !== zeroAddress ? (b as Address) : 'invalid';
  return {
    lot,
    start: pricesOk ? (s as bigint) : null,
    min: pricesOk ? (m as bigint) : null,
    end: endOk,
    buyer,
  };
}

/** What the holder typed, and for which loan. */
export interface OwnOrderForm {
  chainId: number;
  loanId: number;
  lot: string;
  start: string;
  min: string;
  end: string;
  buyer: string;
}

/** Whether the form still says what was reviewed. Any edit after the review,
 *  or another loan, needs a new review before the order can be posted. */
export function reviewStands(reviewed: OwnOrderForm | null, form: OwnOrderForm): boolean {
  return reviewed !== null && (Object.keys(form) as (keyof OwnOrderForm)[]).every((k) => reviewed[k] === form[k]);
}

/** The review of the holder's own order: both prices, who may buy (the whole
 *  address, or anyone), the collateral and the end. */
export function ownOrderReceipt(
  o: { lot: bigint; start: bigint; min: bigint; end: number; buyer: Address | null },
  principalMeta: Meta,
  collateralMeta: Meta,
): ReceiptData {
  const r = copy.graceSale.postReceipt;
  const end = formatDateTime(o.end);
  const start = exact(o.start, principalMeta);
  const min = exact(o.min, principalMeta);
  return {
    youReceive: o.buyer === null ? r.youReceiveAnyone(end, start, min) : r.youReceiveNamed(o.buyer, end, start, min),
    youLock: r.youLock(exact(o.lot, collateralMeta), formatDateTime(o.end)),
    youMayOwe: r.youMayOwe,
    youCanLose: `${r.youCanLose} ${copy.graceSale.atDefault}`,
    fees: r.fees,
    whenThisEnds: r.whenThisEnds(end),
  };
}

/** Who reviews the order anyone may post: the borrower position's holder,
 *  whose collateral it offers, another wallet, or one whose holding could not
 *  be read. */
export type AnyoneViewer = 'holder' | 'other' | 'unknown';

/** The review of the order anyone may post, by who reviews it. Only a wallet
 *  known not to hold the borrower position is told that nothing of its own is
 *  offered. */
export function anyoneOrderReceipt(
  viewer: AnyoneViewer,
  plan: { lot: bigint; startPrice: bigint },
  deadline: number,
  principalMeta: Meta,
  collateralMeta: Meta,
): ReceiptData {
  const g = copy.graceSale;
  if (viewer === 'other') return g.anyoneReceipt;
  const lot = exact(plan.lot, collateralMeta);
  const price = `${plan.startPrice > 0n ? g.planStart(exact(plan.startPrice, principalMeta)) : g.planStartFloor} ${g.planEnd(formatDateTime(deadline))}`;
  const r = viewer === 'holder' ? g.anyoneReceiptHolder : g.anyoneReceiptUnknown;
  return {
    youReceive: r.youReceive,
    youLock: r.youLock(lot),
    youMayOwe: g.anyoneReceipt.youMayOwe,
    youCanLose: `${r.youCanLose} ${price} ${g.atDefault}`,
    fees: g.postReceipt.fees,
    whenThisEnds: viewer === 'holder' ? g.anyoneReceiptHolder.whenThisEnds : g.anyoneReceipt.whenThisEnds,
  };
}

function routeWord(route: number): string {
  if (route === DEFAULT_ROUTE.Sale) return copy.graceSale.routeSale;
  // After an unsold last sale the collateral moves whole too, as it is.
  if (route === DEFAULT_ROUTE.InKind || route === DEFAULT_ROUTE.LastResort)
    return copy.graceSale.routeInKind;
  return copy.graceSale.routeOther(String(route));
}

function sizingWord(sizing: number): string {
  if (sizing === 1) return copy.graceSale.sizingSizedToNeed;
  if (sizing === 2) return copy.graceSale.sizingWholeLotFalling;
  return copy.graceSale.sizingWholeLotAtFloor;
}

export function GraceSaleCard({
  loanId,
  active,
  erc20Pair,
  holdsBorrower,
  ownershipKnown,
  collateralAmount,
  principalMeta,
  collateralMeta,
  assertCollateralToken,
  busy,
  setBusy,
}: {
  loanId: number;
  active: boolean;
  /** ERC-20 collateral and ERC-20 lending asset: the only loans it covers. */
  erc20Pair: boolean;
  holdsBorrower: boolean;
  ownershipKnown: boolean;
  /** The collateral pledged now, in the token's base units. */
  collateralAmount: bigint;
  principalMeta: Meta;
  collateralMeta: Meta;
  /** Refuses when the loan no longer holds the token the lot was typed for. */
  assertCollateralToken: () => Promise<void>;
  busy: boolean;
  setBusy: (b: boolean) => void;
}) {
  const shown = active && erc20Pair;
  const state = useGraceSale(loanId, shown);
  // A read whose latest fetch failed is unknown, never the last answer
  // held in the cache (#2389 r8): the card shows the read failure instead.
  const g = freshData(state);
  const relay = useGraceRelay(loanId, shown && Boolean(g?.order));
  const relayRow = freshData(relay);
  // Asked before an order is posted too: a service that will not send it to
  // buyers is stated before anyone signs.
  const posture = useGraceRelayPosture(shown && Boolean(g && (g.order || (g.enabled && g.allowed))));
  const { readChain, address } = useActiveChain();
  const client = usePublicClient({ chainId: readChain.chainId });
  const queryClient = useQueryClient();
  const { write, ready } = useDiamondWrite();
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [reviewed, setReviewed] = useState<OwnOrderForm | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [lot, setLot] = useState('');
  const [start, setStart] = useState('');
  const [min, setMin] = useState('');
  const [end, setEnd] = useState('');
  const [buyer, setBuyer] = useState('');

  const now = useNowSec();
  const order = g?.order ?? null;
  const inGrace = g ? gracePostingOpen(g.dueAt, g.graceEnd, now) : false;
  const anyoneOpen = Boolean(g && g.enabled && g.allowed && !g.optedOut && !order && inGrace);
  const plan = useAnyonePlan(loanId, g?.anyoneDeadline ?? 0, shown && anyoneOpen);

  if (!shown) return null;
  if (state.isError) {
    return (
      <section className="card" data-testid="grace-sale-card">
        <div className="card-title">
          <Tag aria-hidden />
          <h3 style={{ margin: 0 }}>{copy.graceSale.title}</h3>
        </div>
        <p className="muted">{copy.graceSale.readFailed}</p>
      </section>
    );
  }
  if (!g || !g.supported) return null;

  const own = holdsBorrower && ownershipKnown;
  const ownWait =
    g.holderOpensAt === 'locked'
      ? copy.graceSale.ownLocked
      : g.holderOpensAt > now
        ? copy.graceSale.ownOpensAt(formatDateTime(g.holderOpensAt))
        : null;
  const pDec = principalMeta?.decimals;
  const cDec = collateralMeta?.decimals;
  const typed =
    pDec !== undefined && cDec !== undefined
      ? checkOwnOrder({
          lot, start, min, end, buyer,
          collateralDecimals: cDec, principalDecimals: pDec,
          pledged: collateralAmount, graceEnd: g.graceEnd, now,
        })
      : null;
  const ownReady =
    ownWait === null && typed !== null && typed.lot !== null && typed.start !== null && typed.end !== null && typed.buyer !== 'invalid';
  const form: OwnOrderForm = { chainId: readChain.chainId, loanId, lot, start, min, end, buyer };
  const confirmingOwn = confirm === 'own' && reviewStands(reviewed, form);

  async function run(fn: (flow: ReadGeneration) => Promise<void>, message: string) {
    const flow = beginFlow();
    setError(null);
    setDone(null);
    setBusy(true);
    try {
      await fn(flow);
      setConfirm(null);
      setDone(message);
      void queryClient.invalidateQueries({ queryKey: ['graceSale'] });
      void queryClient.invalidateQueries({ queryKey: ['graceRelay'] });
    } catch (err) {
      setError(captureTxError(err));
    } finally {
      setBusy(false);
    }
  }

  const extension = () => readGraceExtension(client as PublicClient, readChain.diamondAddress as Address);

  const postOwn = () => {
    // A form edited or no longer valid since its review sends nothing and
    // reports nothing as posted: it returns to the form.
    if (!ownReady || !confirmingOwn) {
      setConfirm(null);
      return;
    }
    return run(async (flow) => {
      if (!typed || typed.lot === null || typed.start === null || typed.min === null || typed.end === null || typed.buyer === 'invalid') {
        throw new Error(copy.graceSale.formChanged);
      }
      await assertCollateralToken();
      const ext = await extension();
      const namedTaker = typed.buyer;
      const f = freshGraceOrderFields({ deadline: BigInt(typed.end), namedTaker, extension: ext });
      await write(flow, 'postGraceSale', [
        BigInt(loanId),
        {
          lot: typed.lot,
          startPrice: typed.start,
          minPrice: typed.min,
          deadline: BigInt(typed.end),
          namedTaker: namedTaker ?? '0x0000000000000000000000000000000000000000',
          salt: f.salt,
          makerTraits: f.makerTraits,
          extension: ext,
        },
      ]);
    }, copy.graceSale.posted);
  };

  const postAnyone = () =>
    run(async (flow) => {
      // The card's clock ticks slowly: ask again with the time of the press.
      if (!gracePostingOpen(g.dueAt, g.graceEnd, Math.floor(Date.now() / 1000))) {
        throw new Error(copy.graceSale.anyoneNotOpen);
      }
      const ext = await extension();
      const f = freshGraceOrderFields({ deadline: BigInt(g.anyoneDeadline), namedTaker: null, extension: ext });
      await write(flow, 'postGraceSaleByAnyone', [BigInt(loanId), f.salt, f.makerTraits, ext]);
    }, copy.graceSale.posted);

  const cancel = () => run(async (flow) => void (await write(flow, 'cancelGraceSale', [BigInt(loanId)])), copy.graceSale.cancelled);
  const toggleOpt = () =>
    run(
      async (flow) => void (await write(flow, g.optedOut ? 'clearAutoListOptOut' : 'optOutOfAutoList', [BigInt(loanId)])),
      copy.graceSale.optChanged,
    );

  const relayLine = relayBlockLine(graceRelayBlock(freshData(posture), readChain.chainId));

  return (
    <section className="card" data-testid="grace-sale-card">
      <div className="card-title">
        <Tag aria-hidden />
        <h3 style={{ margin: 0 }}>{copy.graceSale.title}</h3>
      </div>
      <p className="muted">{copy.graceSale.intro}</p>
      <p className="muted" data-testid="grace-sale-not-sold">
        {g.enabled && g.allowed ? `${copy.graceSale.notSold} ` : ''}
        {copy.graceSale.atDefault}
      </p>
      {!g.enabled ? <p className="muted">{copy.graceSale.off}</p> : null}
      {!g.allowed ? <p className="muted">{copy.graceSale.notAllowed}</p> : null}
      <p className="field-hint">
        {copy.graceSale.windowLine(formatDateTime(g.dueAt), formatDateTime(g.graceEnd))}{' '}
        {copy.graceSale.floorLine(amt(g.floorNow, principalMeta))}
      </p>

      {error ? (
        <div className="banner banner-danger" role="alert" style={{ marginBottom: 12 }}>
          {error}
        </div>
      ) : null}
      {done ? <p className="muted" role="status">{done}</p> : null}

      {order ? (
        <LiveOrder
          order={order}
          mine={own}
          poster={relayRow?.orderHash?.toLowerCase() === order.orderHash.toLowerCase() ? relayRow.poster : null}
          viewer={address ?? null}
          sending={graceOrderSending(relayRow, order.orderHash, freshData(posture), readChain.chainId)}
          now={now}
          principalMeta={principalMeta}
          collateralMeta={collateralMeta}
        />
      ) : null}

      {order && own ? (
        confirm !== 'cancel' ? (
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy || !ready}
            onClick={() => setConfirm('cancel')} data-testid="grace-sale-cancel">
            {copy.graceSale.cancelAction}
          </button>
        ) : (
          <ConfirmReceipt busy={busy} confirmLabel={copy.graceSale.confirmCancel} disabled={!ready}
            onBack={() => setConfirm(null)} onConfirm={() => void cancel()} data={copy.graceSale.cancelReceipt} />
        )
      ) : null}

      {own && g.enabled && g.allowed ? (
        <div style={{ marginTop: 12 }}>
          <p className="muted">{g.optedOut ? copy.graceSale.optedOutLine : copy.graceSale.optedInLine}</p>
          {confirm !== 'opt' ? (
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy || !ready}
              onClick={() => setConfirm('opt')} data-testid="grace-sale-opt">
              {g.optedOut ? copy.graceSale.optInAction : copy.graceSale.optOutAction}
            </button>
          ) : (
            <ConfirmReceipt busy={busy} disabled={!ready}
              confirmLabel={g.optedOut ? copy.graceSale.confirmOptIn : copy.graceSale.confirmOptOut}
              onBack={() => setConfirm(null)} onConfirm={() => void toggleOpt()} data={copy.graceSale.optReceipt} />
          )}
        </div>
      ) : null}

      {own && g.enabled && g.allowed && !order && now < g.graceEnd ? (
        <div style={{ marginTop: 16 }} data-testid="grace-sale-own">
          <h4 style={{ margin: '0 0 4px' }}>{copy.graceSale.ownTitle}</h4>
          <p className="muted">{copy.graceSale.ownIntro}</p>
          {ownWait ? <p className="muted" data-testid="grace-sale-own-waits">{ownWait}</p> : null}
          {relayLine ? <p className="muted" data-testid="grace-sale-own-relay">{relayLine}</p> : null}
          <label className="field">
            <span>{copy.graceSale.lotInput}</span>
            <input className="input" inputMode="decimal" value={lot} onChange={(e) => setLot(e.target.value)} />
            <span className="field-hint">{copy.graceSale.pledgedHint(exact(collateralAmount, collateralMeta))}</span>
          </label>
          <label className="field">
            <span>{copy.graceSale.startInput}</span>
            <input className="input" inputMode="decimal" value={start} onChange={(e) => setStart(e.target.value)} />
          </label>
          <label className="field">
            <span>{copy.graceSale.minInput}</span>
            <input className="input" inputMode="decimal" value={min} onChange={(e) => setMin(e.target.value)} />
          </label>
          <label className="field">
            <span>{copy.graceSale.endInput}</span>
            <input className="input" type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} />
          </label>
          <label className="field">
            <span>{copy.graceSale.buyerInput}</span>
            <input className="input" value={buyer} onChange={(e) => setBuyer(e.target.value)} placeholder="0x…" />
            <span className="field-hint">{copy.graceSale.buyerHint}</span>
          </label>
          {typed && lot !== '' && typed.lot === null ? <p className="field-error">{copy.graceSale.lotInvalid}</p> : null}
          {typed && (start !== '' || min !== '') && typed.start === null ? <p className="field-error">{copy.graceSale.pricesInvalid}</p> : null}
          {typed && end !== '' && typed.end === null ? <p className="field-error">{copy.graceSale.endInvalid}</p> : null}
          {typed && typed.buyer === 'invalid' ? <p className="field-error">{copy.graceSale.buyerInvalid}</p> : null}
          {!confirmingOwn ? (
            <button type="button" className="btn btn-primary btn-sm" disabled={busy || !ready || !ownReady}
              onClick={() => {
                setReviewed(form);
                setConfirm('own');
              }}
              data-testid="grace-sale-own-review">
              {copy.graceSale.postAction}
            </button>
          ) : ownReady && typed && typed.lot !== null && typed.start !== null && typed.min !== null && typed.end !== null && typed.buyer !== 'invalid' ? (
            <ConfirmReceipt busy={busy} disabled={!ready || !ownReady} confirmLabel={copy.graceSale.confirmPost}
              onBack={() => setConfirm(null)} onConfirm={() => void postOwn()}
              data={ownOrderReceipt(
                { lot: typed.lot, start: typed.start, min: typed.min, end: typed.end, buyer: typed.buyer },
                principalMeta,
                collateralMeta,
              )} />
          ) : null}
        </div>
      ) : null}

      {g.enabled && g.allowed && !order ? (
        <div style={{ marginTop: 16 }} data-testid="grace-sale-anyone">
          <h4 style={{ margin: '0 0 4px' }}>{copy.graceSale.anyoneTitle}</h4>
          <p className="muted">{copy.graceSale.anyoneIntro}</p>
          {g.optedOut ? (
            <p className="muted">{copy.graceSale.anyoneOptedOut}</p>
          ) : !inGrace ? (
            <p className="muted">{copy.graceSale.anyoneNotYet(formatDateTime(g.dueAt))}</p>
          ) : plan.isPending ? (
            <p className="muted">{copy.graceSale.planChecking}</p>
          ) : plan.isError ? (
            <p className="muted" data-testid="grace-sale-plan-refused">
              {copy.graceSale.planRefused(captureTxError(plan.error))}
            </p>
          ) : plan.data ? (
            <>
              <p className="muted">
                {copy.graceSale.planRoute} {routeWord(plan.data.route)}
              </p>
              <p className="muted">
                {copy.graceSale.planLot(exact(plan.data.lot, collateralMeta), sizingWord(plan.data.sizing))}
              </p>
              <p className="muted">
                {plan.data.startPrice > 0n
                  ? copy.graceSale.planStart(exact(plan.data.startPrice, principalMeta))
                  : copy.graceSale.planStartFloor}{' '}
                {copy.graceSale.planEnd(formatDateTime(g.anyoneDeadline))}
              </p>
              {relayLine ? <p className="muted" data-testid="grace-sale-anyone-relay">{relayLine}</p> : null}
              {address ? (
                confirm !== 'anyone' ? (
                  <button type="button" className="btn btn-secondary btn-sm" disabled={busy || !ready}
                    onClick={() => setConfirm('anyone')} data-testid="grace-sale-anyone-review">
                    {copy.graceSale.anyoneAction}
                  </button>
                ) : (
                  <ConfirmReceipt busy={busy} disabled={!ready} confirmLabel={copy.graceSale.confirmAnyone}
                    onBack={() => setConfirm(null)} onConfirm={() => void postAnyone()}
                    data={anyoneOrderReceipt(
                      !ownershipKnown ? 'unknown' : holdsBorrower ? 'holder' : 'other',
                      plan.data, g.anyoneDeadline, principalMeta, collateralMeta,
                    )} />
                )
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

/** The line for each check that stops a fill: one per block, so a new block
 *  cannot be added without its reason. */
export function fillBlockLine(block: GraceFillBlock): string {
  switch (block) {
    case 'moved':
      return copy.graceSale.movedLine;
    case 'routeSale':
      return copy.graceSale.pausedRouteSale;
    case 'outage':
      return copy.graceSale.pausedOutage;
    case 'locked':
      return copy.graceSale.pausedLocked;
    case 'priceWaits':
      return copy.graceSale.pausedPriceWaits;
  }
}

/** Why this service may not send orders to the order relay; null when nothing
 *  stops it. */
export function relayBlockLine(block: GraceRelayBlock): string | null {
  switch (block) {
    case null:
      return null;
    case 'network_not_served':
      return copy.graceSale.relayNotServed;
    case 'not_set_up_here':
      return copy.graceSale.relayNotSetUp;
    case 'retry_off':
      return copy.graceSale.relayRetryOff;
    case 'unknown':
      return copy.graceSale.relayPostureUnknown;
  }
}

export function LiveOrder({
  order,
  mine,
  poster,
  viewer,
  sending,
  now,
  principalMeta,
  collateralMeta,
}: {
  order: GraceSaleOrder;
  mine: boolean;
  poster: string | null;
  viewer: string | null;
  sending: GraceOrderSending;
  /** Now, in seconds. */
  now: number;
  principalMeta: Meta;
  collateralMeta: Meta;
}) {
  const byYou = viewer !== null && poster !== null && poster.toLowerCase() === viewer.toLowerCase();
  const who = order.byAnyone
    ? byYou
      ? copy.graceSale.postedByYou
      : copy.graceSale.postedByAnyone
    : mine || byYou
      ? copy.graceSale.postedByYou
      : copy.graceSale.postedByHolder;
  const shownText =
    sending.shown === 'yes'
      ? copy.graceSale.shownYes
      : sending.shown === 'notYet'
        ? copy.graceSale.shownNotYet
        : sending.shown === 'failed'
          ? copy.graceSale.shownFailed(sending.lastError ?? '—')
          : copy.graceSale.shownUnknown;
  const nextText = sending.retried ? copy.graceSale.shownRetried : relayBlockLine(sending.block);
  const atFloor = order.startPrice === 0n;
  // What the recorded order means for a repayment or a cure
  // (`LibLiveOrder.givesWay`): the holder's own order holds them back until
  // its end time, whether or not a buyer can fill it; after that, or for an
  // order by anyone, the repayment itself takes the order down.
  const cureLine = (
    <p className="muted" data-testid="grace-sale-cure">
      {order.byAnyone || order.endTime <= now ? copy.graceSale.clearedByRepay : copy.graceSale.repayHeld}
    </p>
  );
  // The commit outlives its end time until someone takes it down, so the
  // contract still reads it live; past the end, or with the position moved,
  // no buyer can ever fill it.
  const expired = graceOrderExpired(order.endTime, now);
  if (expired || order.fill.blocks.includes('moved')) {
    return (
      <div data-testid="grace-sale-expired" style={{ marginBottom: 12 }}>
        <h4 style={{ margin: '0 0 4px' }}>{copy.graceSale.expiredTitle}</h4>
        <p className="muted">{who}</p>
        <p className="muted">{copy.graceSale.lotLine(exact(order.lot, collateralMeta))}</p>
        <p className="muted">
          {expired ? copy.graceSale.expiredLine(formatDateTime(order.endTime)) : copy.graceSale.movedLine}
        </p>
        {cureLine}
      </div>
    );
  }
  const paused = order.fill.blocks.length > 0;
  return (
    <div data-testid="grace-sale-live" style={{ marginBottom: 12 }}>
      <h4 style={{ margin: '0 0 4px' }}>{paused ? copy.graceSale.pausedTitle : copy.graceSale.liveTitle}</h4>
      <p className="muted">{who}</p>
      {order.fill.blocks.map((b) => (
        <p key={b} className="muted" data-testid="grace-sale-paused">{fillBlockLine(b)}</p>
      ))}
      {order.fill.unknownChecks.length > 0 ? <p className="muted">{copy.graceSale.fillUnknown}</p> : null}
      <p className="muted">{copy.graceSale.lotLine(exact(order.lot, collateralMeta))}</p>
      <p className="muted">
        {order.fill.blocks.includes('priceWaits')
          ? copy.graceSale.priceWaitsLine
          : atFloor
          ? copy.graceSale.priceFloorLine(amt(order.priceNow, principalMeta))
          : copy.graceSale.priceNowLine(
              amt(order.priceNow, principalMeta),
              amt(order.startPrice, principalMeta),
              order.route === ROUTE_NOT_READ ? amt(order.minPrice, principalMeta) : copy.graceSale.leastAtEnd,
            )}
      </p>
      <p className="muted">{copy.graceSale.endsLine(formatDateTime(order.endTime))}</p>
      {order.namedTaker ? (
        <p className="muted">{copy.graceSale.namedBuyerLine(shortAddress(order.namedTaker))}</p>
      ) : paused ? null : (
        <p className="muted">{copy.graceSale.anyBuyerLine}</p>
      )}
      {order.namedTakerRefused ? <p className="muted">{copy.graceSale.namedBuyerRefused}</p> : null}
      {cureLine}
      <p className="muted" data-testid="grace-sale-shown">
        {copy.graceSale.shownLabel} {shownText}
      </p>
      {nextText ? <p className="muted" data-testid="grace-sale-relay-block">{nextText}</p> : null}
    </div>
  );
}
