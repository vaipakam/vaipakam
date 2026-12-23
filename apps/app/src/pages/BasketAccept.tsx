/**
 * #4537 part F — the basket accept screen (`/basket-accept?offer=N&chain=C`).
 *
 * A basket offer is accepted here, never in the single accept flow: the
 * contract refuses a basket offer on every other route. The Offer Book
 * routes a basket row here (`offerAcceptPath`).
 *
 * - Accepting a LENDER's basket offer, the user borrows: they choose two or
 *   three of the assets the lender named and the amount of each, and each
 *   leg's lowest accepted liquidation line is set to the line that asset
 *   opens at now (`basketLegOpeningCap`), never typed and never anything
 *   else.
 * - Accepting a BORROWER's basket offer, the user lends: the borrower's
 *   assets and amounts are fixed, and the user may set their own cap per
 *   asset (empty = the tier's cap alone).
 *
 * Shown before signing, read from the chain: the loan's terms, each leg's
 * cap and line now, and what the chain answers for exactly these legs at
 * this principal (borrowing power and opening health factor, or the reason
 * it would refuse). What it cannot show is stated: the per-leg access check
 * has no preview for a stored basket offer.
 *
 * One decision at a time is the borrow wizard's shape (part F's later
 * piece); this screen takes one offer that the user already chose.
 */
import { useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { formatUnits, type Address } from 'viem';
import { usePublicClient, useWalletClient } from 'wagmi';
import { useQueryClient } from '@tanstack/react-query';
import { useActiveChain } from '../chain/useActiveChain';
import { getSupportedChain } from '../chain/chains';
import { DIAMOND_ABI_VIEM, useDiamondWrite } from '../contracts/diamond';
import { ensureAllowance, useTokenMeta } from '../contracts/erc20';
import { type ApprovalFlow, withApprovals } from '../contracts/approvalFlow';
import { assertAssetNotPausedLive, assertErc20BalanceLive } from '../contracts/preflights';
import { assertWalletNotSanctionedLive } from '../data/sanctions';
import { readLiveProtocolFees, useProtocolFees } from '../data/fees';
import { formatLifRate, sameLifTerms } from '../lib/initiationFee';
import {
  exactUnitsOrNull,
  formatBpsAsPercent,
  formatDurationDays,
  formatTokenAmount,
  formatTokenAmountExact,
} from '../lib/format';
import { captureTxError } from '../lib/errors';
import { flowDisabled } from '../lib/killSwitch';
import { makeStepper, readAllowance, plannedApprovePrompts, type SubmitProgress } from '../lib/submitProgress';
import { useReviewConsent } from '../hooks/useReviewConsent';
import { copy } from '../content/copy';
import { FlowDoneCard, ReviewFooter } from '../components/FlowFinish';
import { LifecycleTermsList } from '../components/LifecycleTermsList';
import { TokenScreenBanner } from '../components/TokenScreenBanner';
import { cadenceText, lifecycleFromOffer } from '../contracts/acceptReview';
import { basketScreenTargets, useTokenScreen } from '../contracts/acceptTokenScreen';
import { basketPreviewBlocker, useBasketAcceptSigning } from '../contracts/useBasketAcceptTerms';
import {
  BASKET_MAX_LEGS,
  borrowerPickRefusal,
  borrowerSignedLegs,
  lenderCapFor,
  legsBelowOfferBound,
  lenderSignedLegs,
  parseCapPercent,
  type BorrowerPick,
  type ReviewedBasketAccept,
  type SignedBasketLeg,
} from '../contracts/basketAccept';
import {
  useBasketOfferLive,
  useBasketAcceptPreview,
  useLegOpeningFigures,
} from '../data/basketAcceptReview';
import { hfText } from '../components/RefinanceCarryCard';
import { acceptLoanStep } from '../data/networkFeeConfirm';

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** A 1e18 numeraire figure with its unit. */
function numeraireText(value: bigint, symbol: string | null): string {
  const n = Number(formatUnits(value, 18)).toLocaleString(undefined, { maximumFractionDigits: 2 });
  return symbol ? `${n} ${symbol}` : n;
}

export function BasketAccept() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { address, walletChain, readChain, isConnected } = useActiveChain();
  const { data: walletClient } = useWalletClient();
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const { write } = useDiamondWrite();
  const { sign } = useBasketAcceptSigning();
  const fees = useProtocolFees();
  const queryClient = useQueryClient();
  const killed = flowDisabled('accept-offer');

  const offerParam = searchParams.get('offer');
  const offerId =
    offerParam !== null && /^\d+$/.test(offerParam.trim()) ? Number(offerParam.trim()) : undefined;
  const chainParam = searchParams.get('chain');
  const otherChain =
    chainParam !== null && Number(chainParam) !== readChain.chainId ? Number(chainParam) : null;

  const offer = useBasketOfferLive(otherChain === null ? offerId : undefined);
  const o = offer.data;
  const acceptorLends = o !== undefined && o.offerType !== 0;
  const legs = o?.legs ?? [];

  // Fixed hook count: the loan asset and three leg slots.
  const lendingMeta = useTokenMeta(o?.lendingAsset);
  const legMeta = [useTokenMeta(legs[0]?.asset), useTokenMeta(legs[1]?.asset), useTokenMeta(legs[2]?.asset)];

  // The acceptor's inputs, per offer leg (offer order).
  const [picked, setPicked] = useState<boolean[]>([false, false, false]);
  const [amounts, setAmounts] = useState<string[]>(['', '', '']);
  const [caps, setCaps] = useState<string[]>(['', '', '']);
  const [step, setStep] = useState<'review' | 'done'>('review');
  const [progress, setProgress] = useState<SubmitProgress | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<`0x${string}` | null>(null);
  // The rate acknowledgement holds only for the rate and band it was given
  // on: a moved rate or average voids it.
  const [rateAckOn, setRateAckOn] = useState<string | null>(null);
  const submitLock = useRef(false);

  const parsedCaps = legs.map((_, i) => parseCapPercent(caps[i] ?? ''));
  const capsValid = parsedCaps.every((c) => c !== undefined);
  const capsBps = parsedCaps.map((c) => (c === undefined ? null : c));

  // A borrower's picks: each picked leg with a parsed amount.
  const picks: BorrowerPick[] = [];
  let amountsValid = true;
  legs.forEach((l, i) => {
    if (!picked[i]) return;
    const decimals = legMeta[i]?.data?.decimals;
    const raw = decimals === undefined ? null : exactUnitsOrNull(amounts[i] ?? '', decimals);
    if (raw === null || raw <= 0n) {
      amountsValid = false;
      return;
    }
    picks.push({ asset: l.asset, amount: raw });
  });
  const pickedCount = picked.filter((p, i) => p && i < legs.length).length;
  const pickRefusal = acceptorLends
    ? null
    : pickedCount < 2
      ? 'tooFew'
      : pickedCount > BASKET_MAX_LEGS
        ? 'tooMany'
        : !amountsValid
          ? 'noAmount'
          : borrowerPickRefusal(legs, picks);

  // Each offer leg's figures now, at the lender cap the opening reads.
  const figures = useLegOpeningFigures(
    legs.map((l) => ({
      asset: l.asset,
      lenderCapBps: lenderCapFor(l.asset, legs, acceptorLends, capsBps),
    })),
  );
  const figuresOf = (asset: Address) => {
    const i = legs.findIndex((l) => sameAddress(l.asset, asset));
    const f = figures[i];
    return f && f.state === 'read' ? f.figures : null;
  };

  // The legs the user would sign, once every input and figure is in.
  const signedLegs: SignedBasketLeg[] | null = (() => {
    if (!o || !o.isBasket) return null;
    if (acceptorLends) return capsValid ? lenderSignedLegs(legs, capsBps) : null;
    if (pickRefusal !== null) return null;
    if (picks.some((p) => figuresOf(p.asset) === null)) return null;
    return borrowerSignedLegs(legs, picks, (a) => figuresOf(a)!.lineBps);
  })();

  // The chain's preview of this accept, by the accept's own code: the
  // opening verdict and line bounds for exactly the legs being signed, and
  // each leg's risk-access block for the offer's holder and this wallet.
  const verdictInput = signedLegs && signedLegs.every((l) => figuresOf(l.asset) !== null) ? signedLegs : null;
  const verdict = useBasketAcceptPreview(offerId, address, verdictInput);
  const verdictBlocker = verdict.data ? basketPreviewBlocker(verdict.data) : null;

  // Accepting a borrower's offer: every leg whose line now is below the
  // borrower's own lowest accepted line, named here (the preview reports
  // the first one only); each blocks the signature.
  const belowBound = acceptorLends ? legsBelowOfferBound(legs, (a) => figuresOf(a)?.lineBps ?? null) : [];
  const legSymbol = (asset: Address) =>
    legMeta[legs.findIndex((x) => sameAddress(x.asset, asset))]?.data?.symbol ?? asset;

  const screen = useTokenScreen(
    readChain.chainId,
    o ? basketScreenTargets(o.lendingAsset, (signedLegs ?? legs).map((l) => l.asset)) : [],
  );

  const reviewed: ReviewedBasketAccept | null =
    o && signedLegs && offerId !== undefined
      ? {
          offerId: BigInt(offerId),
          offerType: o.offerType,
          offerCreator: o.creator,
          lendingAsset: o.lendingAsset,
          amount: o.amount,
          interestRateBps: o.interestRateBps,
          durationDays: o.durationDays,
          prepayAsset: o.prepayAsset,
          useFullTermInterest: o.useFullTermInterest,
          allowsPartialRepay: o.allowsPartialRepay,
          allowsPrepayListing: o.allowsPrepayListing,
          periodicInterestCadence: o.periodicInterestCadence,
          offerLegs: legs,
          legs: signedLegs,
        }
      : null;

  const termDays = o ? Number(o.durationDays) : 0;
  const lifPct = fees.lifTerms && o ? formatLifRate(fees.lifTerms, termDays) : '…';
  const feeLine = acceptorLends
    ? copy.fees.lenderYieldFee(formatBpsAsPercent(fees.treasuryFeeBps))
    : copy.fees.borrowerLIF(lifPct);

  const consent = useReviewConsent([
    // The consent belongs to one wallet on one network: a switch of either
    // clears it (the acceptor the signature binds is the wallet).
    address ? address.toLowerCase() : null,
    walletChain?.chainId ?? null,
    reviewed
      ? JSON.stringify(reviewed, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))
      : null,
    verdict.data
      ? JSON.stringify(verdict.data, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))
      : null,
    screen.fingerprint,
    o?.rateWarning ? JSON.stringify(o.rateWarning) : null,
    feeLine,
  ]);

  const own = Boolean(address && o && sameAddress(o.creator, address));
  const busy = progress !== null;
  const verdictClear = verdict.data !== undefined && verdictBlocker === null && !verdict.isError;
  // Every amount the user signs must be readable: the loan asset and each
  // asset in the basket being signed. A token whose name or decimals
  // cannot be read blocks the signature, never a "…" amount signed.
  const rateAckKey = o?.rateWarning
    ? `${address?.toLowerCase() ?? ''}:${walletChain?.chainId ?? ''}:${o.interestRateBps}:${o.rateWarning.above}:${o.rateWarning.averageBps}`
    : null;
  const rateAck = rateAckKey !== null && rateAckOn === rateAckKey;
  const metaReady =
    lendingMeta.data !== undefined &&
    (signedLegs ?? []).every(
      (l) => legMeta[legs.findIndex((x) => sameAddress(x.asset, l.asset))]?.data !== undefined,
    );
  const metaFailed =
    lendingMeta.isError ||
    (signedLegs ?? []).some(
      (l) => legMeta[legs.findIndex((x) => sameAddress(x.asset, l.asset))]?.isError === true,
    );
  const canSign =
    !killed &&
    metaReady &&
    (o?.rateWarning == null || rateAck) &&
    !busy &&
    isConnected &&
    walletChain?.chainId === readChain.chainId &&
    o !== undefined &&
    o.open &&
    o.isBasket &&
    o.basketsEnabled &&
    !own &&
    reviewed !== null &&
    o.rateRefusal === null &&
    belowBound.length === 0 &&
    verdictClear &&
    screen.ok &&
    fees.ready &&
    consent.given;

  async function submit() {
    await withApprovals(
      {
        setError: setSubmitError,
        setBusy: (on) => {
          submitLock.current = on;
          setProgress(on ? { kind: 'approve', current: 0, total: 0 } : null);
        },
      },
      submitSteps,
    );
  }

  async function submitSteps(flow: ApprovalFlow) {
    if (submitLock.current || !reviewed || !o || offerId === undefined) return;
    if (!address || !walletChain || !walletClient || !publicClient) {
      setSubmitError(copy.wallet.connectFirst);
      return;
    }
    submitLock.current = true;
    setSubmitError(null);
    setProgress({ kind: 'sign', current: 0, total: 0 });
    try {
      // What the loan takes from this wallet: the borrower's legs, or the
      // lender's principal.
      const pulls: { token: Address; amount: bigint; symbol: string | undefined }[] = acceptorLends
        ? [{ token: o.lendingAsset, amount: o.amount, symbol: lendingMeta.data?.symbol }]
        : reviewed.legs.map((l) => ({
            token: l.asset,
            amount: l.amount,
            symbol: legMeta[legs.findIndex((x) => sameAddress(x.asset, l.asset))]?.data?.symbol,
          }));
      let total = 2; // the terms signature and the transaction
      for (const p of pulls) {
        const cur = await readAllowance({
          publicClient,
          token: p.token,
          owner: address,
          spender: walletChain.diamondAddress,
        });
        total += plannedApprovePrompts(cur, p.amount);
      }
      const stepper = makeStepper(total, setProgress);
      setProgress({ kind: 'sign', current: 0, total });

      await assertWalletNotSanctionedLive(publicClient, walletChain.diamondAddress, address);
      const creatorFlagged = await publicClient
        .readContract({
          address: walletChain.diamondAddress,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'isSanctionedAddress',
          args: [o.creator],
        })
        .catch(() => false);
      if (creatorFlagged) throw new Error(copy.match.counterpartyBlocked);
      const liveFees = await readLiveProtocolFees(publicClient, walletChain.diamondAddress);
      if (
        liveFees.treasuryFeeBps !== fees.treasuryFeeBps ||
        !sameLifTerms(liveFees.lifTerms, fees.lifTerms)
      ) {
        void queryClient.invalidateQueries({ queryKey: ['protocolFees'] });
        throw new Error(copy.match.termsChanged);
      }

      stepper.next('sign');
      let signed;
      try {
        signed = await sign(flow, {
          offerId: BigInt(offerId),
          consent: consent.given,
          picks: acceptorLends ? undefined : picks,
          capsBps: acceptorLends ? capsBps : undefined,
          expected: reviewed,
          screen: screen.reviewed,
          rateFarAck: rateAck,
        });
      } catch (err) {
        if (err instanceof Error && err.message === copy.match.termsChanged) {
          void queryClient.invalidateQueries({ queryKey: ['basketOfferLive'] });
          void queryClient.invalidateQueries({ queryKey: ['basketLegOpeningCap'] });
          void queryClient.invalidateQueries({ queryKey: ['basketAcceptPreview'] });
        }
        throw err;
      }

      // The opening refuses a paused asset, and an approval succeeds
      // whatever the balance: check both live before any approval mines.
      await Promise.all([
        assertAssetNotPausedLive({
          publicClient,
          diamondAddress: walletChain.diamondAddress,
          asset: o.lendingAsset,
        }),
        ...signed.basket.legs.map((l) =>
          assertAssetNotPausedLive({
            publicClient,
            diamondAddress: walletChain.diamondAddress,
            asset: l.asset,
          }),
        ),
        ...pulls.map((p) =>
          assertErc20BalanceLive({
            publicClient,
            token: p.token,
            owner: address,
            amount: p.amount,
            symbol: p.symbol,
          }),
        ),
      ]);
      for (const p of pulls) {
        await ensureAllowance({
          flow,
          publicClient,
          walletClient,
          token: p.token,
          owner: address,
          spender: walletChain.diamondAddress,
          amount: p.amount,
          onPrompt: () => stepper.next('approve'),
        });
      }
      stepper.next('send');
      const { hash } = await write(flow, 'acceptBasketOffer', [
        BigInt(offerId),
        signed.basket,
        signed.signature,
      ], { loanStep: acceptLoanStep(signed.basket.terms) });
      setTxHash(hash);
      setStep('done');
      void queryClient.invalidateQueries({ queryKey: ['activeOffers'] });
      void queryClient.invalidateQueries({ queryKey: ['myLoans'] });
      void queryClient.invalidateQueries({ queryKey: ['basketOfferLive'] });
    } catch (err) {
      setSubmitError(captureTxError(err));
    } finally {
      setProgress(null);
      submitLock.current = false;
    }
  }

  const t = copy.basketAccept;

  if (otherChain !== null) {
    const target = getSupportedChain(otherChain);
    return (
      <Shell>
        <div className="banner banner-info" role="note">
          <span className="banner-body">
            {copy.match.wrongChainLink(target ? target.name : copy.common.networkFallback(String(otherChain)))}
          </span>
        </div>
      </Shell>
    );
  }
  if (offerId === undefined) {
    return (
      <Shell>
        <p className="muted">{copy.match.offerNotFound}</p>
      </Shell>
    );
  }
  if (offer.isLoading) {
    return (
      <Shell>
        <p className="muted">{t.loading}</p>
      </Shell>
    );
  }
  if (offer.isError || !o) {
    return (
      <Shell>
        <p className="muted">{t.readFailed}</p>
        <button type="button" className="btn btn-secondary" onClick={() => void offer.refetch()}>
          {copy.marketplace.retry}
        </button>
      </Shell>
    );
  }
  if (step === 'done') {
    return (
      <Shell>
        <FlowDoneCard
          title={t.doneTitle}
          body={t.doneBody}
          tx={
            txHash && walletChain
              ? { href: `${walletChain.blockExplorer}/tx/${txHash}`, label: copy.offerFlow.viewTransaction }
              : null
          }
        >
          <div className="cluster" style={{ justifyContent: 'center', marginTop: 4 }}>
            <Link to="/positions" className="btn btn-primary">
              {t.donePositions}
            </Link>
          </div>
        </FlowDoneCard>
      </Shell>
    );
  }
  const blocker = !o.isBasket
    ? t.notBasket
    : !o.open
      ? t.notFound
      : !o.basketsEnabled
        ? t.switchedOff
        : own
          ? copy.match.ownOffer
          : o.rateRefusal !== null
            ? copy.errors.acceptBlocked[o.rateRefusal]
            : null;

  const lendingSymbol = lendingMeta.data?.symbol ?? '';
  const principalText = lendingMeta.data
    ? `${formatTokenAmount(o.amount, lendingMeta.data.decimals)} ${lendingSymbol}`
    : '…';

  return (
    <Shell lede={acceptorLends ? t.ledeLend : t.ledeBorrow}>
      {blocker ? (
        <div className="banner banner-info" role="note" style={{ marginBottom: 16 }}>
          <span className="banner-body">{blocker}</span>
        </div>
      ) : null}
      <div className="card" style={{ marginBottom: 16 }}>
        <h2 style={{ marginTop: 0 }}>{t.loanHeading}</h2>
        <p style={{ margin: '4px 0' }}>{t.principal(principalText)}</p>
        {o.rateRefusal === null ? (
          <p style={{ margin: '4px 0' }}>{t.rate(formatBpsAsPercent(Number(o.interestRateBps)))}</p>
        ) : null}
        {o.rateLinked ? (
          <p className="muted" style={{ margin: '4px 0' }}>{t.rateLinked}</p>
        ) : null}
        <p style={{ margin: '4px 0' }}>{t.term(formatDurationDays(termDays))}</p>
        <p style={{ margin: '4px 0' }}>{t.cadence(cadenceText(o.periodicInterestCadence))}</p>
        <LifecycleTermsList terms={lifecycleFromOffer(o.raw, 0n)} />
        <p className="muted" style={{ margin: '4px 0' }}>{feeLine}</p>
      </div>

      <div className="card" style={{ marginBottom: 16 }}>
        <h2 style={{ marginTop: 0 }}>{acceptorLends ? t.legsHeadingLend : t.legsHeadingBorrow}</h2>
        {legs.map((l, i) => {
          const meta = legMeta[i]?.data;
          const symbol = meta?.symbol ?? l.asset;
          const f = figures[i];
          return (
            <div key={l.asset} className="field" style={{ borderTop: i > 0 ? '1px solid var(--border)' : undefined, paddingTop: i > 0 ? 12 : 0 }}>
              {acceptorLends ? (
                <>
                  <p style={{ margin: '4px 0', fontWeight: 600 }}>
                    {t.legAmount(meta ? `${formatTokenAmountExact(l.amount, meta.decimals)} ${meta.symbol}` : '…')}
                  </p>
                  <p className="muted" style={{ margin: '4px 0' }}>
                    {l.minLineBps === 0 ? t.boundAny : t.boundOffer(formatBpsAsPercent(l.minLineBps))}
                  </p>
                  {belowBound.some((b) => sameAddress(b.asset, l.asset)) && f?.state === 'read' ? (
                    <p className="field-hint" role="alert" style={{ margin: '4px 0' }}>
                      {t.lineBelowBound(
                        legSymbol(l.asset),
                        formatBpsAsPercent(f.figures.lineBps),
                        formatBpsAsPercent(l.minLineBps),
                      )}
                    </p>
                  ) : null}
                  <label htmlFor={`cap-${i}`}>{t.capLabel(symbol)}</label>
                  <input
                    id={`cap-${i}`}
                    className="input"
                    inputMode="decimal"
                    value={caps[i] ?? ''}
                    onChange={(e) => setCaps((c) => c.map((v, j) => (j === i ? e.target.value : v)))}
                  />
                  <span className="field-hint">
                    {parsedCaps[i] === undefined ? t.capInvalid : t.capHint}
                  </span>
                </>
              ) : (
                <>
                  <label className="cluster" style={{ alignItems: 'center' }}>
                    <input
                      type="checkbox"
                      checked={picked[i] ?? false}
                      onChange={(e) => setPicked((p) => p.map((v, j) => (j === i ? e.target.checked : v)))}
                    />
                    {t.pledge(symbol)}
                  </label>
                  <p className="muted" style={{ margin: '4px 0' }}>
                    {t.lenderCap(formatBpsAsPercent(l.lenderCapBps))}
                  </p>
                  {picked[i] ? (
                    <>
                      <label htmlFor={`amount-${i}`}>{t.amountLabel(symbol)}</label>
                      <input
                        id={`amount-${i}`}
                        className="input"
                        inputMode="decimal"
                        placeholder="0.0"
                        value={amounts[i] ?? ''}
                        onChange={(e) =>
                          setAmounts((a) => a.map((v, j) => (j === i ? e.target.value.trim() : v)))
                        }
                      />
                    </>
                  ) : null}
                </>
              )}
              {f?.state === 'read' ? (
                <p className="muted" style={{ margin: '4px 0' }}>
                  {t.counts(formatBpsAsPercent(f.figures.capBps))} · {t.line(formatBpsAsPercent(f.figures.lineBps))}
                  {!acceptorLends && picked[i] ? (
                    <>
                      <br />
                      {t.boundBorrow(formatBpsAsPercent(f.figures.lineBps))}
                    </>
                  ) : null}
                </p>
              ) : (
                <p className="muted" style={{ margin: '4px 0' }} role={f?.state === 'failed' ? 'alert' : undefined}>
                  {f?.state === 'failed' ? t.legFiguresFailed : t.legFiguresPending}
                </p>
              )}
            </div>
          );
        })}
        {pickRefusal !== null && pickedCount > 0 ? (
          <p className="field-hint" role="alert">
            {pickRefusal === 'tooFew'
              ? t.pickTooFew
              : pickRefusal === 'tooMany'
                ? t.pickTooMany
                : t.pickNoAmount}
          </p>
        ) : null}
      </div>

      <div className="card" style={{ marginBottom: 16 }}>
        <h2 style={{ marginTop: 0 }}>{t.verdictHeading}</h2>
        {verdictInput === null ? null : !address ? (
          <p className="muted">{t.verdictNeedsWallet}</p>
        ) : verdict.isError ? (
          <p role="alert">{t.verdictFailed}</p>
        ) : !verdict.data ? (
          <p className="muted">{t.verdictPending}</p>
        ) : verdict.data.kind === 'retry' ? (
          <p role="alert">
            {t.priceReadRetry}{' '}
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void verdict.refetch()}>
              {t.readAgain}
            </button>
          </p>
        ) : verdict.data.kind === 'refused' ? (
          <p role="alert">{t.refused(verdict.data.refusal)}</p>
        ) : (
          <>
            {verdict.data.refusal !== null ? (
              <p role="alert">{t.refused(verdict.data.refusal)}</p>
            ) : (
              <>
                <p style={{ margin: '4px 0' }}>
                  {t.power(numeraireText(verdict.data.powerValue, o.numeraire?.symbol ?? null))}
                </p>
                <p style={{ margin: '4px 0' }}>{t.health(hfText(verdict.data.healthFactor))}</p>
              </>
            )}
            {verdict.data.blocked.map((b) => (
              <p key={b.asset} role="alert" style={{ margin: '4px 0' }}>
                {b.holder !== 0
                  ? t.legBlockedHolder(legSymbol(b.asset))
                  : b.acceptor === 1
                    ? t.legBlockedTier(legSymbol(b.asset))
                    : t.legBlockedAccess(legSymbol(b.asset))}
              </p>
            ))}
            {!verdict.data.gateEnabled ? (
              <p className="muted" style={{ margin: '8px 0 0' }}>{t.accessGateOff}</p>
            ) : verdict.data.refusal === null && verdict.data.blocked.length === 0 ? (
              <p className="muted" style={{ margin: '8px 0 0' }}>{t.accessClear}</p>
            ) : null}
          </>
        )}
      </div>

      {o.rateWarning ? (
        <div className="banner banner-warn" role="alert" style={{ marginBottom: 16 }}>
          <span className="banner-body">
            {(o.rateWarning.above ? t.rateFarAbove : t.rateFarBelow)(
              formatBpsAsPercent(Number(o.interestRateBps)),
              formatBpsAsPercent(o.rateWarning.averageBps),
            )}
            <label className="cluster" style={{ alignItems: 'center', marginTop: 8 }}>
              <input type="checkbox" checked={rateAck} onChange={(e) => setRateAckOn(e.target.checked ? rateAckKey : null)} />
              {t.rateFarAck}
            </label>
          </span>
        </div>
      ) : null}
      <TokenScreenBanner screen={screen} style={{ marginBottom: 16 }} />
      {metaFailed ? (
        <div className="banner banner-warn" role="alert" style={{ marginBottom: 16 }}>
          <span className="banner-body">{t.tokenDetailsFailed}</span>
        </div>
      ) : null}
      {killed ? (
        <div className="banner banner-warn" role="alert" style={{ marginBottom: 16 }}>
          <span className="banner-body">{copy.killSwitch.disabled}</span>
        </div>
      ) : null}
      <p className="muted">{t.approvalsNote}</p>
      <ReviewFooter
        consent={consent}
        error={submitError}
        backLabel={t.back}
        onBack={() => navigate('/offers')}
        busy={busy}
        canSign={canSign}
        onSubmit={() => void submit()}
        progress={progress}
        submitLabel={t.submit}
        waitingLabel={t.waiting}
      />
    </Shell>
  );
}

function Shell({ lede, children }: { lede?: string; children: React.ReactNode }) {
  return (
    <div>
      <h1 className="page-title">{copy.basketAccept.title}</h1>
      {lede ? <p className="page-lede">{lede}</p> : null}
      {children}
    </div>
  );
}
