/**
 * #2814 — the loan page's automatic-extension card.
 *
 * For a party to an active ERC-20 loan it states the protocol switch, the
 * extension window, both sides' limits and the terms they leave open, and
 * lets the viewer set or clear their own side's limits. Since #3934 (K3)
 * it also states the contract's own preview of an extension sent now (the
 * rate and term by the rule, or the refusal by name), the borrowing's term
 * after continuing with its setter, and the borrower-position holder's
 * "Extend now". The borrower-position
 * holder also sees the reserve of the loan's borrowing (#3808: a group of one
 * owner's loans that share reserves and standing instructions): what is set
 * aside, what this loan's next extension may draw from it now, what that
 * extension would charge now and at the end of the window, whether that is
 * covered, and the deposit and withdrawal. A reserve on a borrowing the loan
 * has left is listed on the Claims page, by borrowing.
 *
 * Every figure is read from the chain; the card adds no rule of its own.
 */
import { useState } from 'react';
import { CalendarClock } from 'lucide-react';
import { usePublicClient, useWalletClient } from 'wagmi';
import { useQueryClient } from '@tanstack/react-query';
import type { Address, Log, PublicClient } from 'viem';
import { copy } from '../content/copy';
import { ConfirmReceipt } from './ConfirmReceipt';
import { useActiveChain } from '../chain/useActiveChain';
import { useDiamondWrite, useTermsBlockNonExitWrites } from '../contracts/diamond';
import { ensureAllowance, trackApproval, useTokenMeta } from '../contracts/erc20';
import { assertErc20BalanceLive, assertPositionNftHeldLive } from '../contracts/preflights';
import { readLoanLive } from '../contracts/loanLive';
import { assertWalletNotSanctionedLive } from '../data/sanctions';
import { ownFundingVerdict, ownWithdrawalVerdict, useProtectedAccount } from '../data/protectedAccount';
import { captureTxError, translateContractError } from '../lib/errors';
import { friendlyContractError } from '@vaipakam/lib';
import { formatBpsAsPercent, formatDateTime, formatTokenAmount, formatTokenAmountExact, parseExactUnits, shortAddress } from '../lib/format';
import { MAX_INTEREST_BPS, percentToBps } from '../lib/offerSchema';
import {
  capsArgs,
  consentBand,
  fundingCover,
  readAutoExtendState,
  reserveKey,
  setByEarlierHolder,
  useAutoExtendState,
  useExtendFunding,
  useExtendScope,
  queuedRaiseAt,
  useExtensionFeeQuote,
  useLoanBorrowingReserve,
  useRecordReserveOutcome,
  useReserveOutcomes,
  windowPhase,
  withdrawWholeReserve,
  reserveReleased,
  PAYMENT_RESERVE,
  type AutoExtendState,
  type BorrowingReserve,
  type ReserveKind,
  type ExtendCaps,
  type ExtendFunding,
  type ExtendScope,
  type ExtensionPreview,
  BASE_TERMS,
} from '../data/autoExtend';

type Meta = { decimals: number; symbol: string } | undefined;

function amountText(amount: bigint, meta: Meta): string {
  return meta
    ? `${formatTokenAmount(amount, meta.decimals)} ${meta.symbol}`
    : copy.claims.row.amountLoadingInline;
}

/** An amount to the token's last unit, for a review receipt: the receipt
 *  states exactly what the transaction carries. */
export function exactAmountText(amount: bigint, meta: Meta): string {
  return meta
    ? `${formatTokenAmountExact(amount, meta.decimals)} ${meta.symbol}`
    : copy.claims.row.amountLoadingInline;
}

/** A date input's value ("2026-11-20") as the end of that local day. */
function endOfLocalDay(value: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59);
  return Number.isNaN(d.getTime()) ? null : Math.floor(d.getTime() / 1000);
}

function dateInputOf(unix: number): string {
  const d = new Date(unix * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** One side's limits, worded. */
function capsLine(side: 'borrower' | 'lender', caps: ExtendCaps): string {
  if (!caps.enabled) return copy.autoExtend.off;
  const end = formatDateTime(caps.maxNewExpiry);
  return side === 'borrower'
    ? copy.autoExtend.borrowerOn(formatBpsAsPercent(caps.maxRateBps), end)
    : copy.autoExtend.lenderOn(formatBpsAsPercent(caps.minRateBps), end);
}

function Banner({ kind, children }: { kind: 'info' | 'warn' | 'danger'; children: React.ReactNode }) {
  return (
    <div className={`banner banner-${kind}`} role={kind === 'danger' ? 'alert' : 'status'} style={{ marginTop: 12 }}>
      <span className="banner-body">{children}</span>
    </div>
  );
}

/** The connected identity a reserve control acts as: the network it reads,
 *  the network the wallet signs on, the wallet and the loan or reserve. Every
 *  reserve control is keyed by it, so a draft, a reviewed receipt or a local
 *  outcome is dropped the moment any of them changes and never submitted as
 *  another identity's write. */
function useReserveIdentity(subject: string): string {
  const { address, readChain, walletChain } = useActiveChain();
  return `${readChain.chainId}:${walletChain?.chainId ?? ''}:${address?.toLowerCase() ?? ''}:${subject}`;
}

type ReserveWithdrawProps = {
  /** #3808 — the reserve is the borrowing's, one per kind. */
  borrowingId: bigint;
  kind: ReserveKind;
  /** The reserve as last read, for the review receipt. The withdrawal itself
   *  re-reads it just before signing. */
  reserved: bigint;
  /** The asset's metadata. Without it the receipt cannot state the amount,
   *  so nothing is offered. */
  meta: Meta;
  metaFailed: boolean;
  busy: boolean;
  setBusy: (b: boolean) => void;
};

/** Withdraw the whole unused reserve, and say where the payment went. Keyed
 *  by the connected identity (see `useReserveIdentity`). */
export function ReserveWithdraw(props: ReserveWithdrawProps) {
  return <ReserveWithdrawBody key={useReserveIdentity(reserveKey(props.borrowingId, props.kind))} {...props} />;
}

function ReserveWithdrawBody({ borrowingId, kind, reserved, meta, metaFailed, busy, setBusy }: ReserveWithdrawProps) {
  const { address, walletChain, onSupportedChain } = useActiveChain();
  const client = usePublicClient({ chainId: walletChain?.chainId });
  const { write } = useDiamondWrite();
  const queryClient = useQueryClient();
  const protection = useProtectedAccount();
  // The contract refuses a withdrawal from a wallet whose account a
  // replacement retired. Nothing here reaches a wallet: the reserve is
  // released into the holder's own vault, so no payout route applies.
  const verdict = ownWithdrawalVerdict(protection.data, protection.isError);
  const record = useRecordReserveOutcome();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const r = copy.autoExtend.reserve;
  const rw = r.receiptWithdraw;
  const amount = meta ? exactAmountText(reserved, meta) : null;

  async function run() {
    if (!address || !walletChain || !client) return;
    setConfirming(false);
    setBusy(true);
    setError(null);
    try {
      const diamond = walletChain.diamondAddress as Address;
      const logs = await withdrawWholeReserve({
        client: client as PublicClient,
        diamond,
        account: address as Address,
        borrowingId,
        kind,
        write: (fn, args) => write(fn, args),
        screen: () => assertWalletNotSanctionedLive(client as PublicClient, diamond, address as Address),
      });
      if (logs === null) {
        setError(copy.autoExtend.reserve.nothingLeft);
        return;
      }
      // The reserve is released as free balance in the holder's own vault,
      // never paid to a wallet, so the outcome is the protocol's own record
      // of the release, and says so when the receipt carries none.
      const released = reserveReleased(logs as Log[], diamond, borrowingId, kind, address as Address);
      // Recorded outside this component: the refreshed reserve reads zero and
      // unmounts it, and the outcome must stay in view.
      record(
        reserveKey(borrowingId, kind),
        released === null || !meta ? r.withdrawnUnread : r.withdrawn(exactAmountText(released, meta)),
      );
    } catch (err) {
      setError(captureTxError(err));
    } finally {
      setBusy(false);
      void queryClient.invalidateQueries({ queryKey: ['extendReserve'] });
    }
  }

  return (
    <>
      {verdict.kind === 'retired' ? (
        <p className="muted">{r.retired(shortAddress(verdict.controller))}</p>
      ) : verdict.kind === 'unread' ? (
        <p className="muted">{protection.isLoading ? copy.autoExtend.loading : r.protectionUnknown}</p>
      ) : amount === null ? (
        <p className="muted">{metaFailed ? r.amountUnread : copy.autoExtend.loading}</p>
      ) : confirming ? (
        <ConfirmReceipt
          busy={busy}
          confirmLabel={copy.autoExtend.reserve.withdraw}
          onBack={() => setConfirming(false)}
          onConfirm={() => void run()}
          disabled={!onSupportedChain}
          data={{
            youReceive: rw.youReceive(amount),
            youLock: rw.youLock,
            youMayOwe: rw.youMayOwe,
            youCanLose: rw.youCanLose,
            fees: rw.fees,
            whenThisEnds: rw.whenThisEnds,
          }}
        />
      ) : (
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={busy || !onSupportedChain}
          onClick={() => setConfirming(true)}
        >
          {busy ? r.withdrawing : r.reviewWithdraw}
        </button>
      )}
      {error ? <Banner kind="danger">{error}</Banner> : null}
    </>
  );
}

/** The reserve as the borrower-position holder of an active loan sees it. */
function ReservePanel({
  loanId,
  funding,
  borrowing,
  meta,
  canFund,
  phase,
  metaFailed,
  busy,
  setBusy,
}: {
  loanId: number;
  funding: ExtendFunding;
  /** The wallet's reserve for the loan's borrowing; `null` when the loan is
   *  in none (the first deposit opens one). */
  borrowing: BorrowingReserve | null;
  meta: Meta;
  metaFailed: boolean;
  /** Where the loan is against its extension window; `undefined` while the
   *  extension state is unread. Decides what the cover line may claim. */
  phase: 'before' | 'open' | 'closed' | 'noWindow' | undefined;
  /** `open` when the switch is on and the protocol not paused (the loan's
   *  own state is re-read live before the deposit); `unknown` when that
   *  could not be read. The withdrawal never depends on it. */
  canFund: 'open' | 'closed' | 'unknown';
  busy: boolean;
  setBusy: (b: boolean) => void;
}) {
  const r = copy.autoExtend.reserve;
  const { address, walletChain, onSupportedChain } = useActiveChain();
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const { data: walletClient } = useWalletClient();
  const { write } = useDiamondWrite();
  const termsVerdict = useTermsBlockNonExitWrites();
  const protection = useProtectedAccount();
  // The contract refuses a deposit from a wallet whose account a replacement
  // retired: refuse it here, and before any approval.
  const fundingVerdict = ownFundingVerdict(protection.data, protection.isError);
  const queryClient = useQueryClient();
  const [input, setInput] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  // Only the latest reserve action's outcome is shown: a withdrawal records
  // its own outside this panel, which makes an earlier deposit's stale.
  const ownKey = borrowing ? reserveKey(borrowing.borrowingId, PAYMENT_RESERVE) : null;
  const outcomes = useReserveOutcomes();
  const withdrawalOutcome = ownKey ? outcomes[ownKey] : undefined;
  const record = useRecordReserveOutcome();
  const cover = fundingCover(funding, phase);
  const parsed = meta ? parseExactUnits(input, meta.decimals) : 'invalid';
  const amount = typeof parsed === 'bigint' && parsed > 0n ? parsed : null;

  async function fund() {
    if (!address || !walletChain || !publicClient || !walletClient || amount === null) return;
    const owner = address as Address;
    const diamond = walletChain.diamondAddress as Address;
    const approval = trackApproval();
    setConfirming(false);
    setBusy(true);
    setError(null);
    setDone(null);
    // Set before `ensureAllowance` runs, not after it returns: it can throw
    // with an approval already sent (a failed receipt wait, or a zero-first
    // token's second approve refused after its reset). `unwind` restores
    // only what the hooks saw change, so calling it is always safe.
    let approving = false;
    try {
      // The deposit is not a Terms-gate exit: refuse it here, before any
      // approval, rather than after one has been paid for.
      const terms = await termsVerdict();
      if (terms !== 'ok') {
        throw new Error(terms === 'unknown' ? copy.errors.termsCheckUnavailable : copy.errors.termsNotAccepted);
      }
      if (fundingVerdict.kind !== 'open') {
        throw new Error(
          fundingVerdict.kind === 'retired' ? r.retired(shortAddress(fundingVerdict.controller)) : r.protectionUnknown,
        );
      }
      await assertWalletNotSanctionedLive(publicClient, diamond, owner);
      // The deposit is refused unless the loan could be extended now:
      // check before any approval, so none is left standing for a refusal.
      const [live, loan] = await Promise.all([
        readAutoExtendState({ client: publicClient, diamond }, loanId),
        readLoanLive(publicClient, diamond, loanId),
      ]);
      if (live.paused || live.window === null || Number(loan.periodicInterestCadence) !== 0) {
        setError(r.fundClosed);
        return;
      }
      // Only the current borrower-position holder may fund.
      await assertPositionNftHeldLive({
        publicClient,
        diamondAddress: diamond,
        tokenId: String(loan.borrowerTokenId),
        expectedOwner: owner,
      });
      // #3887 — a deposit to a reserve is not refused under the per-asset
      // pause: it only adds what pays the loans down or backs them.
      await assertErc20BalanceLive({ publicClient, token: funding.asset, owner, amount, symbol: meta?.symbol });
      approving = true;
      await ensureAllowance({
        publicClient,
        walletClient,
        token: funding.asset,
        owner,
        spender: diamond,
        amount,
        ...approval.hooks(funding.asset),
      });
      // #3808 — the extension draws the payment reserve (kind 0) of the
      // loan's borrowing. Naming the loan (borrowing 0) funds the borrowing
      // it counts in, or opens one for it in the same call.
      await write('fundBorrowingReserve', [0n, BigInt(loanId), PAYMENT_RESERVE, amount]);
      approving = false;
      setInput('');
      // A deposit makes an earlier withdrawal's outcome stale.
      if (ownKey) record(ownKey, null);
      setDone(r.added);
    } catch (err) {
      let message = captureTxError(err);
      // An approval this attempt granted for a deposit that did not happen
      // is put back rather than left standing.
      if (approving) {
        const ok = await approval.unwind({ publicClient, walletClient, owner, spender: diamond });
        if (!ok) message = `${message} ${copy.errors.approvalCleanupFailed}`;
      }
      setError(message);
    } finally {
      setBusy(false);
      void queryClient.invalidateQueries({ queryKey: ['extendReserve'] });
    }
  }

  return (
    // `data-phase` (`unread` until the extension state answers) decides
    // whether the charge-now line may render; `data-amounts` says whether the
    // figures are in the token's units yet. Both are read by the live drive,
    // which judges the figures only once neither is still loading.
    <div
      style={{ marginTop: 16 }}
      data-testid="extend-reserve"
      data-phase={phase ?? 'unread'}
      data-amounts={meta ? 'ready' : metaFailed ? 'unavailable' : 'loading'}
    >
      <h4 style={{ margin: '0 0 4px' }}>{r.title}</h4>
      <p className="muted">{r.lede(meta?.symbol ?? '')}</p>
      {borrowing === null ? <p className="muted">{r.noBorrowing}</p> : null}
      <ul style={{ margin: '8px 0', paddingLeft: 18 }}>
        {borrowing ? <li>{r.balance(amountText(borrowing.payment.amount, meta))}</li> : null}
        <li>{r.reserved(amountText(funding.reserved, meta))}</li>
        <li>{r.otherFree(amountText(funding.otherFree, meta))}</li>
        {/* An extension "now" is stated only while one can run now. */}
        {phase === 'open' ? <li>{r.chargeNow(amountText(funding.chargeNow, meta))}</li> : null}
        <li>{r.chargeAtEnd(amountText(funding.chargeAtGraceEnd, meta))}</li>
      </ul>
      {borrowing && borrowing.loans.length > 1 ? <p className="muted">{r.shared(String(borrowing.loans.length))}</p> : null}
      {cover.kind === 'none' ? null : (
        <p>
          {cover.kind === 'coversWindow'
            ? r.coversBoth
            : cover.kind === 'coversNowOnly'
              ? r.coversNowOnly(amountText(cover.shortAtEnd, meta))
              : cover.kind === 'shortNow'
                ? r.short(amountText(cover.shortAtEnd, meta))
                : r.shortAtEnd(amountText(cover.shortAtEnd, meta))}
        </p>
      )}
      <p className="muted">{r.eachTime}</p>
      <p className="muted">{r.ownership}</p>
      {fundingVerdict.kind === 'retired' ? (
        <p className="muted">{r.retired(shortAddress(fundingVerdict.controller))}</p>
      ) : fundingVerdict.kind === 'unread' ? (
        <p className="muted">{protection.isLoading ? copy.autoExtend.loading : r.protectionUnknown}</p>
      ) : canFund === 'open' && confirming && amount !== null ? (
        <ConfirmReceipt
          busy={busy}
          confirmLabel={r.add}
          onBack={() => setConfirming(false)}
          onConfirm={() => void fund()}
          disabled={!onSupportedChain}
          data={{
            youReceive: r.receiptAdd.youReceive(exactAmountText(amount, meta)),
            youLock: r.receiptAdd.youLock(exactAmountText(amount, meta)),
            youMayOwe: r.receiptAdd.youMayOwe(meta?.symbol ?? ''),
            youCanLose: r.receiptAdd.youCanLose,
            fees: r.receiptAdd.fees(exactAmountText(amount, meta)),
            whenThisEnds: r.receiptAdd.whenThisEnds,
          }}
        />
      ) : canFund === 'open' ? (
        <div className="cluster" style={{ alignItems: 'flex-end', gap: 8 }}>
          <label className="stack" style={{ gap: 4 }}>
            <span>{r.amount(meta?.symbol ?? '')}</span>
            <input
              className="input"
              inputMode="decimal"
              value={input}
              disabled={busy}
              onChange={(e) => setInput(e.target.value)}
            />
          </label>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busy || !onSupportedChain || amount === null || !meta}
            onClick={() => setConfirming(true)}
          >
            {busy ? r.adding : r.review}
          </button>
        </div>
      ) : (
        <p className="muted">{canFund === 'unknown' ? r.fundUnknown : r.fundClosed}</p>
      )}
      {done && withdrawalOutcome === undefined ? <Banner kind="info">{done}</Banner> : null}
      {error ? <Banner kind="danger">{error}</Banner> : null}
      {borrowing && borrowing.payment.amount > 0n ? (
        <div style={{ marginTop: 12 }}>
          <ReserveWithdraw
            borrowingId={borrowing.borrowingId}
            kind={PAYMENT_RESERVE}
            reserved={borrowing.payment.amount}
            meta={meta}
            metaFailed={metaFailed}
            busy={busy}
            setBusy={setBusy}
          />
        </div>
      ) : null}
    </div>
  );
}

/** A borrowing's loans as a line: "#12, #13, #15". */
function loanList(loans: readonly bigint[]): string {
  return loans.map((l) => `#${l.toString()}`).join(', ');
}

/** The review receipt for saving one side's limits. A borrower's limits on a
 *  borrowing of several loans name the borrowing and every loan they reach
 *  (#3808); on one loan the wording is the loan's. */
function limitsReceipt(side: 'borrower' | 'lender', rate: string, end: string, scope?: ExtendScope) {
  const a = copy.autoExtend;
  if (side === 'borrower') {
    const r = a.receiptBorrower;
    const wide = scope?.kind === 'borrowing' ? scope : null;
    return {
      youReceive: wide
        ? a.scope.youReceive(wide.borrowingId.toString(), wide.loans.length, loanList(wide.loans), rate, end)
        : r.youReceive(rate, end),
      youLock: r.youLock,
      youMayOwe: r.youMayOwe,
      youCanLose: r.youCanLose(rate),
      fees: r.fees,
      whenThisEnds: wide ? a.scope.whenThisEnds : r.whenThisEnds,
    };
  }
  const r = a.receiptLender;
  return {
    youReceive: r.youReceive(rate, end),
    youLock: r.youLock(end),
    youMayOwe: r.youMayOwe,
    youCanLose: r.youCanLose,
    fees: r.fees,
    whenThisEnds: r.whenThisEnds,
  };
}

/** The viewer's own side's limits, with set and clear. */
function LimitsEditor({
  loanId,
  side,
  state,
  meta,
  busy,
  setBusy,
}: {
  loanId: number;
  side: 'borrower' | 'lender';
  state: AutoExtendState;
  /** The loan asset's metadata, to state the added fee. */
  meta: Meta;
  busy: boolean;
  setBusy: (b: boolean) => void;
}) {
  const a = copy.autoExtend;
  const { address, walletChain, onSupportedChain } = useActiveChain();
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const { write } = useDiamondWrite();
  const queryClient = useQueryClient();
  const own = side === 'borrower' ? state.borrower : state.lender;
  // A raise waiting on the borrower's limits can be cancelled by turning
  // them off (or saving lower ones), so Turn off is offered while one waits
  // even when the limits in force are off.
  const pending = side === 'borrower' ? state.borrowerPending : null;
  const ownRate = side === 'borrower' ? own.maxRateBps : own.minRateBps;
  const [rate, setRate] = useState(own.enabled ? String(ownRate / 100) : '');
  const [end, setEnd] = useState(own.enabled ? dateInputOf(own.maxNewExpiry) : '');
  const [confirming, setConfirming] = useState(false);
  const [confirmingOff, setConfirmingOff] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  // #3808 — the borrower's limits are the borrowing's, so the card states
  // which loans a save or a turn-off reaches before either is sent. Until
  // that is known (or when it cannot be read) neither is offered.
  const scopeQ = useExtendScope(loanId, side === 'borrower');
  const scope: ExtendScope | undefined = side === 'lender' ? { kind: 'loan' } : scopeQ.data;
  const wide = scope?.kind === 'borrowing' ? scope : null;
  const scopeKnown = scope !== undefined;
  const rateBps = rate === '' ? null : percentToBps(rate);
  const rateOk = rateBps !== null && rateBps >= 0 && rateBps <= MAX_INTEREST_BPS;
  const endAt = endOfLocalDay(end);
  const endOk = endAt !== null && endAt > state.now;
  // #3649 — the borrower's limits carry the largest added initiation fee an
  // extension may charge. It is the fee for an extension to the chosen
  // latest end, quoted now, and the card states it before saving.
  const feeQuote = useExtensionFeeQuote(loanId, side === 'borrower' && endOk ? endAt : null);
  const extensionFee = side === 'borrower' ? feeQuote.data : 0n;
  const feeReady = side === 'lender' || extensionFee !== undefined;

  async function save(enabled: boolean) {
    if (!address || !walletChain || !publicClient) return;
    setConfirming(false);
    setConfirmingOff(false);
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await assertWalletNotSanctionedLive(publicClient, walletChain.diamondAddress, address);
      const args = capsArgs(
        side,
        loanId,
        { enabled, rateBps: rateBps ?? 0, latestEnd: endAt ?? 0, maxExtensionFee: extensionFee ?? 0n },
        MAX_INTEREST_BPS,
      );
      const { receipt } = await write(side === 'borrower' ? 'setAutoExtendBorrowerCaps' : 'setAutoExtendLenderCaps', args);
      const n = wide?.loans.length ?? 0;
      const id = wide?.borrowingId.toString() ?? '';
      // On a protected account a raise waits the delay instead of applying:
      // the receipt says which, and the outcome states it.
      const queuedAt = side === 'borrower' && enabled ? queuedRaiseAt(receipt.logs) : null;
      setDone(
        queuedAt !== null
          ? wide
            ? a.scope.savedQueued(id, n, formatDateTime(queuedAt))
            : a.savedQueued(formatDateTime(queuedAt))
          : enabled
            ? wide
              ? a.scope.saved(id, n)
              : a.saved
            : wide
              ? a.scope.turnedOff(id, n)
              : a.turnedOff,
      );
    } catch (err) {
      setError(captureTxError(err));
    } finally {
      setBusy(false);
      void queryClient.invalidateQueries({ queryKey: ['autoExtend'] });
    }
  }

  return (
    <div className="stack" style={{ gap: 8, marginTop: 12 }}>
      <h4 style={{ margin: 0 }}>{side === 'borrower' ? a.editBorrower : a.editLender}</h4>
      <div className="cluster" style={{ alignItems: 'flex-end', gap: 8 }}>
        <label className="stack" style={{ gap: 4 }}>
          <span>{side === 'borrower' ? a.rateBorrower : a.rateLender}</span>
          <input
            className="input"
            inputMode="decimal"
            value={rate}
            disabled={busy || state.paused}
            onChange={(e) => setRate(e.target.value)}
          />
        </label>
        <label className="stack" style={{ gap: 4 }}>
          <span>{a.latestEnd}</span>
          <input
            className="input"
            type="date"
            value={end}
            disabled={busy || state.paused}
            onChange={(e) => setEnd(e.target.value)}
          />
        </label>
      </div>
      {rate !== '' && !rateOk ? (
        <p className="muted">{a.invalidRate(formatBpsAsPercent(MAX_INTEREST_BPS))}</p>
      ) : null}
      {endAt !== null ? (
        <p className="muted">{endOk ? a.latestEndHint(formatDateTime(endAt)) : a.invalidEnd}</p>
      ) : null}
      {side === 'borrower' ? (
        <p className="muted" data-testid="auto-extend-scope">
          {!scopeKnown
            ? scopeQ.isError
              ? a.scope.unknown
              : a.scope.checking
            : wide
              ? a.scope.applies(wide.borrowingId.toString(), wide.loans.length, loanList(wide.loans))
              : null}
        </p>
      ) : null}
      {wide && endOk ? <p className="muted">{a.scope.feeEach}</p> : null}
      {side === 'borrower' && endOk ? (
        <p className="muted">
          {extensionFee === undefined
            ? feeQuote.isError
              ? a.extensionFeeUnknown
              : null
            : extensionFee === 0n
              ? a.extensionFeeNone
              : a.extensionFee(exactAmountText(extensionFee, meta))}
        </p>
      ) : null}
      {confirming && rateOk && endOk && rateBps !== null && endAt !== null ? (
        <ConfirmReceipt
          busy={busy}
          confirmLabel={a.save}
          onBack={() => setConfirming(false)}
          onConfirm={() => void save(true)}
          disabled={state.paused || !onSupportedChain}
          data={limitsReceipt(side, formatBpsAsPercent(rateBps), formatDateTime(endAt), scope)}
        />
      ) : null}
      {confirmingOff && wide ? (
        <div className="stack" style={{ gap: 8 }}>
          <Banner kind="warn">
            {a.scope.turnOffWarning(wide.borrowingId.toString(), wide.loans.length, loanList(wide.loans))}
          </Banner>
          <div className="cluster" style={{ gap: 8 }}>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy || state.paused || !onSupportedChain}
              onClick={() => void save(false)}
            >
              {a.scope.turnOffConfirm(wide.loans.length)}
            </button>
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setConfirmingOff(false)}>
              {a.scope.keepOn}
            </button>
          </div>
        </div>
      ) : null}
      <div className="cluster" style={{ gap: 8 }}>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          disabled={
            busy || confirming || confirmingOff || state.paused || !onSupportedChain || !rateOk || !endOk || !feeReady || !scopeKnown
          }
          onClick={() => setConfirming(true)}
        >
          {busy ? a.saving : a.review}
        </button>
        {own.enabled || pending ? (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={busy || confirming || confirmingOff || state.paused || !onSupportedChain || !scopeKnown}
            // A turn-off that reaches other loans asks first, naming them.
            onClick={() => (wide ? setConfirmingOff(true) : void save(false))}
          >
            {a.turnOff}
          </button>
        ) : null}
      </div>
      {pending ? <p className="muted">{a.pendingYours}</p> : null}
      {done ? <Banner kind="info">{done}</Banner> : null}
      {error ? <Banner kind="danger">{error}</Banner> : null}
    </div>
  );
}

/** The sentence for a refusal `previewExtension` reports. */
export function refusalWhy(p: Extract<ExtensionPreview, { kind: 'refused' }>): string {
  const w = copy.autoExtend.preview.why;
  switch (p.error) {
    case 'AutoExtendWindowNotOpen':
      return w.AutoExtendWindowNotOpen(formatDateTime(Number(p.args[0] as bigint)));
    case 'LoanNotActive':
      return w.LoanNotActive;
    case 'UnsupportedAssetTypeForExtend':
      return w.UnsupportedAssetTypeForExtend;
    case 'PeriodicCadenceMustSettleFirst':
      return w.PeriodicCadenceMustSettleFirst;
    case 'ExtensionGraceExpired':
      return w.ExtensionGraceExpired;
    case 'AutoExtendDisabled':
      return w.AutoExtendDisabled;
    case 'BothSideAutoExtendRequired':
      return w.BothSideAutoExtendRequired;
    case 'AutoExtendRateOutOfBand':
      return w.AutoExtendRateOutOfBand;
    case 'AutoExtendExpiryExceedsCap':
      return w.AutoExtendExpiryExceedsCap;
    case 'AutoExtendDurationOutOfRange':
      return w.AutoExtendDurationOutOfRange;
    case 'ExtensionMustExtend':
      return w.ExtensionMustExtend;
    case 'ExtensionShortensGrace':
      return w.ExtensionShortensGrace;
    default:
      // Any other refusal (an asset paused, an open refinance request, the
      // Terms, ...) in the catalogue's own words, by name or selector.
      return (
        friendlyContractError(
          { name: p.error ?? undefined, selector: p.selector ?? undefined },
          translateContractError,
        ) ?? copy.autoExtend.preview.whyUnknown
      );
  }
}

/** The preview as one sentence. `now` is the read block's time. */
function previewText(p: ExtensionPreview, now: number): string {
  const a = copy.autoExtend.preview;
  return p.kind === 'runs'
    ? a.runs(formatBpsAsPercent(p.rateBps), String(p.durationDays), formatDateTime(now + p.durationDays * 86_400))
    : a.refused(refusalWhy(p));
}

/** The borrowing's term after continuing, with its setter (borrower side). */
function TermEditor({
  loanId,
  state,
  busy,
  setBusy,
}: {
  loanId: number;
  state: AutoExtendState;
  busy: boolean;
  setBusy: (b: boolean) => void;
}) {
  const t = copy.autoExtend.term;
  const { address, walletChain, onSupportedChain } = useActiveChain();
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const { write } = useDiamondWrite();
  const queryClient = useQueryClient();
  const term = state.term;
  const [choice, setChoice] = useState<number>(term?.days ?? 30);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  // The term is the borrowing's, like the limits: say which loans it reaches.
  const scopeQ = useExtendScope(loanId, true);
  const wide = scopeQ.data?.kind === 'borrowing' ? scopeQ.data : null;
  // Saving the term in effect again changes nothing, except that choosing it
  // explicitly ends "the default".
  const unchanged = term !== null && term.days === choice && !term.isDefault;

  async function save() {
    if (!address || !walletChain || !publicClient) return;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await assertWalletNotSanctionedLive(publicClient, walletChain.diamondAddress, address);
      await write('setTermAfterContinuing', [0n, BigInt(loanId), choice]);
      setDone(
        wide
          ? t.savedWide(String(choice), String(wide.loans.length), wide.borrowingId.toString())
          : t.saved(String(choice)),
      );
    } catch (err) {
      setError(captureTxError(err));
    } finally {
      setBusy(false);
      void queryClient.invalidateQueries({ queryKey: ['autoExtend'] });
    }
  }

  return (
    <div className="stack" style={{ gap: 8, marginTop: 12 }} data-testid="auto-extend-term">
      <h4 style={{ margin: 0 }}>{t.title}</h4>
      <p className="muted">
        {term === null
          ? t.none
          : term.isDefault
            ? t.currentDefault(String(term.days))
            : t.current(String(term.days))}
      </p>
      <div className="cluster" role="radiogroup" aria-label={t.title} style={{ gap: 12 }}>
        {BASE_TERMS.map((days) => (
          <label key={days} className="cluster" style={{ gap: 4, alignItems: 'center' }}>
            <input
              type="radio"
              name={`term-after-continuing-${loanId}`}
              checked={choice === days}
              disabled={busy || state.paused}
              onChange={() => setChoice(days)}
            />
            <span>{t.option(String(days))}</span>
          </label>
        ))}
      </div>
      <p className="muted">{t.hint}</p>
      {wide ? (
        <p className="muted">
          {copy.autoExtend.scope.applies(wide.borrowingId.toString(), wide.loans.length, loanList(wide.loans))}
        </p>
      ) : null}
      <div className="cluster" style={{ gap: 8 }}>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={busy || state.paused || !onSupportedChain || unchanged || scopeQ.data === undefined}
          onClick={() => void save()}
        >
          {busy ? t.saving : t.save}
        </button>
      </div>
      {done ? <Banner kind="info">{done}</Banner> : null}
      {error ? <Banner kind="danger">{error}</Banner> : null}
    </div>
  );
}

/** The borrower-position holder sends the extension itself (#3934). The
 *  rate and term are the rule's; the receipt states them from a fresh
 *  preview, and the send re-reads the preview first and stops if either
 *  moved or the preview now refuses. */
function ExtendNow({
  loanId,
  preview,
  now,
  busy,
  setBusy,
  onDone,
}: {
  loanId: number;
  preview: Extract<ExtensionPreview, { kind: 'runs' }>;
  now: number;
  busy: boolean;
  setBusy: (b: boolean) => void;
  /** Records the outcome outside this control: once the loan is extended
   *  its window moves, the preview refuses and this control unmounts. */
  onDone: (text: string) => void;
}) {
  const e = copy.autoExtend.extendNow;
  const { address, walletChain, onSupportedChain } = useActiveChain();
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const { write } = useDiamondWrite();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rate = formatBpsAsPercent(preview.rateBps);
  const end = formatDateTime(now + preview.durationDays * 86_400);

  async function run() {
    if (!address || !walletChain || !publicClient) return;
    setConfirming(false);
    setBusy(true);
    setError(null);
    try {
      const diamond = walletChain.diamondAddress as Address;
      await assertWalletNotSanctionedLive(publicClient, diamond, address as Address);
      const live = await readAutoExtendState({ client: publicClient as PublicClient, diamond }, loanId, address as Address);
      if (live.preview.kind === 'refused') {
        setError(e.refusedNow(refusalWhy(live.preview)));
        return;
      }
      if (live.preview.rateBps !== preview.rateBps || live.preview.durationDays !== preview.durationDays) {
        setError(e.changed);
        return;
      }
      await write('extendLoanInPlace', [BigInt(loanId)]);
      onDone(e.done);
    } catch (err) {
      setError(captureTxError(err));
    } finally {
      setBusy(false);
      void queryClient.invalidateQueries({ queryKey: ['autoExtend'] });
      void queryClient.invalidateQueries({ queryKey: ['extendReserve'] });
    }
  }

  return (
    <div className="stack" style={{ gap: 8, marginTop: 12 }} data-testid="auto-extend-now">
      {confirming ? (
        <ConfirmReceipt
          busy={busy}
          confirmLabel={e.confirm}
          onBack={() => setConfirming(false)}
          onConfirm={() => void run()}
          disabled={!onSupportedChain}
          data={{
            youReceive: e.receipt.youReceive(rate, String(preview.durationDays), end),
            youLock: e.receipt.youLock,
            youMayOwe: e.receipt.youMayOwe,
            youCanLose: e.receipt.youCanLose,
            fees: e.receipt.fees,
            whenThisEnds: e.receipt.whenThisEnds,
          }}
        />
      ) : (
        <div className="cluster" style={{ gap: 8 }}>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busy || !onSupportedChain}
            onClick={() => setConfirming(true)}
          >
            {busy ? e.extending : e.review}
          </button>
        </div>
      )}
      {error ? <Banner kind="danger">{error}</Banner> : null}
    </div>
  );
}

type AutoExtendCardProps = {
  loanId: number;
  /** Whether a fresh read says which positions the wallet holds. When it
   *  failed, the card offers only what needs no position: the withdrawal of
   *  a reserve the wallet left on the loan. */
  ownershipKnown: boolean;
  /** The connected wallet holds the borrower position, by a fresh read. */
  holdsBorrower: boolean;
  /** The connected wallet holds the lender position, by a fresh read. A
   *  wallet may hold both, and then sets both sides' limits. */
  holdsLender: boolean;
  /** The loan is active, by the page's reconciled status. */
  active: boolean;
  isRental: boolean;
  /** The loan's interest schedule; `undefined` while unknown. */
  cadence: number | undefined;
  principalAsset: Address;
  /** The page's shared write lock. */
  busy: boolean;
  setBusy: (b: boolean) => void;
};

/** The loan page's automatic-extension card. Keyed by the connected identity
 *  (see `useReserveIdentity`), so no draft, reviewed receipt or local outcome
 *  carries over to another network or wallet. */
export function AutoExtendCard(props: AutoExtendCardProps) {
  return <AutoExtendCardBody key={useReserveIdentity(`loan:${props.loanId}`)} {...props} />;
}

function AutoExtendCardBody({
  loanId,
  ownershipKnown,
  holdsBorrower: holdsBorrowerRead,
  holdsLender: holdsLenderRead,
  active,
  isRental,
  cadence,
  principalAsset,
  busy,
  setBusy,
}: AutoExtendCardProps) {
  const a = copy.autoExtend;
  const { address, readChain } = useActiveChain();
  const [extendDone, setExtendDone] = useState<string | null>(null);
  const holdsBorrower = ownershipKnown && holdsBorrowerRead;
  const holdsLender = ownershipKnown && holdsLenderRead;
  const extendable = active && !isRental;
  const party = extendable && (holdsBorrower || holdsLender);
  const funding = useExtendFunding(loanId);
  const borrowing = useLoanBorrowingReserve(loanId);
  const state = useAutoExtendState(loanId, party);
  const metaQuery = useTokenMeta(principalAsset);
  const meta = metaQuery.data;
  // #3808 — the wallet's own reserve for the loan's borrowing. Only the
  // borrowing's owner funds it, so another wallet's reads zero.
  const own = borrowing.data ?? null;
  const reserved = own && own.owner.toLowerCase() === address?.toLowerCase() ? own.payment.amount : 0n;
  const withdraw =
    own && reserved > 0n ? (
      <ReserveWithdraw
        borrowingId={own.borrowingId}
        kind={PAYMENT_RESERVE}
        reserved={reserved}
        meta={meta}
        metaFailed={metaQuery.isError}
        busy={busy}
        setBusy={setBusy}
      />
    ) : null;
  // What a withdrawal this session did, kept outside every reserve surface
  // (each one unmounts once the reserve reads zero).
  const outcomes = useReserveOutcomes();
  const outcome = own ? outcomes[reserveKey(own.borrowingId, PAYMENT_RESERVE)] : undefined;
  const outcomeBanner = outcome ? <Banner kind="info">{outcome}</Banner> : null;

  // A reserve this wallet holds for the loan's borrowing while it cannot
  // fund it here (the loan cannot be extended, or the position read is
  // unknown). A reserve on a borrowing the loan has left is listed on the
  // Claims page. A failed read is said, not shown as "no reserve" (the hook
  // drops data behind a failed refresh, so `reserved` would read 0 here).
  const leftover = extendable && holdsBorrower ? null : borrowing.isError ? (
    <p className="muted" style={{ marginTop: party ? 16 : 0 }}>
      {a.reserve.unreadLeftover}
    </p>
  ) : reserved > 0n ? (
    <div data-testid="extend-reserve-leftover" style={{ marginTop: party ? 16 : 0 }}>
      {party ? <h4 style={{ margin: '0 0 4px' }}>{a.reserve.leftoverTitle}</h4> : null}
      <p>{a.reserve.leftover(amountText(reserved, meta))}</p>
      <p className="muted">
        {ownershipKnown ? a.reserve.kept : a.reserve.ownershipUnknown}
      </p>
      {withdraw}
    </div>
  ) : null;

  // Not a party to an extendable loan: show only a reserve left behind.
  if (!party) {
    if (!leftover && !outcome) return null;
    return (
      <section className="card">
        <div className="card-title">
          <CalendarClock aria-hidden />
          <h3 style={{ margin: 0 }}>{a.reserve.leftoverTitle}</h3>
        </div>
        {leftover}
        {outcomeBanner}
      </section>
    );
  }

  const header = (
    <div className="card-title">
      <CalendarClock aria-hidden />
      <h3 style={{ margin: 0 }}>{a.title}</h3>
    </div>
  );

  if (cadence === undefined || cadence !== 0) {
    return (
      <section className="card" data-testid="auto-extend" data-state={cadence === undefined ? 'unread' : 'scheduled'}>
        {header}
        <p className="muted">{cadence === undefined ? a.scheduleUnknown : a.scheduled}</p>
        {reserved > 0n ? (
          <>
            <p>{a.reserve.leftover(amountText(reserved, meta))}</p>
            {withdraw}
          </>
        ) : null}
        {outcomeBanner}
      </section>
    );
  }

  // The borrower-position holder's reserve, read on its own: its figures
  // and withdrawal never wait on, or fall with, the extension-state read.
  const reservePanel = (
    canFund: 'open' | 'closed' | 'unknown',
    phase: 'before' | 'open' | 'closed' | 'noWindow' | undefined,
  ) =>
    funding.data && borrowing.data !== undefined ? (
      <ReservePanel
        loanId={loanId}
        funding={funding.data}
        borrowing={borrowing.data}
        meta={meta}
        metaFailed={metaQuery.isError}
        canFund={canFund}
        phase={phase}
        busy={busy}
        setBusy={setBusy}
      />
    ) : (
      <p className="muted">{funding.isError || borrowing.isError ? a.reserve.unavailable : a.loading}</p>
    );

  if (!state.data) {
    return (
      // `data-state` says whether the extension state has answered (read by
      // the live drive, which judges the band only once it is `ready`).
      <section className="card" data-testid="auto-extend" data-state={state.isError ? 'unavailable' : 'loading'}>
        {header}
        <p className="muted">{state.isError ? a.unavailable : a.loading}</p>
        {holdsBorrower ? reservePanel('unknown', undefined) : leftover}
        {outcomeBanner}
      </section>
    );
  }

  const s = state.data;
  const band = consentBand(s.borrower, s.lender, s);
  const phase = s.window ? windowPhase(s.now, s.window) : null;
  const held = { borrower: holdsBorrower, lender: holdsLender };
  const sides = (['borrower', 'lender'] as const).filter((side) => held[side]);

  /** One side's limits as this viewer reads them. */
  function limitsText(side: 'borrower' | 'lender'): string {
    const caps = side === 'borrower' ? s.borrower : s.lender;
    if (caps.enabled) return capsLine(side, caps);
    if (!held[side]) return a.otherOff;
    return setByEarlierHolder(caps, address) ? a.earlierHolder : a.off;
  }

  return (
    <section className="card" data-testid="auto-extend" data-state="ready" data-band={band.kind}>
      {header}
      <p className="muted">{a.lede}</p>
      {s.paused ? <Banner kind="warn">{a.paused}</Banner> : null}
      {!s.switchOn ? <Banner kind="warn">{a.switchOff}</Banner> : <p className="muted">{a.anyoneMay}</p>}
      {s.window && phase ? (
        <p>
          {phase === 'before'
            ? a.windowBefore(formatDateTime(s.window.opensAt), formatDateTime(s.window.closesAt))
            : phase === 'open'
              ? a.windowOpen(formatDateTime(s.window.closesAt))
              : a.windowClosed(formatDateTime(s.window.closesAt))}
        </p>
      ) : null}
      <p className="muted">{a.blockers}</p>
      <dl className="kv">
        {(['borrower', 'lender'] as const).map((side) => {
          const label = side === 'borrower' ? a.borrowerLimits : a.lenderLimits;
          return (
            <div key={side}>
              <dt>{held[side] ? a.yours(label) : label}</dt>
              <dd>{limitsText(side)}</dd>
            </div>
          );
        })}
      </dl>
      {s.borrowerPending ? (
        <Banner kind="info">
          {a.pendingRaise(
            formatDateTime(s.borrowerPending.at),
            formatBpsAsPercent(s.borrowerPending.caps.maxRateBps),
            formatDateTime(s.borrowerPending.caps.maxNewExpiry),
          )}
        </Banner>
      ) : null}
      <p>
        {band.kind === 'overlap'
          ? a.bandOverlap(formatBpsAsPercent(band.minRateBps), formatBpsAsPercent(band.maxRateBps), formatDateTime(band.latestEnd))
          : band.kind === 'noOverlap'
            ? a.bandNoOverlap
            : band.kind === 'endTooEarly'
              ? a.bandEndTooEarly(formatDateTime(band.currentEnd))
              : a.bandMissing}
      </p>
      <p data-testid="auto-extend-preview" data-preview={s.preview.kind}>
        {previewText(s.preview, s.now)}
      </p>
      {holdsBorrower && s.preview.kind === 'runs' && !s.paused ? (
        // Keyed by the terms, so a receipt reviewed for one rate and term is
        // never confirmed after the poll has moved them.
        <ExtendNow
          key={`${s.preview.rateBps}:${s.preview.durationDays}`}
          loanId={loanId}
          preview={s.preview}
          now={s.now}
          busy={busy}
          setBusy={setBusy}
          onDone={setExtendDone}
        />
      ) : null}
      {extendDone ? <Banner kind="info">{extendDone}</Banner> : null}
      {sides.map((side) => (
        // Keyed by who is editing which side: a draft typed for one wallet
        // or one side must never be submitted as another's consent.
        <LimitsEditor
          key={`${readChain.chainId}:${address?.toLowerCase() ?? ''}:${side}`}
          loanId={loanId}
          side={side}
          state={s}
          meta={meta}
          busy={busy}
          setBusy={setBusy}
        />
      ))}
      {holdsBorrower ? (
        <>
          <TermEditor
            key={`${readChain.chainId}:${address?.toLowerCase() ?? ''}:term`}
            loanId={loanId}
            state={s}
            busy={busy}
            setBusy={setBusy}
          />
          {reservePanel(!s.paused ? 'open' : 'closed', phase ?? 'noWindow')}
        </>
      ) : (
        <>
          <p className="muted">{a.lenderFunding}</p>
          {leftover}
        </>
      )}
      {outcomeBanner}
    </section>
  );
}
