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
import { formatUnits, zeroAddress, type Address } from 'viem';
import { usePublicClient, useWalletClient } from 'wagmi';
import { useQueryClient } from '@tanstack/react-query';
import { useActiveChain } from '../chain/useActiveChain';
import { getSupportedChain } from '../chain/chains';
import { useDiamondWrite } from '../contracts/diamond';
import { ensureAllowance, useTokenMeta } from '../contracts/erc20';
import { type ApprovalFlow, withApprovals } from '../contracts/approvalFlow';
import { checkOpeningStep } from '../contracts/openingChecks';
import { readLiveProtocolFees, useProtocolFees } from '../data/fees';
import { useGraceLabel } from '../data/protocol';
import { formatLifRate, lifFeeOf, sameLifTerms } from '../lib/initiationFee';
import { interestModeNote } from '../lib/interestModeNote';
import {
  formatBpsAsPercent,
  formatDurationDays,
  formatTokenAmountExact,
  fullTermInterest,
  parseExactUnits,
} from '../lib/format';
import { captureTxError } from '../lib/errors';
import { flowDisabled } from '../lib/killSwitch';
import {
  makeStepper,
  planPulls,
  readAllowance,
  useAllowanceForPlan,
  type SubmitProgress,
} from '../lib/submitProgress';
import { useReviewConsent } from '../hooks/useReviewConsent';
import { copy } from '../content/copy';
import { AmountPrecisionHint } from '../components/AmountPrecisionHint';
import { FlowDoneCard, ReviewFooter } from '../components/FlowFinish';
import { ReviewReceipt, type ReceiptData } from '../components/ReviewReceipt';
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
  const submitLock = useRef(false);

  const parsedCaps = legs.map((_, i) => parseCapPercent(caps[i] ?? ''));
  const capsValid = parsedCaps.every((c) => c !== undefined);
  const capsBps = parsedCaps.map((c) => (c === undefined ? null : c));

  // A borrower's picks: each picked leg with a parsed amount. A leg without
  // one says which problem it has: no amount, or more decimals than its token
  // has (its own input names that one).
  const picks: BorrowerPick[] = [];
  let amountProblem: 'noAmount' | 'tooPrecise' | null = null;
  for (const [i, l] of legs.entries()) {
    if (!picked[i]) continue;
    const decimals = legMeta[i]?.data?.decimals;
    const raw = decimals === undefined ? 'invalid' : parseExactUnits(amounts[i] ?? '', decimals);
    if (raw === 'too-precise') {
      amountProblem ??= 'tooPrecise';
    } else if (raw === 'invalid' || raw <= 0n) {
      amountProblem = 'noAmount';
    } else {
      picks.push({ asset: l.asset, amount: raw });
    }
  }
  const pickedCount = picked.filter((p, i) => p && i < legs.length).length;
  const pickRefusal = acceptorLends
    ? null
    : pickedCount < 2
      ? 'tooFew'
      : pickedCount > BASKET_MAX_LEGS
        ? 'tooMany'
        : (amountProblem ?? borrowerPickRefusal(legs, picks));

  // Each offer leg's figures now, at the lender cap the opening reads.
  const figures = useLegOpeningFigures(
    legs.map((l) => ({
      asset: l.asset,
      lenderCapBps: lenderCapFor(l.asset, legs, acceptorLends, capsBps),
    })),
    o?.lendingAsset ?? zeroAddress,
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

  const termDays = o ? Number(o.durationDays) : 0;
  const grace = useGraceLabel(termDays);

  // Complete only once every statement on the screen has been read: the
  // terms, the legs' figures, the chain's preview and the grace window.
  const reviewed: ReviewedBasketAccept | null =
    o && signedLegs && offerId !== undefined && verdict.data && grace.seconds !== undefined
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
          disclosures: {
            graceSeconds: grace.seconds,
            rateWarning: o.rateWarning,
            preview: verdict.data,
          },
        }
      : null;

  const lifPct = fees.lifTerms && o ? formatLifRate(fees.lifTerms, termDays) : '…';
  const feeLine = acceptorLends
    ? copy.fees.lenderYieldFee(formatBpsAsPercent(fees.treasuryFeeBps))
    : copy.fees.borrowerLIF(lifPct);

  // Exactly what the loan takes from this wallet: the borrower's legs, or the
  // lender's principal. The receipt, the list of wallet prompts and the
  // submit all read this one list.
  const metaOf = (asset: Address) =>
    legMeta[legs.findIndex((x) => sameAddress(x.asset, asset))]?.data;
  const pulls = (() => {
    if (!o || !signedLegs || !lendingMeta.data) return null;
    const out: { token: Address; amount: bigint; symbol: string; text: string }[] = [];
    if (acceptorLends) {
      const m = lendingMeta.data;
      out.push({
        token: o.lendingAsset,
        amount: o.amount,
        symbol: m.symbol,
        text: `${formatTokenAmountExact(o.amount, m.decimals)} ${m.symbol}`,
      });
      return out;
    }
    for (const l of signedLegs) {
      const m = metaOf(l.asset);
      if (!m) return null;
      out.push({
        token: l.asset,
        amount: l.amount,
        symbol: m.symbol,
        text: `${formatTokenAmountExact(l.amount, m.decimals)} ${m.symbol}`,
      });
    }
    return out;
  })();
  const planArgs = (i: number) => ({
    chainId: walletChain?.chainId,
    token: pulls?.[i]?.token,
    owner: address,
    spender: walletChain?.diamondAddress,
  });
  const allowances = [
    useAllowanceForPlan(planArgs(0)),
    useAllowanceForPlan(planArgs(1)),
    useAllowanceForPlan(planArgs(2)),
  ];
  const plan = pulls
    ? planPulls(
        pulls,
        allowances.map((a) => (a.isError ? undefined : a.data)),
      )
    : null;
  // The terms signature, each approval, and the transaction.
  const planTotal = plan ? plan.prompts + 2 : null;

  const receipt = ((): ReceiptData | null => {
    if (!o || !signedLegs || !pulls || !lendingMeta.data || grace.seconds === undefined) return null;
    if (o.rateRefusal !== null || !fees.lifTerms) return null;
    const m = lendingMeta.data;
    const amount = (raw: bigint) => `${formatTokenAmountExact(raw, m.decimals)} ${m.symbol}`;
    const legTexts = signedLegs.map((l) => {
      const lm = metaOf(l.asset);
      return lm ? `${formatTokenAmountExact(l.amount, lm.decimals)} ${lm.symbol}` : null;
    });
    if (legTexts.some((x) => x === null)) return null;
    const basketText = legTexts.join(' + ');
    const principal = amount(o.amount);
    const interest = amount(fullTermInterest(o.amount, Number(o.interestRateBps), termDays));
    const note = interestModeNote(o.useFullTermInterest, acceptorLends ? 'lender' : 'borrower');
    const r = copy.offerFlow.receipts;
    if (acceptorLends) {
      return {
        youReceive: `${r.lenderYouReceive(interest, principal)} ${note}`,
        youLock: r.lenderYouLockAccept(principal),
        youMayOwe: copy.offerFlow.receiptOweNothing,
        youCanLose: `${copy.lend.defaultOutcome} ${r.lenderCollateralLock(basketText)}`,
        fees: feeLine,
        whenThisEnds: r.lenderWhenEndsAccept(formatDurationDays(termDays), grace.label),
      };
    }
    const fee = lifFeeOf(o.amount, fees.lifTerms, termDays);
    return {
      youReceive: copy.basketAccept.receiveNet(amount(o.amount - fee), principal, amount(fee)),
      youLock: r.borrowerYouLockNow(basketText),
      youMayOwe: `${r.borrowerYouMayOwe(principal, interest)} ${note}`,
      youCanLose: `${r.borrowerYouCanLose(basketText)} ${copy.borrow.collateralWarning}`,
      fees: feeLine,
      whenThisEnds: r.borrowerWhenEndsAccept(formatDurationDays(termDays), grace.label),
    };
  })();

  const consent = useReviewConsent([
    // The consent belongs to one wallet on one network: a switch of either
    // clears it (the acceptor the signature binds is the wallet).
    address ? address.toLowerCase() : null,
    walletChain?.chainId ?? null,
    reviewed,
    screen.fingerprint,
    fees.lifTerms,
    fees.treasuryFeeBps,
    // A tick given before the receipt could be shown doesn't cover it.
    receipt !== null,
  ]);
  // The rate acknowledgement holds only for the rate and average it was given
  // on, by the same rule: a value that moves and returns does not restore it.
  const rateAck = useReviewConsent([
    address ? address.toLowerCase() : null,
    walletChain?.chainId ?? null,
    o?.interestRateBps,
    o?.rateWarning,
  ]);

  const own = Boolean(address && o && sameAddress(o.creator, address));
  const busy = progress !== null;
  const verdictClear = verdict.data !== undefined && verdictBlocker === null && !verdict.isError;
  // Every amount the user signs must be readable: the loan asset and each
  // asset in the basket being signed. A token whose name or decimals
  // cannot be read blocks the signature, never a "…" amount signed.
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
    (o?.rateWarning == null || rateAck.given) &&
    !busy &&
    isConnected &&
    walletChain?.chainId === readChain.chainId &&
    o !== undefined &&
    o.open &&
    o.isBasket &&
    o.basketsEnabled &&
    !own &&
    reviewed !== null &&
    receipt !== null &&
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
    if (submitLock.current || !reviewed || !o || !pulls || offerId === undefined) return;
    if (!address || !walletChain || !walletClient || !publicClient) {
      setSubmitError(copy.wallet.connectFirst);
      return;
    }
    submitLock.current = true;
    setSubmitError(null);
    setProgress({ kind: 'sign', current: 0, total: 0 });
    try {
      const live = await Promise.all(
        pulls.map((p) =>
          readAllowance({
            publicClient,
            token: p.token,
            owner: address,
            spender: walletChain.diamondAddress,
          }),
        ),
      );
      const total = planPulls(pulls, live).prompts + 2;
      const stepper = makeStepper(total, setProgress);
      setProgress({ kind: 'sign', current: 0, total });

      const liveFees = await readLiveProtocolFees(publicClient, walletChain.diamondAddress);
      if (
        liveFees.treasuryFeeBps !== fees.treasuryFeeBps ||
        !sameLifTerms(liveFees.lifTerms, fees.lifTerms)
      ) {
        void queryClient.invalidateQueries({ queryKey: ['protocolFees'] });
        throw new Error(copy.match.termsChanged);
      }

      // Both parties' screens, every asset's pause and each balance, read
      // live before the signature and again before every later prompt. The
      // signer holds the signed basket to this reviewed one.
      await checkOpeningStep(flow, {
        publicClient,
        diamondAddress: walletChain.diamondAddress,
        wallet: address,
        others: [{ offerId: BigInt(offerId) }],
        assets: [o.lendingAsset, ...reviewed.legs.map((l) => l.asset)],
        pulls,
      });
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
          rateFarAck: rateAck.given,
        });
      } catch (err) {
        if (err instanceof Error && err.message === copy.match.termsChanged) {
          // What the user consented to is no longer the answer: both ticks go,
          // and the screen reads everything again.
          consent.clear();
          rateAck.clear();
          void queryClient.invalidateQueries({ queryKey: ['openingGrace'] });
          void queryClient.invalidateQueries({ queryKey: ['basketOfferLive'] });
          void queryClient.invalidateQueries({ queryKey: ['basketLegOpeningCap'] });
          void queryClient.invalidateQueries({ queryKey: ['basketAcceptPreview'] });
        }
        throw err;
      }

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
      // An approval may have landed: the list of prompts counts from what the
      // wallet allows now.
      allowances.forEach((a) => void a.refetch());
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
    ? `${formatTokenAmountExact(o.amount, lendingMeta.data.decimals)} ${lendingSymbol}`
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
                      <AmountPrecisionHint
                        value={amounts[i]}
                        decimals={meta?.decimals}
                        symbol={symbol}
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
        {pickRefusal !== null && pickRefusal !== 'tooPrecise' && pickedCount > 0 ? (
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
              <input type="checkbox" checked={rateAck.given} onChange={(e) => rateAck.set(e.target.checked)} />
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
      {grace.seconds === undefined ? (
        grace.isError ? (
          <div className="banner banner-warn" role="alert" style={{ marginBottom: 16 }}>
            <span className="banner-body">{copy.match.graceCheckFailed}</span>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => grace.refetch()}>
              {copy.offerFlow.retry}
            </button>
          </div>
        ) : (
          <p className="muted">{copy.match.graceChecking}</p>
        )
      ) : null}
      {receipt ? (
        <div className="card" style={{ marginBottom: 16 }}>
          <ReviewReceipt data={receipt} />
        </div>
      ) : null}
      {plan && planTotal !== null ? (
        <div className="banner banner-info" role="note" style={{ marginBottom: 16 }}>
          <span className="banner-body">
            {plan.known ? copy.signing.intro(planTotal) : copy.signing.introUpTo(planTotal)}
            <ol style={{ margin: '6px 0 0 18px', padding: 0 }}>
              <li>{copy.signing.sign}</li>
              {plan.approvals.map((a) => (
                <li key={a.token}>
                  <strong>{a.text}</strong>:{' '}
                  {!a.known
                    ? copy.signing.approveUnknown
                    : a.prompts === 2
                      ? copy.signing.approveReset
                      : copy.signing.approve}
                </li>
              ))}
              <li>{copy.signing.accept}</li>
            </ol>
          </span>
        </div>
      ) : null}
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
