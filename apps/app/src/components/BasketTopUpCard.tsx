/**
 * #4537 A4 — the loan page's top-up card for a basket loan.
 *
 * For the holder of an open basket loan's borrower position it states, as
 * read at one block, the loan's assets (and which are priced), the asset its
 * collateral reserve holds, what is reserved, the top-up levels and what a
 * top-up run now would move. It then takes the owner through the steps one
 * decision at a time, each reviewed before it is signed: choose the reserve
 * asset, add to the reserve, set the levels; and turn the top-up off or take
 * the reserve back into the vault's free balance.
 *
 * Which step is open is the shared rule (`@vaipakam/lib/basketTopUp`); the
 * contract stays the authority and its own refusal is what the reader sees.
 * The card shows nothing for a loan with one collateral asset.
 */
import { useState } from 'react';
import { Layers } from 'lucide-react';
import { usePublicClient, useWalletClient } from 'wagmi';
import { useQueryClient } from '@tanstack/react-query';
import type { Address, Log, PublicClient } from 'viem';
import {
  COLLATERAL_RESERVE_KIND,
  formatHealthFactor,
  parseHealthFactor,
  topUpBoundsRefusal,
  topUpInstructionInput,
  topUpSteps,
  type TopUpLeg,
  type TopUpStep,
} from '@vaipakam/lib/basketTopUp';
import { refillLive, refillStatus } from '@vaipakam/lib/reserveRefillView';
import { copy } from '../content/copy';
import { ConfirmReceipt } from './ConfirmReceipt';
import { ReserveWithdraw, exactAmountText } from './AutoExtendCard';
import { useActiveChain } from '../chain/useActiveChain';
import { useDiamondWrite, useTermsBlockNonExitWrites } from '../contracts/diamond';
import { ensureAllowance, useTokenMeta } from '../contracts/erc20';
import { type ApprovalFlow, withApprovals } from '../contracts/approvalFlow';
import { assertErc20BalanceLive, assertPositionNftHeldLive } from '../contracts/preflights';
import { readLoanLive } from '../contracts/loanLive';
import { creatorVaultAddress } from '../contracts/offerPostProof';
import { readTxValidUntil } from '../contracts/txDeadline';
import { signReserveProof } from '../contracts/vaultFundingProof';
import { assertRecipientNotBarredLive } from '../data/sanctions';
import { ownFundingVerdict, useProtectedAccount } from '../data/protectedAccount';
import { COLLATERAL_RESERVE, assertBorrowingReviewed } from '../data/autoExtend';
import {
  collateralFunded,
  reserveLegSet,
  topUpCalls,
  topUpCleared,
  topUpFund,
  topUpLevelsSet,
  useBasketTopUp,
  type BasketTopUpRead,
} from '../data/basketTopUp';
import { useReserveRefill } from '../data/reserveRefill';
import { captureTxError } from '../lib/errors';
import { formatTokenAmount, parseExactUnits, shortAddress } from '../lib/format';

type Meta = { decimals: number; symbol: string } | undefined;
type Mode = 'leg' | 'fund' | 'arm' | 'clear';

const b = copy.basketTopUp;

/** The `StandingInstructionSkipped` reason codes `LibStandingInstructions`
 *  names, in words. The protocol's own plan gives the code; a code this
 *  app does not name is stated as a code, never guessed. */
const SKIP_REASON: Readonly<Record<number, Exclude<keyof typeof b.skip, 'other'>>> = {
  1: 'holderChanged',
  2: 'reserveEmpty',
  3: 'reserveShort',
  4: 'loanBusy',
  5: 'priceUnavailable',
  6: 'paused',
  7: 'accountLocked',
  8: 'notConsolidated',
  9: 'legRefused',
  10: 'sanctioned',
  11: 'notCalm',
  12: 'noCheckpoint',
  13: 'cannotCover',
  14: 'topUpFirst',
  15: 'newlyHeld',
  16: 'onePriceSource',
};

/** Why the protocol's plan says a top-up run now would move nothing. */
export function skipReasonText(reason: number): string {
  const key = SKIP_REASON[reason];
  return key === undefined ? b.skip.other(String(reason)) : b.skip[key];
}

function amountText(amount: bigint, meta: Meta): string {
  return meta ? `${formatTokenAmount(amount, meta.decimals)} ${meta.symbol}` : copy.claims.row.amountLoadingInline;
}

function Banner({ kind, children }: { kind: 'info' | 'danger'; children: React.ReactNode }) {
  return (
    <div className={`banner banner-${kind}`} role={kind === 'danger' ? 'alert' : 'status'} style={{ marginTop: 12 }}>
      <span className="banner-body">{children}</span>
    </div>
  );
}

function closedText(step: TopUpStep): string | null {
  return step.open ? null : b.closed[step.why];
}

/** One asset of the basket, with whether it is priced. */
function LegLine({ leg }: { leg: TopUpLeg }) {
  const meta = useTokenMeta(leg.asset).data;
  const amount = amountText(leg.amount, meta);
  return <li>{leg.priced === true ? b.leg(amount) : leg.priced === false ? b.legUnpriced(amount) : b.legPriceUnread(amount)}</li>;
}

/** A leg as a choice in the reserve-asset picker. */
function LegChoice({ leg, checked, onPick, disabled }: { leg: TopUpLeg; checked: boolean; onPick: () => void; disabled: boolean }) {
  const meta = useTokenMeta(leg.asset).data;
  return (
    <label className="cluster" style={{ gap: 8 }}>
      <input type="radio" name="basket-reserve-leg" checked={checked} onChange={onPick} disabled={disabled} />
      <span>{meta?.symbol ?? shortAddress(leg.asset)}</span>
    </label>
  );
}

export function BasketTopUpCard({
  loanId,
  holdsBorrower,
  active,
  lendingAsset,
  busy,
  setBusy,
}: {
  loanId: number;
  holdsBorrower: boolean;
  active: boolean;
  lendingAsset: Address;
  busy: boolean;
  setBusy: (b: boolean) => void;
}) {
  const read = useBasketTopUp({ loanId, holdsBorrowerPosition: holdsBorrower, active, lendingAsset });
  // A loan with one collateral asset, or a read still in flight: nothing to
  // say yet, so nothing is drawn (most loans are not baskets).
  if (read.data === null) return null;
  if (read.data === undefined) {
    return read.isError ? (
      <section className="card" data-testid="basket-topup">
        <h3 className="card-title">{b.title}</h3>
        <p className="muted">{b.unavailable}</p>
      </section>
    ) : null;
  }
  return <BasketTopUpBody loanId={loanId} read={read.data} busy={busy} setBusy={setBusy} />;
}

/** Funding is closed for now: why, and always the way back to the other
 *  steps, which a closed funding step never blocks. */
export function BlockedFunding({ text, busy, onBack, onRetry }: { text: string; busy: boolean; onBack: () => void; onRetry?: () => void }) {
  return (
    <div className="stack" style={{ gap: 8, marginTop: 8 }}>
      <p className="muted">{text}</p>
      <div className="cluster" style={{ gap: 8 }}>
        <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={onBack}>
          {copy.common.back}
        </button>
        {onRetry ? (
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={onRetry}>
            {copy.basketTopUp.retryRead}
          </button>
        ) : null}
      </div>
    </div>
  );
}

function BasketTopUpBody({
  loanId,
  read,
  busy,
  setBusy,
}: {
  loanId: number;
  read: BasketTopUpRead;
  busy: boolean;
  setBusy: (b: boolean) => void;
}) {
  const { address, walletChain, onSupportedChain } = useActiveChain();
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const { data: walletClient } = useWalletClient();
  const { write } = useDiamondWrite();
  const termsVerdict = useTermsBlockNonExitWrites();
  const protection = useProtectedAccount();
  const fundingVerdict = ownFundingVerdict(protection.data, protection.isError);
  const queryClient = useQueryClient();
  const { facts, bounds, topUpNow, topUpSkipNow } = read;
  const steps = topUpSteps(facts, address ?? '');
  const reserveMeta = useTokenMeta(facts.reserveLeg ?? undefined);
  const meta = reserveMeta.data;

  const [mode, setMode] = useState<Mode | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [pick, setPick] = useState<Address | null>(null);
  const [amountInput, setAmountInput] = useState('');
  const [triggerInput, setTriggerInput] = useState('');
  const [targetInput, setTargetInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  // #4534 — naming another asset ends a refill rule: said before the pick.
  const refill = useReserveRefill(loanId, mode === 'leg').data;
  const legEndsRefill = refill?.kind === 'ready' && refillLive(refillStatus(refill));

  const parsedAmount = meta ? parseExactUnits(amountInput, meta.decimals) : 'invalid';
  const amount = typeof parsedAmount === 'bigint' && parsedAmount > 0n ? parsedAmount : null;
  const trigger = parseHealthFactor(triggerInput);
  const target = parseHealthFactor(targetInput);
  const boundsRefusal = trigger !== null && target !== null ? topUpBoundsRefusal(trigger, target, bounds) : null;
  const pickedLeg = facts.legs.find((l) => pick !== null && l.asset.toLowerCase() === pick.toLowerCase()) ?? null;
  const pickedMeta = useTokenMeta(pickedLeg?.asset).data;

  function refresh() {
    void queryClient.invalidateQueries({ queryKey: ['loanLive'] });
    void queryClient.invalidateQueries({ queryKey: ['extendReserve'] });
  }

  function open(next: Mode) {
    setMode(next);
    setConfirming(false);
    setError(null);
    setDone(null);
  }

  /** The checks every step takes before it asks for a signature: the wallet
   *  still holds the borrower position, the loan still counts in the
   *  borrowing this card shows, and (for a step that opens or adds) it is
   *  current on the Terms. */
  async function preflight(owner: Address, diamond: Address, needsTerms: boolean) {
    if (needsTerms) {
      const terms = await termsVerdict();
      if (terms !== 'ok') throw new Error(terms === 'unknown' ? copy.errors.termsCheckUnavailable : copy.errors.termsNotAccepted);
    }
    const loan = await readLoanLive(publicClient as PublicClient, diamond, loanId);
    await assertPositionNftHeldLive({
      publicClient: publicClient as PublicClient,
      diamondAddress: diamond,
      tokenId: String(loan.borrowerTokenId),
      expectedOwner: owner,
    });
    await assertBorrowingReviewed({ client: publicClient as PublicClient, diamond }, loanId, facts.borrowingId);
  }

  async function run() {
    await withApprovals({ setError, setBusy }, runSteps);
  }

  async function runSteps(flow: ApprovalFlow) {
    if (!address || !walletChain || !publicClient || !mode) return;
    const owner = address as Address;
    const diamond = walletChain.diamondAddress as Address;
    // What each receipt below is read for: this loan's borrowing alone.
    const step = { diamond, owner, borrowingId: facts.borrowingId, loanId: BigInt(loanId) };
    setConfirming(false);
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      if (mode === 'leg') {
        if (!pickedLeg) return;
        await preflight(owner, diamond, true);
        // One call: names the borrowing shown, or the loan when it is in none
        // (which opens one for it), and names the asset the collateral reserve will hold.
        const call = topUpCalls.setReserveLeg(facts.borrowingId, BigInt(loanId), pickedLeg.asset as Address);
        const { receipt } = await write(flow, call.functionName, call.args);
        const set = reserveLegSet(receipt.logs as Log[], step);
        setDone(set && pickedMeta && set.asset.toLowerCase() === pickedLeg.asset.toLowerCase() ? b.legSaved(pickedMeta.symbol) : b.legSavedUnread);
      } else if (mode === 'fund') {
        if (amount === null || !facts.reserveLeg || !walletClient) return;
        if (fundingVerdict.kind !== 'open') {
          throw new Error(
            fundingVerdict.kind === 'retired' ? copy.autoExtend.reserve.retired(shortAddress(fundingVerdict.controller)) : copy.autoExtend.reserve.protectionUnknown,
          );
        }
        await preflight(owner, diamond, true);
        await assertRecipientNotBarredLive(publicClient, diamond, owner);
        const asset = facts.reserveLeg as Address;
        await assertErc20BalanceLive({ publicClient, token: asset, owner, amount, symbol: meta?.symbol });
        await ensureAllowance({ flow, publicClient, walletClient, token: asset, owner, spender: diamond, amount });
        // #3379 B3 part 2c-3a — the reserve is set aside only under the
        // owner's own `Reserve` commitment, signed in its vault's domain with
        // the transaction's deadline. One value is signed and sent; its asset
        // is the reserve's named leg, as the loan names no single collateral.
        const fund = topUpFund(facts.borrowingId, BigInt(loanId), asset, amount);
        const validUntil = await readTxValidUntil(publicClient);
        const vault = await creatorVaultAddress(publicClient, diamond, owner);
        await assertBorrowingReviewed({ client: publicClient, diamond }, loanId, facts.borrowingId);
        const proof = await signReserveProof({ flow, walletClient, owner, chainId: walletChain.chainId, vault, deadline: validUntil }, fund);
        const call = topUpCalls.fund(fund, proof);
        const { receipt } = await write(flow, call.functionName, call.args);
        const funded = collateralFunded(receipt.logs as Log[], step, asset);
        setAmountInput('');
        setDone(funded && meta ? b.added(exactAmountText(funded.amount, meta), exactAmountText(funded.reserved, meta)) : b.addedUnread);
      } else if (mode === 'arm') {
        if (trigger === null || target === null || boundsRefusal !== null) return;
        await preflight(owner, diamond, true);
        const call = topUpCalls.arm(facts.borrowingId, BigInt(loanId), topUpInstructionInput(trigger, target));
        const { receipt } = await write(flow, call.functionName, call.args);
        const levels = topUpLevelsSet(receipt.logs as Log[], step);
        setDone(levels ? b.levelsSaved(formatHealthFactor(levels.trigger), formatHealthFactor(levels.target)) : b.levelsSavedUnread);
      } else {
        await preflight(owner, diamond, false);
        const call = topUpCalls.clear(facts.borrowingId);
        const { receipt } = await write(flow, call.functionName, call.args);
        setDone(topUpCleared(receipt.logs as Log[], step) ? b.cleared : b.clearedUnread);
      }
      setMode(null);
    } catch (err) {
      setError(captureTxError(err));
    } finally {
      setBusy(false);
      refresh();
    }
  }

  const levelsText =
    facts.triggerHf === 0n ? b.levelsNone : b.levels(formatHealthFactor(facts.triggerHf), formatHealthFactor(facts.targetHf));
  // The next step the owner has not taken yet, offered first.
  const next: Mode | null =
    facts.reserveLeg === null && steps.leg.open
      ? 'leg'
      : facts.reserved === 0n && steps.fund.open
        ? 'fund'
        : facts.triggerHf === 0n && steps.arm.open
          ? 'arm'
          : null;
  const actions: { mode: Mode; step: TopUpStep; label: string }[] = [
    { mode: 'leg', step: steps.leg, label: b.steps.leg },
    { mode: 'fund', step: steps.fund, label: b.steps.fund },
    { mode: 'arm', step: steps.arm, label: b.steps.arm },
    { mode: 'clear', step: steps.clear, label: b.steps.clear },
  ];
  const firstClosed = closedText(steps.leg.open ? steps.fund : steps.leg) ?? closedText(steps.arm);

  return (
    <section className="card" data-testid="basket-topup" data-step={mode ?? next ?? 'none'}>
      <h3 className="card-title cluster" style={{ gap: 8 }}>
        <Layers aria-hidden size={18} />
        {b.title}
      </h3>
      <p className="muted">{b.lede}</p>

      <h4 style={{ margin: '12px 0 4px' }}>{b.factsTitle}</h4>
      <ul style={{ margin: '4px 0', paddingLeft: 18 }}>
        {facts.legs.map((l) => (
          <LegLine key={l.asset} leg={l} />
        ))}
        <li>{facts.reserveLeg === null ? b.reserveLegNone : b.reserveLeg(meta?.symbol ?? shortAddress(facts.reserveLeg))}</li>
        {facts.reserveLeg !== null ? <li>{b.reserved(amountText(facts.reserved, meta))}</li> : null}
        <li>{levelsText}</li>
      </ul>
      <p className="muted">
        {topUpNow && topUpNow.amount > 0n
          ? b.runNow(amountText(topUpNow.amount, meta), formatHealthFactor(topUpNow.healthFactor))
          : topUpSkipNow
            ? b.runNowSkipped(skipReasonText(topUpSkipNow.reason))
            : b.runNowNone}
      </p>
      <p className="muted">{b.whoRuns}</p>
      <p className="muted">{b.readAt(read.block.toString())}</p>

      {mode === null ? (
        <>
          {firstClosed && !steps.leg.open && !steps.fund.open && !steps.arm.open ? <p className="muted">{firstClosed}</p> : null}
          <div className="cluster" style={{ gap: 8, marginTop: 8 }}>
            {actions
              .filter((a) => a.step.open)
              .map((a) => (
                <button
                  key={a.mode}
                  type="button"
                  className={a.mode === next ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'}
                  disabled={busy || !onSupportedChain}
                  onClick={() => open(a.mode)}
                >
                  {a.label}
                </button>
              ))}
          </div>
        </>
      ) : null}

      {mode === 'leg' ? (
        confirming && pickedLeg ? (
          <ConfirmReceipt
            busy={busy}
            confirmLabel={b.steps.leg}
            onBack={() => setConfirming(false)}
            onConfirm={() => void run()}
            disabled={!onSupportedChain}
            data={{ ...b.receiptLeg, youReceive: b.receiptLeg.youReceive(pickedMeta?.symbol ?? shortAddress(pickedLeg.asset)) }}
          />
        ) : (
          <fieldset className="stack" style={{ gap: 8, marginTop: 8, border: 0, padding: 0 }}>
            <legend>{b.pickLeg}</legend>
            <p className="muted">{b.pickLegHint}</p>
            {legEndsRefill ? <Banner kind="info">{copy.reserveRefill.legWarning}</Banner> : null}
            {steps.legChoices.map((l) => (
              <LegChoice key={l.asset} leg={l} checked={pick !== null && pick.toLowerCase() === l.asset.toLowerCase()} onPick={() => setPick(l.asset as Address)} disabled={busy} />
            ))}
            <div className="cluster" style={{ gap: 8 }}>
              <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setMode(null)}>
                {copy.common.back}
              </button>
              <button type="button" className="btn btn-primary btn-sm" disabled={busy || pickedLeg === null} onClick={() => setConfirming(true)}>
                {b.reviewLeg}
              </button>
            </div>
          </fieldset>
        )
      ) : null}

      {mode === 'fund' ? (
        fundingVerdict.kind === 'retired' ? (
          <BlockedFunding text={copy.autoExtend.reserve.retired(shortAddress(fundingVerdict.controller))} busy={busy} onBack={() => setMode(null)} />
        ) : fundingVerdict.kind === 'unread' ? (
          <BlockedFunding
            text={protection.isFetching ? b.loading : copy.autoExtend.reserve.protectionUnknown}
            busy={busy}
            onBack={() => setMode(null)}
            onRetry={protection.isFetching ? undefined : () => void protection.refetch()}
          />
        ) : confirming && amount !== null && meta ? (
          <ConfirmReceipt
            busy={busy}
            confirmLabel={b.steps.fund}
            onBack={() => setConfirming(false)}
            onConfirm={() => void run()}
            disabled={!onSupportedChain}
            data={{
              ...b.receiptAdd,
              youReceive: b.receiptAdd.youReceive(exactAmountText(amount, meta)),
              youLock: `${b.receiptAdd.youLock(exactAmountText(amount, meta))} ${copy.autoExtend.reserve.releaseRule}`,
              fees: b.receiptAdd.fees(exactAmountText(amount, meta)),
            }}
          />
        ) : (
          <div className="cluster" style={{ alignItems: 'flex-end', gap: 8, marginTop: 8 }}>
            <label className="stack" style={{ gap: 4 }}>
              <span>{b.amount(meta?.symbol ?? '')}</span>
              <input className="input" inputMode="decimal" value={amountInput} disabled={busy} onChange={(e) => setAmountInput(e.target.value)} />
            </label>
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setMode(null)}>
              {copy.common.back}
            </button>
            <button type="button" className="btn btn-primary btn-sm" disabled={busy || amount === null || !meta} onClick={() => setConfirming(true)}>
              {b.reviewAdd}
            </button>
          </div>
        )
      ) : null}

      {mode === 'arm' ? (
        confirming && trigger !== null && target !== null && boundsRefusal === null ? (
          <ConfirmReceipt
            busy={busy}
            confirmLabel={b.steps.arm}
            onBack={() => setConfirming(false)}
            onConfirm={() => void run()}
            disabled={!onSupportedChain}
            data={{ ...b.receiptLevels, youLock: b.receiptLevels.youLock(formatHealthFactor(trigger), formatHealthFactor(target)) }}
          />
        ) : (
          <div className="stack" style={{ gap: 8, marginTop: 8 }}>
            <p className="muted">
              {b.bounds(
                formatHealthFactor(bounds.triggerMinHf),
                formatHealthFactor(bounds.triggerMaxHf),
                formatHealthFactor(bounds.targetMaxHf),
                formatHealthFactor(bounds.minMarginHf),
              )}
            </p>
            <label className="stack" style={{ gap: 4 }}>
              <span>{b.trigger}</span>
              <input className="input" inputMode="decimal" value={triggerInput} disabled={busy} onChange={(e) => setTriggerInput(e.target.value)} />
            </label>
            <label className="stack" style={{ gap: 4 }}>
              <span>{b.target}</span>
              <input className="input" inputMode="decimal" value={targetInput} disabled={busy} onChange={(e) => setTargetInput(e.target.value)} />
            </label>
            {triggerInput !== '' && targetInput !== '' && (trigger === null || target === null) ? (
              <p className="field-error" role="alert">{b.boundsBad.unreadable}</p>
            ) : boundsRefusal === 'triggerLow' ? (
              <p className="field-error" role="alert">{b.boundsBad.triggerLow(formatHealthFactor(bounds.triggerMinHf))}</p>
            ) : boundsRefusal === 'triggerHigh' ? (
              <p className="field-error" role="alert">{b.boundsBad.triggerHigh(formatHealthFactor(bounds.triggerMaxHf))}</p>
            ) : boundsRefusal === 'marginShort' ? (
              <p className="field-error" role="alert">{b.boundsBad.marginShort(formatHealthFactor(bounds.minMarginHf))}</p>
            ) : boundsRefusal === 'targetHigh' ? (
              <p className="field-error" role="alert">{b.boundsBad.targetHigh(formatHealthFactor(bounds.targetMaxHf))}</p>
            ) : null}
            <div className="cluster" style={{ gap: 8 }}>
              <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setMode(null)}>
                {copy.common.back}
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={busy || trigger === null || target === null || boundsRefusal !== null}
                onClick={() => setConfirming(true)}
              >
                {b.reviewLevels}
              </button>
            </div>
          </div>
        )
      ) : null}

      {mode === 'clear' ? (
        <div className="cluster" style={{ gap: 8, marginTop: 8 }}>
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setMode(null)}>
            {copy.common.back}
          </button>
          <button type="button" className="btn btn-primary btn-sm" disabled={busy || !onSupportedChain} onClick={() => void run()}>
            {busy ? b.clearing : b.clear}
          </button>
        </div>
      ) : null}

      {done ? <Banner kind="info">{done}</Banner> : null}
      {error ? <Banner kind="danger">{error}</Banner> : null}

      {steps.withdraw.open && facts.reserveLeg !== null ? (
        <div style={{ marginTop: 16 }}>
          <h4 style={{ margin: '0 0 4px' }}>{b.withdrawTitle}</h4>
          <ReserveWithdraw
            borrowingId={facts.borrowingId}
            kind={COLLATERAL_RESERVE}
            reserved={facts.reserved}
            meta={meta}
            metaFailed={reserveMeta.isError}
            busy={busy}
            setBusy={(v) => {
              setBusy(v);
              if (!v) refresh();
            }}
          />
        </div>
      ) : null}
    </section>
  );
}

/** Kept in step with the shared rule's reserve kind. */
void (COLLATERAL_RESERVE === COLLATERAL_RESERVE_KIND);
