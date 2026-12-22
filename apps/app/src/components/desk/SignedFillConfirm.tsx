/**
 * Compact inline confirm for filling a GASLESS signed order (#1131
 * slice D) — the ladder's taker affordance for signed rows. Rendered
 * inside the order-book card (the desk's inline-panel pattern, like the
 * Open orders AmendForm) rather than deep-linking into the guided
 * accept: a signed order has no on-chain offer id to link to.
 *
 * Scope (deliberately the ESSENTIAL path — see the design's
 * don't-gold-plate note): ERC-20 both legs, the VAULT-BACKED
 * `acceptSignedOffer(order, sig, terms, acceptSig)` entry, classic
 * Diamond allowance for the acceptor's leg. There is NO Permit2 lane
 * for the acceptor here by design of the facet: the only permit
 * `acceptSignedOfferWithPermit` takes is the MAKER's wallet-backed
 * funding witness, not an acceptor-side transfer permit — so
 * Permit2-for-signed-accept would need a facet extension first and is
 * left as a follow-up.
 *
 * Which leg the acceptor escrows (mirrors `_acceptOffer` via the
 * injected-acceptor plumbing):
 *  - filling a signed LENDER offer  → the taker is the borrower and
 *    posts the collateral leg (`collateralAmount` of `collateralAsset`);
 *  - filling a signed BORROW request → the taker is the lender and
 *    funds the principal leg (role amount of `lendingAsset`).
 * The MAKER's leg moves from their vault's free balance at fill — the
 * submit preflights re-check that funding live so a taker never pays
 * gas into `SignedOfferInsufficientFreeBalance`.
 */
import { useMemo, useState } from 'react';
import { CircleCheck } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { usePublicClient, useWalletClient } from 'wagmi';
import { copy } from '../../content/copy';
import { useActiveChain } from '../../chain/useActiveChain';
import { DIAMOND_ABI_VIEM, useDiamondWrite, useTermsBlockNonExitWrites } from '../../contracts/diamond';
import { acceptLoanStep } from '../../data/networkFeeConfirm';
import {
  useSignedOfferAcceptTermsSigning,
  useAcceptorCeilingRecheck,
} from '../../contracts/useAcceptTerms';
import { ensureAllowance, useTokenMeta } from '../../contracts/erc20';
import {
  assertAssetNotPausedLive,
  assertErc20BalanceLive,
  assertSignedFillKycEligibleLive,
  assertSignedFillRiskAccessLive,
} from '../../contracts/preflights';
import { assertWalletNotSanctionedLive } from '../../data/sanctions';
import { ConsentLabel } from '../ConsentLabel';
import { useReviewConsent } from '../../hooks/useReviewConsent';
import { ConsentWithdrawnNote } from '../ConsentWithdrawnNote';
import { LifecycleTermsList } from '../LifecycleTermsList';
import { OpeningStampList } from '../OpeningStampList';
import { useOpeningStampReview } from '../../contracts/useOpeningStampReview';
import { acceptorBindsStamp } from '../../contracts/openingStamp';
import { reviewedTermsFromOrder } from '../../contracts/acceptReview';
import { rateFieldsOf } from '../../contracts/fillRate';
import { useFillRateReview } from '../../contracts/useFillRateReview';
import { LinkedRateNote } from '../LinkedRateNote';
import { useOfferTermView } from '../../lib/useOfferTermView';
import { screenTargets, useTokenScreen } from '../../contracts/acceptTokenScreen';
import { TokenScreenBanner } from '../TokenScreenBanner';
import {
  FullTariffOptIn,
  FULL_TARIFF_OFF,
  type FullTariffChoice,
} from '../FullTariffOptIn';
import { captureTxError } from '../../lib/errors';
import { flowDisabled } from '../../lib/killSwitch';
import {
  signedOfferCeiling,
  NO_FILL_AUTH,
  signedOfferSetArg,
  signedOfferTypedMessage,
  signedOrderTimeWindowsOpen,
  type SignedRowMeta,
} from '../../lib/signedOffer';
import {
  formatBpsAsPercent,
  formatDurationDays,
  formatTokenAmountExact,
  shortAddress,
} from '../../lib/format';
import { beginFlow } from '../../chainOnly/walletReads';

const text = copy.desk.signed;

export function SignedFillConfirm({
  signed,
  onDone,
}: {
  signed: SignedRowMeta;
  onDone: () => void;
}) {
  const { address, walletChain, readChain, onSupportedChain } = useActiveChain();
  const { data: walletClient } = useWalletClient();
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const { write } = useDiamondWrite();
  const termsVerdict = useTermsBlockNonExitWrites();
  const queryClient = useQueryClient();
  const signTerms = useSignedOfferAcceptTermsSigning();

  const o = signed.order;
  // #2725 — every term the fill signature binds, built from the order this
  // card displays; the lifecycle rows below render from it and the signer
  // refuses to sign anything else.
  // #4475 — the liquidation line and discount the loan would record, shown
  // to a borrower taking a lender's order and signed as their bound. The
  // card shows no leg as illiquid (the signer refuses an illiquid pair).
  const openingStamp = useOpeningStampReview(
    {
      binds: acceptorBindsStamp({
        offerType: Number(o.offerType),
        collateralAssetType: Number(o.collateralAssetType),
        collateralAsset: o.collateralAsset,
      }),
      collateralAsset: o.collateralAsset,
    },
    false,
  );
  const reviewedStamp = openingStamp.stamp ?? null;
  // #4734 (Codex #4884 r3) — the term this card shows, resolved once from
  // the one rule and again when the clock crosses a day of an order due by
  // a date. The terms below, the ceiling checks and the tariff quote all
  // read this one value, and the signer compares it with the chain's term.
  const termView = useOfferTermView(o);
  const termAsOf = termView?.asOf;
  // The rate the loan would open at: the order's typed rate, or on a
  // rate-linked order the live one, which the taker signs as their limit.
  const rateFields = useMemo(() => rateFieldsOf(o), [o]);
  const fillRate = useFillRateReview(rateFields, termView?.termDays);
  const linkedRateBps = fillRate.linked ? fillRate.rateBps : undefined;
  const reviewed = useMemo(
    () => reviewedTermsFromOrder(o, reviewedStamp, termAsOf, linkedRateBps),
    [o, reviewedStamp, termAsOf, linkedRateBps],
  );
  const isLenderOrder = Number(o.offerType) === 0;
  // The taker's escrowed leg (see the header note). Role amount for a
  // borrower order is its `amount` (the direct-accept headline the
  // terms bind); a lender order's taker posts the collateral.
  const payToken = (isLenderOrder ? o.collateralAsset : o.lendingAsset) as
    `0x${string}`;
  const payAmount = isLenderOrder
    ? BigInt(o.collateralAmount)
    : BigInt(o.amount);
  const headlineAmount = isLenderOrder ? BigInt(o.amountMax) : BigInt(o.amount);

  const lendingMeta = useTokenMeta(o.lendingAsset);
  const collateralMeta = useTokenMeta(o.collateralAsset);
  const payMeta = isLenderOrder ? collateralMeta : lendingMeta;

  // #2726 — the token screen the other accepts run, on the order's ERC-20
  // legs. The signed-offer routes admit any ERC-20 pair, so this card is
  // where a honeypot or fee-on-transfer token is caught before the taker
  // signs; the signer re-screens live and refuses anything not shown here.
  const screenLegs = useMemo(
    () =>
      screenTargets({
        assetType: Number(o.assetType),
        lendingAsset: o.lendingAsset,
        collateralAssetType: Number(o.collateralAssetType),
        collateralAsset: o.collateralAsset,
        prepayAsset: o.prepayAsset,
      }),
    [o],
  );
  const tokenScreen = useTokenScreen(readChain.chainId, screenLegs);
  // #1355 — the TAKER's own Full VPFI tariff opt-in for this fill (the
  // maker of a signed order cannot opt in — #1369).
  const [fullTariff, setFullTariff] = useState<FullTariffChoice>(FULL_TARIFF_OFF);
  // Consent is given against what the card shows (#1696, the one rule every
  // signing review follows): the order and its tokens' metadata, the
  // token-screen verdicts, the SIGNED fields of the tariff election (its
  // `blocked` mark is not signed; the signer refuses while it is set) and the
  // wallet. A verdict that arrives or changes after the tick, or a tariff
  // edit, withdraws it in the same render, so no frame can sign against
  // consent that predates it.
  const consent = useReviewConsent([
    reviewed,
    lendingMeta.data?.symbol,
    lendingMeta.data?.decimals,
    collateralMeta.data?.symbol,
    collateralMeta.data?.decimals,
    tokenScreen.fingerprint,
    fullTariff.full,
    fullTariff.maxCStar,
    fullTariff.allowDowngrade,
    address,
    walletChain?.chainId,
  ]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Same post-approval re-check as the direct accept (Codex #1700 r7): the
  // allowance step lands after the fill signature, so the quote can cross
  // before this write and the transaction would revert on-chain.
  const recheckCeiling = useAcceptorCeilingRecheck();
  const [filledHash, setFilledHash] = useState<string | null>(null);

  const killed = flowDisabled('accept-offer');
  const own =
    Boolean(address) && signed.signer.toLowerCase() === address!.toLowerCase();

  async function submit() {
    const flow = beginFlow();
    if (killed) {
      setError(copy.killSwitch.disabled);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (!address || !walletChain || !walletClient || !publicClient) {
        throw new Error(copy.wallet.connectFirst);
      }
      if (own) throw new Error(copy.match.ownOffer);
      // Re-screen the CONNECTED wallet live before any approval mines;
      // the maker is screened too (the fill Tier-1-gates both parties
      // on-chain — fail before the taker spends anything; fail-open on
      // read errors like the direct accept's creator check).
      await assertWalletNotSanctionedLive(
        publicClient,
        walletChain.diamondAddress,
        address,
      );
      const makerFlagged = await publicClient
        .readContract({
          address: walletChain.diamondAddress,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'isSanctionedAddress',
          args: [signed.signer as `0x${string}`],
        })
        .catch(() => false);
      if (makerFlagged) {
        throw new Error(copy.match.counterpartyBlocked);
      }
      // MAKER-FUNDING preflight: the vault-backed fill moves the
      // maker's leg from their vault FREE balance
      // (`SignedOfferInsufficientFreeBalance` otherwise), and nothing
      // was escrowed at signing — so re-check it live before the
      // taker's approval can mine. Fail CLOSED on read failure
      // (retrying is free, a wasted approval is not). Stake asset per
      // side mirrors `_resolveSignedOfferStakeAsset` /
      // `_creatorPullAmount`: lender ⇒ lendingAsset × amountMax;
      // borrower ⇒ collateralAsset × collateralAmountMax.
      const stakeToken = (isLenderOrder ? o.lendingAsset : o.collateralAsset) as
        `0x${string}`;
      const stakeAmount = isLenderOrder
        ? BigInt(o.amountMax)
        : BigInt(o.collateralAmountMax);
      // The contract's own free figure (liens and queued payouts out).
      const makerFree = (await publicClient.readContract({
        address: walletChain.diamondAddress,
        abi: DIAMOND_ABI_VIEM,
        functionName: 'freeHolding',
        args: [signed.signer as `0x${string}`, 0, stakeToken, 0n],
      })) as bigint;
      if (makerFree < stakeAmount) {
        throw new Error(text.makerNotFunded);
      }
      // Paused legs + the taker's own balance, one live round-trip —
      // same trio the direct accept re-checks before its approval.
      await Promise.all([
        assertAssetNotPausedLive({
          publicClient,
          diamondAddress: walletChain.diamondAddress,
          asset: o.lendingAsset as `0x${string}`,
        }),
        assertAssetNotPausedLive({
          publicClient,
          diamondAddress: walletChain.diamondAddress,
          asset: o.collateralAsset as `0x${string}`,
        }),
        assertErc20BalanceLive({
          publicClient,
          token: payToken,
          owner: address,
          amount: payAmount,
          symbol: payMeta.data?.symbol,
        }),
      ]);
      // KYC gate (Codex #1145 round-3 P2): the materialized fill runs
      // `_acceptOffer`'s `meetsKYCRequirement` for BOTH parties at the
      // deal's numeraire value and reverts `KYCRequired` — preview it
      // here, like the direct-accept signer previews its gates, so an
      // ineligible party costs the taker no signature or approval. A
      // no-op passthrough on the retail deploy (enforcement off); real
      // on the KYC-enabled industrial forks. The lending amount is the
      // role-aware effective principal `_acceptOffer` gates on (lender
      // order ⇒ amountMax, borrower order ⇒ amount = headlineAmount).
      await assertSignedFillKycEligibleLive({
        publicClient,
        diamondAddress: walletChain.diamondAddress,
        maker: signed.signer as `0x${string}`,
        taker: address,
        lendingAsset: o.lendingAsset as `0x${string}`,
        lendingAmount: headlineAmount,
        collateralAsset: o.collateralAsset as `0x${string}`,
        collateralAmount: BigInt(o.collateralAmount),
      });
      // Risk-access gate (Codex #1145 round-6 P2): the fill runs the
      // normal accept-time risk gates — the materialization gates the
      // MAKER (their create-time gate deferred to fill, since signing
      // touched no chain) and loan-init re-gates the maker + gates the
      // TAKER. A maker who down-tiered / revoked consent after posting,
      // or a taker below the pair's required tier, reverts only at the
      // write — preview it here so it costs the taker no signature or
      // approval. One cheap read + passthrough on the retail deploy
      // (gate off — the deploy default); see the preflight for the
      // exact on-chain mirrors and postures.
      await assertSignedFillRiskAccessLive({
        publicClient,
        diamondAddress: walletChain.diamondAddress,
        maker: signed.signer as `0x${string}`,
        taker: address,
        lendingAsset: o.lendingAsset as `0x${string}`,
        lendingAssetType: Number(o.assetType),
        lendingTokenId: BigInt(o.tokenId),
        collateralAsset: o.collateralAsset as `0x${string}`,
        collateralAssetType: Number(o.collateralAssetType),
        collateralTokenId: BigInt(o.collateralTokenId),
        prepayAsset: o.prepayAsset as `0x${string}`,
      });
      // Sign the AcceptTerms — the hook re-vets the order live (fill
      // ledger, burned nonce, both time windows on chain time, illiquid
      // legs, risk-terms hash) BEFORE the wallet is asked to sign.
      const { payload, orderHash } = await signTerms.sign(flow, {
        order: o,
        reviewed,
        // #2726 — the token-security verdicts this card showed.
        screen: tokenScreen.reviewed,
        consent: consent.given,
        // #1355 — undefined (⇒ non-Full) unless the taker engaged it.
        fullTariff: fullTariff.full ? fullTariff : undefined,
      });
      // Classic Diamond allowance for the taker's leg (no Permit2 lane
      // on this path — see the header note).
      // #1961 review round 8 P2 — before the approval, not after the
      // fill is refused. `/desk` is exempt so a held user can cancel a
      // signed order; taking one is new exposure, and `acceptSignedOffer`
      // would have rejected it only once a taker-side allowance had been
      // mined and kept.
      const termsForFill = await termsVerdict();
      if (termsForFill !== 'ok') {
        throw new Error(
          termsForFill === 'unknown'
            ? copy.errors.termsCheckUnavailable
            : copy.errors.termsNotAccepted,
        );
      }
      await ensureAllowance({ flow,
        // The signed-fill path had NO ceiling check before its approval at
        // all (Codex #1703 r3) — only before the final write — so a quote
        // crossing while the taker handled the AcceptTerms prompt could
        // still cost them a mined approval for a fill about to be refused.
        beforeEachApprove: () =>
          recheckCeiling({
            lendingAsset: o.lendingAsset as `0x${string}`,
            amount: signedOfferCeiling(o),
            durationDays: reviewed.durationDays,
            fullTariff,
          }),
        publicClient,
        walletClient,
        token: payToken,
        owner: address,
        spender: walletChain.diamondAddress,
        amount: payAmount,
      });
      // Final consumption + time-window + maker-funding recheck (Codex
      // #1145 round-3 P2 + round-4 P2 + round-5 P2): the signer's vet
      // and the funding preflight above ran before the wallet prompts,
      // and a classic approval may have just spent minutes mining —
      // during that window another taker can fill the order, the maker
      // can cancel / batch-burn its nonce OR spend their vault's free
      // balance (nothing was escrowed at signing), and the time windows
      // can lapse. Re-read all five (one Promise.all round-trip, same
      // call shapes as the pre-signature vet in
      // useSignedOfferAcceptTermsSigning and the funding preflight
      // above) so a consumed, lapsed, or defunded order fails BEFORE
      // the fill transaction is sent, not as a SignedOfferConsumed /
      // nonce / expiry / SignedOfferInsufficientFreeBalance revert the
      // taker pays for.
      const [
        { timestamp: chainNowPreWrite },
        filledPreWrite,
        nonceUsedPreWrite,
        makerFreePreWrite,
      ] = await Promise.all([
        publicClient.getBlock({ blockTag: 'latest' }),
        publicClient.readContract({
          address: walletChain.diamondAddress,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'signedOfferFilledAmount',
          args: [orderHash],
        }) as Promise<bigint>,
        publicClient.readContract({
          address: walletChain.diamondAddress,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'isSignedOfferNonceUsed',
          args: [o.signer as `0x${string}`, BigInt(o.nonce)],
        }) as Promise<boolean>,
        publicClient.readContract({
          address: walletChain.diamondAddress,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'freeHolding',
          args: [signed.signer as `0x${string}`, 0, stakeToken, 0n],
        }) as Promise<bigint>,
      ]);
      if (filledPreWrite !== 0n || nonceUsedPreWrite) {
        throw new Error(text.gone);
      }
      if (!signedOrderTimeWindowsOpen(o, chainNowPreWrite)) {
        throw new Error(text.gone);
      }
      if (makerFreePreWrite < stakeAmount) {
        throw new Error(text.makerNotFunded);
      }
      await recheckCeiling({
        lendingAsset: o.lendingAsset as `0x${string}`,
        amount: signedOfferCeiling(o),
        durationDays: reviewed.durationDays,
        fullTariff,
      });
      const { hash } = await write(flow, 'acceptSignedOffer', [
        signedOfferTypedMessage(o),
        signed.signature,
        // #3327 part 2 — the order's place in the set its maker signed.
        signedOfferSetArg(signed.set),
        payload.terms,
        payload.signature,
        // #3327 — no co-signature: an order that names a co-signer is
        // refused before this point (`signedOrderTakerRefusal`).
        NO_FILL_AUTH,
      ], { loanStep: acceptLoanStep(payload.terms) });
      setFilledHash(hash);
      void queryClient.invalidateQueries({ queryKey: ['deskSignedBook'] });
      void queryClient.invalidateQueries({ queryKey: ['deskBook'] });
      void queryClient.invalidateQueries({ queryKey: ['deskMarkets'] });
      void queryClient.invalidateQueries({ queryKey: ['deskTape'] });
      // The fill's print belongs in the chart too — deskCandles rides a
      // 60s interval (same reasoning as MatchBand; Codex #1145 r8 P3).
      void queryClient.invalidateQueries({ queryKey: ['deskCandles'] });
      void queryClient.invalidateQueries({ queryKey: ['activeOffers'] });
      void queryClient.invalidateQueries({ queryKey: ['myOffers'] });
      void queryClient.invalidateQueries({ queryKey: ['myLoans'] });
      // Desk History tab (Codex #1145 round-6 P2): the fill just made
      // the taker a participant in a brand-new loan — refetch the
      // by-participant walk so the History panel shows it without a
      // reload (same root useDeskHistory keys on; the chainId/wallet
      // segments are covered by root-prefix matching).
      void queryClient.invalidateQueries({ queryKey: ['deskHistory'] });
    } catch (err) {
      // Read a rate-linked order's rate again, so the card shows what a retry
      // would sign.
      void queryClient.invalidateQueries({ queryKey: ['fillRate'] });
      setError(captureTxError(err));
    } finally {
      setBusy(false);
    }
  }

  const payDecimals = payMeta.data?.decimals;
  const headlineDecimals = lendingMeta.data?.decimals;

  return (
    <div className="card desk-signed-confirm" style={{ marginTop: 8 }}>
      <p style={{ margin: 0, fontWeight: 600 }}>{text.confirmTitle}</p>
      <p className="muted" style={{ margin: '4px 0 8px', fontSize: '0.85rem' }}>
        {text.confirmLede}
      </p>
      <p style={{ margin: '4px 0', fontSize: '0.9rem' }}>
        {isLenderOrder ? copy.offers.lenderOffer : copy.offers.borrowerOffer} ·{' '}
        {fillRate.rateBps === undefined ? (
          // A rate-linked order's typed rate is never shown as its rate.
          <span>{formatDurationDays(Number(reviewed.durationDays))}</span>
        ) : (
          <span title={`${fillRate.rateBps} bps`}>
            {text.rateLine(
              formatBpsAsPercent(Number(fillRate.rateBps)),
              formatDurationDays(Number(reviewed.durationDays)),
            )}
          </span>
        )}{' '}
        ·{' '}
        {headlineDecimals !== undefined
          ? `${formatTokenAmountExact(headlineAmount, headlineDecimals)} ${lendingMeta.data?.symbol ?? ''}`
          : '…'}{' '}
        · {shortAddress(signed.signer)}
      </p>
      <p className="muted" style={{ margin: '4px 0 8px', fontSize: '0.85rem' }}>
        {payDecimals !== undefined
          ? (isLenderOrder ? text.payCollateral : text.payPrincipal)(
              formatTokenAmountExact(payAmount, payDecimals),
              payMeta.data?.symbol ?? shortAddress(payToken),
            )
          : '…'}
      </p>

      <LinkedRateNote review={fillRate} />
      <LifecycleTermsList terms={reviewed} />
      <OpeningStampList review={openingStamp} />

      {Number(o.assetType) === 0 ? (
        // #1355 — ERC-20 fills only (a rental order bears no tariff).
        <FullTariffOptIn
          lendingAsset={o.lendingAsset as `0x${string}`}
          // Codex #1412 r2 — the order's PRINCIPAL ceiling, via the
          // same helper the fill affordance uses: a single-value
          // lender order's `amountMax == 0` sentinel would otherwise
          // zero the quote and dead-end the card.
          principal={signedOfferCeiling(o)}
          durationDays={Number(reviewed.durationDays)}
          value={fullTariff}
          onChange={(v) => {
            setFullTariff(v);
            // Clear a STALE submit error too (Codex #1700 r3): a
            // ceiling-blocked fill leaves this banner up, and the
            // prescribed recovery (raise the ceiling, or untick Full)
            // would clear the card's notice while the banner still
            // said the quote exceeds a ceiling that no longer applies.
            // ONLY the tariff messages (Codex #1700 r8) — this also fires
            // from the card's layout effect on a background refresh, and an
            // unconditional clear would erase an unrelated failure.
            setError((prev) =>
              prev === copy.tariff.ceilingOvertakenSubmit ||
              prev === copy.tariff.fullUnavailableNow
                ? null
                : prev,
            );
            // Codex #1412 r1 — a tariff edit changes the signed terms, so a
            // prior consent no longer covers them: the consent is keyed on
            // the election's signed fields and is withdrawn on its own.
          }}
        />
      ) : null}

      <TokenScreenBanner screen={tokenScreen} style={{ margin: '8px 0' }} />

      <label
        className="cluster"
        style={{ alignItems: 'flex-start', gap: 8, margin: '8px 0' }}
      >
        <input
          type="checkbox"
          checked={consent.given}
          onChange={(e) => consent.set(e.target.checked)}
          style={{ marginTop: 3 }}
        />
        <ConsentLabel />
      </label>
      <ConsentWithdrawnNote consent={consent} />

      {killed ? (
        <div className="banner banner-warn" role="alert" style={{ margin: '8px 0' }}>
          <span className="banner-body">{copy.killSwitch.disabled}</span>
        </div>
      ) : null}
      {error ? (
        <p style={{ color: 'var(--danger)', fontSize: '0.85rem' }}>{error}</p>
      ) : null}
      {filledHash ? (
        <p className="cluster" style={{ alignItems: 'center', gap: 6, color: 'var(--ok)' }}>
          <CircleCheck size={16} aria-hidden />
          <span>{text.accepted}</span>
        </p>
      ) : null}

      <div className="cluster" style={{ marginTop: 8 }}>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={onDone}
          disabled={busy}
        >
          {text.close}
        </button>
        {filledHash === null ? (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            style={{ flex: 1 }}
            disabled={
              busy ||
              !consent.given ||
              !tokenScreen.ok ||
              !openingStamp.known ||
              fillRate.rateBps === undefined ||
              !onSupportedChain ||
              killed ||
              own ||
              !walletClient ||
              payDecimals === undefined
            }
            onClick={() => void submit()}
          >
            {busy ? text.accepting : text.accept}
          </button>
        ) : null}
      </div>
    </div>
  );
}
