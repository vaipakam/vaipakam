/**
 * #3640 — a loan that waits for a price, and the last sale of its collateral.
 *
 * Shown to anyone who opens the page of such a loan: while an asset's price
 * source gives no price, a loan opened with one can't be closed out, and it can
 * still be repaid. Once the source counts as ended, anyone may start the sale of
 * the whole collateral, and anyone may buy at it; the price falls until it is
 * exactly what the loan owes.
 *
 * Every figure is the contract's own read at one block (`data/lastSale.ts`). A
 * purchase is stated as what it is: the buyer pays from their wallet, receives
 * the collateral in their wallet, and the card names no worth, because one of
 * the assets has no price. The confirm reads the sale again and sends only when
 * the same collateral is still on sale at no more than was reviewed; the least
 * to receive is every asset's full amount.
 */
import { useState } from 'react';
import { usePublicClient, useWalletClient } from 'wagmi';
import { useQueryClient } from '@tanstack/react-query';
import { parseEventLogs, type Address, type Log, type PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { copy } from '../content/copy';
import { useActiveChain } from '../chain/useActiveChain';
import { beginFlow } from '../chainOnly/walletReads';
import { useDiamondWrite, useTermsBlockNonExitWrites } from '../contracts/diamond';
import { type ApprovalFlow, withApprovals } from '../contracts/approvalFlow';
import { ensureAllowance, type TokenMeta, useTokenMetas } from '../contracts/erc20';
import { assertErc20BalanceLive } from '../contracts/preflights';
import { refusalText } from '../contracts/useBasketAcceptTerms';
import { assertRecipientNotBarredLive } from '../data/sanctions';
import { priceSteps, readLastSale, sameLot, useLastSale, type LastSale } from '../data/lastSale';
import { useReviewConsent } from '../hooks/useReviewConsent';
import { captureTxError } from '../lib/errors';
import { formatDateTime, formatExactSpan, formatTokenAmountExact, shortAddress } from '../lib/format';
import { ConfirmReceipt } from './ConfirmReceipt';
import { ConsentLabel } from './ConsentLabel';
import { ConsentWithdrawnNote } from './ConsentWithdrawnNote';
import { TokenCheckNote, useTokenCheckNotes } from './TokenCheckNote';

const c = copy.lastSale;
const when = (t: bigint): string => formatDateTime(Number(t));

type MetaOf = (asset: Address) => TokenMeta | undefined;

/** An amount with its token's name, or in raw units when the token's own
 *  decimals can't be read: never a guess. */
export function amountOf(metaOf: MetaOf, asset: Address, raw: bigint): string {
  const meta = metaOf(asset);
  return meta ? `${formatTokenAmountExact(raw, meta.decimals)} ${meta.symbol}` : c.amountRaw(raw.toString(), shortAddress(asset));
}

/** What a mined purchase did, from its own event. */
export function purchaseOutcome(logs: Log[], diamond: Address, loanId: number, metaOf: MetaOf): string {
  const [e] = parseEventLogs({ abi: DIAMOND_ABI_VIEM, logs, eventName: 'LastSaleBought' }).filter(
    (l) => l.address.toLowerCase() === diamond.toLowerCase() && (l.args as { loanId?: bigint }).loanId === BigInt(loanId),
  );
  if (!e) return c.boughtUnread;
  const a = e.args as unknown as { payAsset: Address; paid: bigint; lenderPaid: bigint; treasuryPaid: bigint; borrowerHeld: bigint };
  const amount = (raw: bigint) => amountOf(metaOf, a.payAsset, raw);
  return c.bought(amount(a.paid), amount(a.lenderPaid), amount(a.treasuryPaid), amount(a.borrowerHeld));
}

export function LastSaleCard({
  loanId,
  active,
  isRental,
  busy,
  setBusy,
}: {
  loanId: number;
  active: boolean;
  isRental: boolean;
  busy: boolean;
  setBusy: (b: boolean) => void;
}) {
  const { address, readChain, walletChain, onSupportedChain } = useActiveChain();
  const client = usePublicClient({ chainId: walletChain?.chainId });
  const { data: walletClient } = useWalletClient();
  const { write } = useDiamondWrite();
  const termsVerdict = useTermsBlockNonExitWrites();
  const queryClient = useQueryClient();
  const { data: state } = useLastSale(loanId, active && !isRental);
  const [review, setReview] = useState<LastSale | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const ready = state?.kind === 'ready' ? state : null;
  const metaOf: MetaOf = useTokenMetas(ready ? [ready.sale.silentAsset, ready.sale.payAsset, ...ready.sale.lot.map((l) => l.asset)] : []);
  // Named by symbol and address: a symbol alone is the token's own claim.
  const checks = useTokenCheckNotes(walletChain?.chainId, review?.lot.map((l) => l.asset) ?? [], (asset) => {
    const symbol = metaOf(asset as Address)?.symbol;
    return symbol ? `${symbol} (${shortAddress(asset)})` : shortAddress(asset);
  });
  const consent = useReviewConsent([review?.payAsset, review?.priceNow, review?.lot, checks.fingerprint]);

  const waits = ready?.window === 'waits-for-price';
  const shown = active && ready !== null && (ready.sale.phase !== 'none' || waits);
  if (!shown && done === null) return null;

  const wrongChain = !walletChain || !onSupportedChain || walletChain.chainId !== readChain.chainId;
  const off = busy || wrongChain || !address || !client;

  function refresh() {
    void queryClient.invalidateQueries();
  }

  /** The sale as it stands now, or the sentence that says why there is none. */
  async function onSaleNow(): Promise<LastSale | string> {
    const now = await readLastSale(client as PublicClient, walletChain!.diamondAddress as Address, loanId);
    if (now.kind !== 'ready') return c.unread;
    if (now.sale.phase !== 'on-sale') return c.over;
    return now.sale.refusal ? refusalText(now.sale.refusal) : now.sale;
  }

  async function step(run: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await run();
    } catch (e) {
      setError(captureTxError(e));
    } finally {
      setBusy(false);
      refresh();
    }
  }

  const start = () => {
    const flow = beginFlow();
    return step(async () => {
      await write(flow, 'startLastSale', [BigInt(loanId)]);
      setDone(c.started);
    });
  };

  const openReview = () =>
    step(async () => {
      const now = await onSaleNow();
      if (typeof now === 'string') return setError(now);
      setReview(now);
    });

  const buy = (reviewed: LastSale) => {
    return withApprovals({ setError, setBusy }, (flow) => step(() => buySteps(flow, reviewed)));
  };

  async function buySteps(flow: ApprovalFlow, reviewed: LastSale) {
    if (!client || !walletClient || !walletChain || !address) return;
    const owner = address as Address;
    const diamond = walletChain.diamondAddress as Address;
    const terms = await termsVerdict();
    if (terms !== 'ok') throw new Error(terms === 'unknown' ? copy.errors.termsCheckUnavailable : copy.errors.termsNotAccepted);
    const now = await onSaleNow();
    if (typeof now === 'string' || !sameLot(now, reviewed) || now.priceNow > reviewed.priceNow) {
      setReview(null);
      return setError(typeof now === 'string' ? now : c.moved);
    }
    await assertRecipientNotBarredLive(client, diamond, owner);
    const most = now.priceNow;
    await assertErc20BalanceLive({ publicClient: client, token: now.payAsset, owner, amount: most, symbol: metaOf(now.payAsset)?.symbol });
    await ensureAllowance({ flow, publicClient: client, walletClient, owner, spender: diamond, token: now.payAsset, amount: most });
    const { receipt } = await write(flow, 'buyAtLastSale', [BigInt(loanId), most, now.lot.map((l) => l.amount)]);
    setDone(purchaseOutcome(receipt.logs as Log[], diamond, loanId, metaOf));
    setReview(null);
  }

  const amount = (asset: Address, raw: bigint) => amountOf(metaOf, asset, raw);

  return (
    <section className="card" data-testid="last-sale" data-phase={ready?.sale.phase ?? 'closed'}>
      <h3 className="card-title">{c.title}</h3>
      {shown && ready ? (
        review ? (
          <ConfirmReceipt
            busy={busy}
            confirmLabel={c.buy}
            onBack={() => setReview(null)}
            onConfirm={() => void buy(review)}
            disabled={off || !walletClient || !consent.given || metaOf(review.payAsset) === undefined}
            data={{
              youReceive: c.receive(review.lot.map((l) => amount(l.asset, l.amount)).join(' + ')),
              youLock: c.lock,
              youMayOwe: c.owe,
              youCanLose: c.lose,
              fees: c.fees(amount(review.payAsset, review.priceNow)),
              whenThisEnds: c.after,
            }}
          >
            <p>{c.noValue}</p>
            <TokenCheckNote notes={checks} />
            <label className="cluster" style={{ marginBottom: 12, alignItems: 'flex-start' }}>
              <input type="checkbox" data-testid="last-sale-consent" checked={consent.given} onChange={(e) => consent.set(e.target.checked)} />
              <ConsentLabel />
            </label>
            <ConsentWithdrawnNote consent={consent} />
          </ConfirmReceipt>
        ) : (
          <SaleFacts
            sale={ready.sale}
            now={ready.now}
            waits={waits}
            amount={amount}
            nameOf={(asset) => metaOf(asset)?.symbol ?? shortAddress(asset)}
          />
        )
      ) : null}
      {shown && ready && !review && (ready.sale.phase === 'open' || ready.sale.phase === 'on-sale') ? (
        <button
          type="button"
          className="btn btn-primary"
          style={{ marginTop: 12 }}
          data-testid={ready.sale.phase === 'open' ? 'last-sale-start' : 'last-sale-review'}
          disabled={off}
          onClick={() => void (ready.sale.phase === 'open' ? start() : openReview())}
        >
          {busy ? copy.common.waitingForWallet : ready.sale.phase === 'open' ? c.start : c.review}
        </button>
      ) : null}
      {done ? (
        <p role="status" style={{ marginTop: 8 }}>
          {done}
        </p>
      ) : null}
      {error ? (
        <div className="banner banner-danger" role="alert" style={{ marginTop: 12 }}>
          <span className="banner-body">{error}</span>
        </div>
      ) : null}
    </section>
  );
}

/** Where the loan stands, in sentences. */
function SaleFacts({
  sale,
  now,
  waits,
  amount,
  nameOf,
}: {
  sale: LastSale;
  now: bigint;
  waits: boolean;
  amount: (asset: Address, raw: bigint) => string;
  nameOf: (asset: Address) => string;
}) {
  if (sale.phase === 'none') return <p>{c.waits}</p>;
  const left = sale.waitFor > sale.countedFor ? sale.waitFor - sale.countedFor : 0n;
  const pay = (raw: bigint) => amount(sale.payAsset, raw);
  const lot = (
    <>
      <p style={{ marginBottom: 4 }}>{c.lot}</p>
      <ul data-testid="last-sale-lot">
        {sale.lot.map((l) => (
          <li key={l.asset}>{amount(l.asset, l.amount)}</li>
        ))}
      </ul>
    </>
  );
  return (
    <>
      <p>{c.silent(nameOf(sale.silentAsset))}</p>
      {sale.phase === 'waiting' ? (
        <>
          {waits ? <p>{c.waits}</p> : null}
          <p data-testid="last-sale-wait">
            {left > 0n
              ? c.counting(when(now + left))
              : sale.confirmedAt === 0n
                ? c.unconfirmed
                : c.notYet(sale.refusal ? refusalText(sale.refusal) : '')}
          </p>
        </>
      ) : null}
      {sale.phase === 'open' ? (
        <>
          <p>{c.openLead}</p>
          {lot}
          <p>
            {c.length(formatExactSpan(Number(sale.saleFor)))} {c.repayFirst}
          </p>
        </>
      ) : null}
      {sale.phase === 'on-sale' ? (
        <>
          <p data-testid="last-sale-price">{c.onSale(pay(sale.priceNow), pay(sale.owed))}</p>
          {lot}
          <p style={{ marginBottom: 4 }}>{c.steps}</p>
          <ul data-testid="last-sale-steps">
            {priceSteps(sale, now).map((s) => (
              <li key={s.at.toString()}>{c.step(pay(s.price), when(s.at))}</li>
            ))}
          </ul>
          <p>
            {c.ends(when(sale.endsAt))} {c.unsold} {c.repayFirst}
          </p>
          {sale.lot.length > 1 ? <p>{c.basketNote}</p> : null}
        </>
      ) : null}
      {sale.phase === 'in-kind' ? <p>{c.inKind}</p> : null}
    </>
  );
}
