/**
 * Order ticket (#1129 §3) — post a limit-rate offer into the selected
 * (pair, tenor) market without leaving the desk.
 *
 * Reuses the guided flow's battle-tested payload path verbatim:
 * `toCreateOfferPayload` (the role-asymmetric floor/ceiling mapping)
 * + the same Permit2-first / classic-approve submit sequence as
 * OfferFlow.submitPost. The desk adds the terminal-only surface on
 * top: expiry presets (GTC / 24h / 7d / custom → `expiresAt`) and
 * fill-mode chips (Partial default / AON / IOC). AON forces a
 * single-value amount (`amount == amountMax`); IOC requires an expiry
 * — both enforced in the form before any transaction.
 *
 * Kill switch: the ticket is a position-OPENING flow → gated on
 * `flowDisabled('post-offer')`.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { CircleCheck } from 'lucide-react';
import { useWalletModal } from '../../chain/walletModal';
import { usePublicClient, useWalletClient } from 'wagmi';
import { useQueryClient } from '@tanstack/react-query';
import { encodeFunctionData, isAddress } from 'viem';
import { copy } from '../../content/copy';
import { useActiveChain } from '../../chain/useActiveChain';
import {
  DIAMOND_ABI_VIEM,
  useDiamondWrite,
  useTermsBlockNonExitWrites,
} from '../../contracts/diamond';
import {
  permit2SendFailed,
  usePermit2Signing,
} from '../../contracts/usePermit2Signing';
import { useTxSimulation, type TxSimInput } from '../../contracts/useTxSimulation';
import {
  PREVIEW_PROOF,
  creatorVaultAddress,
  offerStake,
  permitCanCarry,
  signOfferPostPermitProof,
  signOfferPostProof,
  type VaultProof,
} from '../../contracts/offerPostProof';
import { PREVIEW_VALID_UNTIL, readTxValidUntil } from '../../contracts/txDeadline';
import { SimulationPreview } from '../SimulationPreview';
import { AmountPrecisionHint } from '../AmountPrecisionHint';
import { CollateralPrecheck } from '../CollateralPrecheck';
import { ConsentLabel } from '../ConsentLabel';
import { useReviewConsent } from '../../hooks/useReviewConsent';
import { ConsentWithdrawnNote } from '../ConsentWithdrawnNote';
import { FullTariffOptIn, FULL_TARIFF_OFF, type FullTariffChoice } from '../FullTariffOptIn';
import {
  ensureAllowance,
  useTokenBalance,
  useTokenMeta,
} from '../../contracts/erc20';
import { type ApprovalFlow, withApprovals } from '../../contracts/approvalFlow';
import {
  assertAssetNotPausedLive,
  isAssetIlliquidLive,
} from '../../contracts/preflights';
import { shownSettingsVersion, type SettingsReader } from '../../contracts/settingsVersion';
import { assertMayOpenLive } from '../../data/sanctions';
import { checkOpeningStep } from '../../contracts/openingChecks';
import { permit2RouteOpen } from '../../lib/submitProgress';
import { flowDisabled } from '../../lib/killSwitch';
import { captureTxError, isPlainDecimal, isPositiveDecimal } from '../../lib/errors';
import {
  initialOfferTerms,
  toCreateOfferPayload,
  validateOfferTerms,
  withConsent,
  type CreateOfferPayload,
  type OfferSide,
  type OfferTerms,
} from '../../lib/offerSchema';
import { readLiveProtocolFees, useProtocolFees } from '../../data/fees';
import { lifFeeOf, lifRateBpsUp, lifRatePercentText, sameLifTerms } from '../../lib/initiationFee';
import { readSignedOfferCancelFloor } from '../../data/signedTakerRefusal';
import { useOfferBookFloor } from '../../data/offerFloor';
import {
  needsSecurityCheck,
  useTokenSecurity,
} from '../../data/tokenSecurity';
import {
  exactAmountString,
  formatDurationDays,
  formatTokenAmountExact,
  shortAddress,
} from '../../lib/format';
import type { DeskPair } from '../../data/desk';
import { indexerConfigured, postSignedOffer } from '../../data/indexer';
import { useSignedOfferSigning } from '../../contracts/useSignedOfferSigning';
import { useNowSec } from '../../hooks/useNowSec';
import {
  collapseForSignedPost,
  randomSignedOfferNonce,
  wireFromCreatePayload,
} from '../../lib/signedOffer';
import { ServiceReference } from '../ServiceReference';
import { OpeningStampList } from '../OpeningStampList';
import { useOpeningStampReview } from '../../contracts/useOpeningStampReview';
import {
  makerBindsStamp,
  readOpeningStamp,
  stampBoundToSign,
} from '../../contracts/openingStamp';
import { NO_STAMP_BOUND, type StampBound } from '../../lib/offerSchema';
import { noteReference, referenceOf } from '../../lib/serviceRequest';
import { beginFlow } from '../../chainOnly/walletReads';

/** #4475 — the stamp bound every PREVIEW of an order carries (the fee
 *  summary, the dry runs, the tariff quote). `createOffer` only stores the
 *  bound, so no preview depends on it; what is posted or signed carries the
 *  reviewed bound. */
const PREVIEW_STAMP_BOUND = NO_STAMP_BOUND;
const ZERO_ADDR = '0x0000000000000000000000000000000000000000';

/** LibVaipakam.FillMode (#125): Partial default, Aon, Ioc. */
const FILL_PARTIAL = 0;
const FILL_AON = 1;
const FILL_IOC = 2;

type ExpiryPreset = 'gtc' | '24h' | '7d' | 'custom';

/** #1131 slice D — how the ticket posts. 'onchain' (the default —
 *  createOffer, escrow now) vs 'gasless' (ONE EIP-712 signature posted
 *  to the indexer's signed book; escrow happens at fill). */
type PostMode = 'onchain' | 'gasless';

/** Gasless GTC signature-deadline policy: a GTT order's signature dies
 *  WITH the offer (`deadline = expiresAt` — a signature outliving the
 *  advertised expiry would be a zombie the maker believes lapsed),
 *  while GTC gets a bounded 7-day deadline rather than the contract's
 *  unbounded `deadline = 0`: an unbounded signature is irrevocable
 *  without a gas-costing on-chain cancel forever, which contradicts
 *  the "posting is free" promise — re-signing after 7 days is free,
 *  so bounding the maker's exposure wins. Anchored to LIVE chain time
 *  at signing (see submitGasless), never the device clock; the
 *  indexer's ingest route enforces a matching (more generous) horizon
 *  cap server-side. */
const GASLESS_GTC_DEADLINE_SECONDS = 7 * 86_400;

const MAX_RATE_PERCENT = 100;

/** Mirrors `LibVaipakam.MAX_OFFER_EXPIRY_HORIZON` (365 days) —
 *  `createOffer` rejects a non-zero `expiresAt` beyond
 *  `block.timestamp + MAX_OFFER_EXPIRY_HORIZON`
 *  (`OfferExpiryAboveCap`), so a custom deadline past the horizon
 *  must never reach the wallet. */
const MAX_OFFER_EXPIRY_HORIZON_SECONDS = 365 * 86_400;

/** Safety margin for the pre-write expiry re-check (Codex #1134
 *  round-4 P2): the deadline must clear chain-now by at least this
 *  much, so the transaction can't land past it while it's in the
 *  mempool. */
const EXPIRY_SUBMIT_MARGIN_SECONDS = 60n;

/** Re-validate a resolved `expiresAt` against LIVE chain time — once
 *  BEFORE any Permit2 signature / classic approval is requested
 *  (Codex #1134 round-5: approval gas must never be spent on an
 *  already-lapsed deadline) and again immediately before the
 *  createOffer write. The payload is built
 *  (and validated against the DEVICE clock) at the top of submit —
 *  but sanction/fee/pause reads, wallet prompts, and a possible
 *  classic approval transaction all run between that and the write.
 *  A near-future custom deadline can lapse inside those windows, so
 *  without these gates the user pays approval gas and then hits
 *  `OfferExpiryInPast`. Chain-time anchor doctrine: judge on
 *  `block.timestamp` (what the facet judges on), never the device
 *  clock — same anchor the Open orders cancel-cooldown gate uses.
 *  Both bounds are checked (Codex #1134 round-6 P3): the UPPER one
 *  too, because a device clock running AHEAD of the chain passes the
 *  form's device-clock horizon gate while the resolved deadline sits
 *  beyond `block.timestamp + MAX_OFFER_EXPIRY_HORIZON` — the facet
 *  would revert `OfferExpiryAboveCap` after the approval mined. */
/** LIVE chain time (`block.timestamp` of the latest block) — the single
 *  time anchor the chain-time doctrine allows for anything a facet (or a
 *  signed order's on-chain vetting) will judge against `block.timestamp`.
 *  Shared by `assertExpiryStillValidLive` and the gasless GTC signature
 *  deadline (Codex #1145 round-2 P2) — never the device clock. */
async function liveChainTimestamp(
  publicClient: NonNullable<ReturnType<typeof usePublicClient>>,
): Promise<bigint> {
  const block = await publicClient.getBlock({ blockTag: 'latest' });
  return block.timestamp;
}

async function assertExpiryStillValidLive(
  publicClient: NonNullable<ReturnType<typeof usePublicClient>>,
  expiresAt: bigint,
): Promise<void> {
  if (expiresAt === 0n) return; // GTC — nothing to lapse
  const chainNow = await liveChainTimestamp(publicClient);
  if (expiresAt <= chainNow + EXPIRY_SUBMIT_MARGIN_SECONDS) {
    throw new Error(copy.desk.ticket.expiryInvalid);
  }
  if (expiresAt > chainNow + BigInt(MAX_OFFER_EXPIRY_HORIZON_SECONDS)) {
    throw new Error(copy.desk.ticket.expiryTooFar);
  }
}

export function OrderTicket({
  pair,
  days,
  prefill,
}: {
  pair: DeskPair | null;
  days: number;
  /** Ladder-row tap → pre-fill the limit rate. The nonce lets the
   *  same rate be re-applied after the user edited the field. */
  prefill: { rateBps: number; nonce: number } | null;
}) {
  const { address, walletChain, readChain, onSupportedChain } = useActiveChain();
  const { data: walletClient } = useWalletClient();
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const { write, checkOpening } = useDiamondWrite();
  const termsVerdict = useTermsBlockNonExitWrites();
  const { setOpen } = useWalletModal();
  const permit2 = usePermit2Signing();
  const queryClient = useQueryClient();
  const fees = useProtocolFees();

  const [side, setSide] = useState<OfferSide>('lender');
  const [amount, setAmount] = useState('');
  const [rate, setRate] = useState('');
  const [collateralAmount, setCollateralAmount] = useState('');
  const [expiry, setExpiry] = useState<ExpiryPreset>('gtc');
  const [customExpiry, setCustomExpiry] = useState('');
  const [fillMode, setFillMode] = useState<number>(FILL_PARTIAL);
  // #1131 slice D — 'onchain' MUST stay the default: the existing Post
  // order flow (and spec 17's asserts) run it unchanged.
  const [postMode, setPostMode] = useState<PostMode>('onchain');
  // #1949 — the maker's Full tariff opt-in for a GASLESS order. A signed
  // artifact cannot be armed after it is posted (the on-chain path arms
  // through the open-orders panel instead), so the choice is made here and
  // signed with the order. Ignored on the on-chain path.
  const [makerFull, setMakerFull] = useState<FullTariffChoice>(FULL_TARIFF_OFF);
  const [busy, setBusy] = useState(false);
  const [error, setErrorText] = useState<string | null>(null);
  // #3922 — the indexer's request reference when the failure shown came
  // from it (the gasless post); kept apart from the message, which goes to
  // the app's error record unchanged.
  const [errorRef, setErrorRef] = useState<string | null>(null);
  const setError = (text: string | null, reference: string | null = null) => {
    setErrorText(text);
    setErrorRef(text === null ? null : reference);
  };
  const [postedHash, setPostedHash] = useState<string | null>(null);
  /** Gasless success is an ORDER HASH (nothing mined). */
  const [gaslessPosted, setGaslessPosted] = useState<string | null>(null);
  /** Advisory only (warn, never block): the maker's vault free balance
   *  doesn't currently cover the signed commitment. */
  const [gaslessFundsWarn, setGaslessFundsWarn] = useState<string | null>(null);
  const lockRef = useRef(false);
  const signedOffer = useSignedOfferSigning();

  // Ladder-row tap → limit rate. Applied on every new tap (nonce).
  //
  // Deliberately an effect (#1520): `prefill` is an EVENT delivered as a prop
  // — a tap in a sibling component, carrying a nonce so repeated taps of the
  // same row still apply. There is no local handler to do this at source, and
  // it cannot be derived: the rate is user-editable afterwards, so the tap
  // seeds state rather than defining it.
  useEffect(() => {
    if (prefill === null) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRate(String(prefill.rateBps / 100));
    setPostedHash(null);
    setGaslessPosted(null);
  }, [prefill]);

  // Any market or posting-mode change retires the last post's result and
  // funds warning: they describe an order for a different deal. (The
  // consent needs nothing here — it is keyed on these same inputs, below.)
  // Deliberately an effect (#1520): the inputs arrive as PROPS (pair, tenor,
  // side) or from local chips (postMode), and what is cleared is only the
  // notice of a post already made, never a gate.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPostedHash(null);
    setGaslessPosted(null);
    setGaslessFundsWarn(null);
  }, [pair?.lendingAsset, pair?.collateralAsset, days, side, postMode]);

  // The collateral ASSET is fixed to the selected market's — the ticket
  // posts into the (pair, tenor) market shown in the header, and a
  // free-picked asset would post an offer that never appears in the
  // current ladder. A different pair (custom included) is selected in
  // the header, never here; only the collateral AMOUNT is the ticket's.
  const collateralAsset = pair?.collateralAsset ?? '';
  const lendingAsset = pair?.lendingAsset ?? '';

  const lendingMeta = useTokenMeta(pair?.lendingAsset);
  // #3242 — the offer-book floor the lender's smallest fill must meet.
  const bookFloor = useOfferBookFloor(pair?.lendingAsset);
  const collateralMeta = useTokenMeta(pair?.collateralAsset);

  // UX-027 — the Max chip fills the escrowed leg from the wallet
  // balance: a lender escrows the LENDING asset (the amount field), a
  // borrower locks the COLLATERAL asset. Each side's field is wallet-
  // funded only on its own escrowed leg, so the counter-side amount
  // (a lender's required collateral, a borrower's requested principal)
  // gets no Max — it isn't drawn from this wallet.
  const lendingBalance = useTokenBalance(pair?.lendingAsset);
  const collateralBalance = useTokenBalance(pair?.collateralAsset);

  const killed = flowDisabled('post-offer');

  const selfCollateral =
    pair !== null &&
    pair.lendingAsset.toLowerCase() === pair.collateralAsset.toLowerCase();

  const rateValid = isPlainDecimal(rate) && Number(rate) <= MAX_RATE_PERCENT;
  const fieldsComplete =
    pair !== null &&
    isPositiveDecimal(amount) &&
    rateValid &&
    isPositiveDecimal(collateralAmount) &&
    !selfCollateral;

  const overDurationCap = days > fees.maxOfferDurationDays;

  // The ticket's expiry validation and previews compare against the clock.
  // Reading it through state also makes the derived payload STABLER than
  // before: every memo pass used to take its own `Date.now()`, so a preset
  // expiry differed on each recompute.
  const nowSec = useNowSec();

  // ---- expiry --------------------------------------------------------
  // Presets resolve RELATIVE to now at build time; submit re-resolves
  // fresh so a ticket left open doesn't post a stale deadline.
  //
  // `now` is a PARAMETER rather than a read inside (#1520) precisely to
  // keep that promise: the render-phase validation below passes the
  // ticking clock, while submit passes an exact reading, so the deadline
  // actually posted is never rounded to a tick.
  const resolveExpiresAt = (now: number): bigint | null => {
    switch (expiry) {
      case 'gtc':
        return 0n;
      case '24h':
        return BigInt(now + 86_400);
      case '7d':
        return BigInt(now + 7 * 86_400);
      case 'custom': {
        if (!customExpiry) return null;
        const ts = Math.floor(new Date(customExpiry).getTime() / 1000);
        if (!Number.isFinite(ts) || ts <= now) return null;
        // Upper bound too (Codex #1134 round-3): the contract caps the
        // horizon at one year out. Enforced HERE so both the canPost
        // gate and submit's fresh re-resolution reject it — a ticket
        // left open can drift a deadline INTO validity, never out of
        // the horizon, but the mirror keeps both ends contract-true.
        if (ts > now + MAX_OFFER_EXPIRY_HORIZON_SECONDS) return null;
        return BigInt(ts);
      }
    }
  };
  const expiryOk = expiry !== 'custom' || resolveExpiresAt(nowSec) !== null;
  /** The custom stamp parses but sits past the contract's one-year
   *  horizon — split out so the inline copy can say WHY the ticket is
   *  held instead of the generic "must be in the future". */
  const customExpiryTooFar = (): boolean => {
    if (expiry !== 'custom' || !customExpiry) return false;
    const ts = Math.floor(new Date(customExpiry).getTime() / 1000);
    return (
      Number.isFinite(ts) && ts > nowSec + MAX_OFFER_EXPIRY_HORIZON_SECONDS
    );
  };
  // #1145 round-2 (Codex P2) — gasless LENDER posts are single-fill
  // only. The matcher requires a constant collateral:principal ratio
  // across a signed range (`SignedOfferRatioNotConstant`), and lender
  // collateral is structurally single-value
  // (`LenderCollateralRangeNotAllowed`), so a ranged lender signed
  // order can never be sliced — posting one would advertise partial
  // depth no keeper can consume. The UI says so honestly: the Partial
  // chip is unavailable in this mode (auto-switched to AON below), and
  // `collapseForSignedPost` in submitGasless enforces the same shape
  // structurally, independent of this state. Borrower gasless posts are
  // single-value already and stay untouched.
  const gaslessLenderSingleFill = postMode === 'gasless' && side === 'lender';
  /**
   * The fill mode that actually applies, DERIVED rather than corrected in an
   * effect (#1520).
   *
   * An effect could only flip the stored value after a commit, so a frame
   * existed where the ticket claimed partial fill in a mode that cannot serve
   * it — and everything computed from it that frame (the payload, the IOC
   * check, the fee preview) described an order that could not be posted.
   * Deriving also makes the chip honest: it highlights the mode in force
   * rather than the one that is about to be overwritten.
   *
   * (An earlier version of this comment said a source fix was unavailable
   * because `side` arrives as a prop. That was simply wrong — `side` is local
   * state, and the handlers that change it are right here. A source reset is
   * therefore possible; deriving is kept because it is the stronger of the two
   * — it cannot be forgotten at a new call site, and it fixes the chip's
   * display as well as the payload.)
   *
   * Coerces PARTIAL only — never IOC (Codex #1682 r1 F1). The collapse this
   * mirrors, `collapseForSignedPost`, maps `0 → 1` and deliberately leaves
   * IOC alone because its expiry semantics are load-bearing; and only the
   * Partial chip is disabled in this mode, so IOC stays selectable. Coercing
   * every mode therefore signed an AON order for a user who picked IOC, and
   * `iocNeedsExpiry` stopped seeing an IOC to check — bypassing the #125
   * GTC-plus-IOC guard on the way.
   */
  const effectiveFillMode =
    gaslessLenderSingleFill && fillMode === FILL_PARTIAL ? FILL_AON : fillMode;

  // IOC requires an expiry (#125) — GTC + IOC is contract-invalid. Reads the
  // EFFECTIVE mode, so it judges the order that would actually be posted.
  const iocNeedsExpiry = effectiveFillMode === FILL_IOC && expiry === 'gtc';

  // ---- opening stamp (#4475) ------------------------------------------
  // A borrower order carries the liquidation line and discount the loan
  // would record now as the borrower's bound, shown below before consent.
  // A lender order carries none (the borrower who takes it signs theirs).
  const stampBinds = makerBindsStamp({
    offerType: side === 'lender' ? 0 : 1,
    collateralAssetType: 0,
    collateralAsset: isAddress(collateralAsset) ? collateralAsset : ZERO_ADDR,
  });
  const openingStamp = useOpeningStampReview(
    isAddress(collateralAsset) && isAddress(lendingAsset)
      ? { binds: stampBinds, collateralAsset, lendingAsset }
      : null,
    false,
  );
  /** The bound to post or sign: the figures shown, refused if they moved
   *  against the borrower since. The desk names liquid markets only, so a
   *  collateral that turned illiquid is left to the contract, which ignores
   *  the bound for it. */
  const liveStampBound = (
    client: NonNullable<typeof publicClient>,
    diamond: `0x${string}`,
  ): Promise<StampBound> =>
    stampBoundToSign({
      binds: stampBinds,
      reviewed: openingStamp.stamp ?? null,
      collateralIlliquidNow: false,
      readLive: () => readOpeningStamp(client, diamond, collateralAsset as `0x${string}`, lendingAsset as `0x${string}`),
    }).catch((err: unknown) => {
      // Shown again with the current figures.
      void queryClient.invalidateQueries({ queryKey: ['openingStamp'] });
      throw err;
    });

  // ---- consent ---------------------------------------------------------
  // The risk-and-terms consent, keyed on every term the order carries and
  // the summary shows (#1696, the one rule every signing review follows):
  // the market, side, size, rate, tenor, posting mode, expiry and fill mode,
  // the SIGNED fields of the maker's tariff opt-in (the control's own
  // `blocked` re-sync is not signed and must not wipe consent on a quote
  // refresh), the side's protocol fees and the wallet. Any change withdraws
  // a given tick in the same render it lands in, and `withdrawnByChange`
  // drives the "terms changed, re-confirm" note (UX-016).
  const consent = useReviewConsent([
    side,
    pair?.lendingAsset,
    pair?.collateralAsset,
    amount,
    rate,
    collateralAmount,
    days,
    postMode,
    expiry,
    customExpiry,
    effectiveFillMode,
    makerFull.full,
    makerFull.maxCStar,
    makerFull.allowDowngrade,
    fees.treasuryFeeBps,
    fees.lifTerms,
    address,
    walletChain?.chainId,
    // #4475 — new figures withdraw a consent given against the old ones.
    openingStamp.stamp?.liquidationLtvBps,
    openingStamp.stamp?.liqDiscountBps,
  ]);

  // ---- form + payload -------------------------------------------------
  // The terms only; each payload states the consent it carries.
  const form = useMemo(
    (): OfferTerms => ({
      ...initialOfferTerms,
      offerType: side,
      lendingAsset: pair?.lendingAsset ?? '',
      amount,
      interestRate: rate,
      collateralAsset,
      collateralAmount,
      durationDays: String(days),
    }),
    [side, pair, amount, rate, collateralAsset, collateralAmount, days],
  );
  // Validate the duration against the LIVE protocol cap, not the
  // schema's static 365 — a governance-raised cap must not dead-lock
  // posting a longer tenor (submit re-reads the live cap anyway, so
  // this only aligns the canPost gate with what submit enforces).
  // While the fee read is in flight the hook already falls back to
  // the static default.
  // #2390 — with the legs' decimals, an amount finer than its token is a
  // named error (shown under the field), never rounded at payload time.
  const formError = validateOfferTerms(form, {
    maxDurationDays: fees.maxOfferDurationDays,
    decimals: {
      lending: lendingMeta.data?.decimals,
      collateral: collateralMeta.data?.decimals,
    },
  });

  /** The desk's fill-mode/expiry overrides on the shared payload:
   *  `toCreateOfferPayload` always ships Partial + GTC (the guided
   *  flows have no UI for either); the ticket sets both. AON collapses
   *  the lender side to single-value (`amount == amountMax`) — the
   *  contract requires it, and the borrower payload is single-value
   *  already. */
  const buildPayload = (
    consentGiven: boolean,
    now: number,
    /** #4475 — {@link PREVIEW_STAMP_BOUND} for a preview, the reviewed
     *  bound (`liveStampBound`) for what is posted or signed. */
    stampBound: StampBound,
  ): CreateOfferPayload | null => {
    if (!fieldsComplete) return null;
    const expiresAt = resolveExpiresAt(now);
    if (expiresAt === null || iocNeedsExpiry) return null;
    try {
      const base = toCreateOfferPayload(
        withConsent(form, consentGiven),
        {
          lending: lendingMeta.data?.decimals,
          collateral: collateralMeta.data?.decimals,
        },
        bookFloor,
        stampBound,
      );
      return {
        ...base,
        fillMode: effectiveFillMode,
        expiresAt,
        amount:
          effectiveFillMode === FILL_AON && side === 'lender'
            ? base.amountMax
            : base.amount,
      };
    } catch {
      return null;
    }
  };

  // Decimals MUST be loaded before any payload is simulated or sent —
  // the builder defaults to 18, and a 6-dec leg would simulate (and
  // post!) a materially different offer.
  const decimalsReady =
    lendingMeta.data?.decimals !== undefined &&
    collateralMeta.data?.decimals !== undefined;

  // ---- advisory pre-sign dry run (consent-gated, like OfferFlow) ------
  // On-chain mode only: gasless posting sends NO transaction, so a
  // "this transaction would…" dry-run footer would preview a write
  // that isn't going to happen.
  const simTx = useMemo((): TxSimInput | null => {
    if (postMode !== 'onchain') return null;
    if (!walletChain || !consent.given || !decimalsReady) return null;
    const payload = buildPayload(true, nowSec, PREVIEW_STAMP_BOUND);
    if (!payload) return null;
    try {
      return {
        to: walletChain.diamondAddress,
        data: encodeFunctionData({
          abi: DIAMOND_ABI_VIEM,
          functionName: 'createOffer',
          // Advisory dry run, never sent: the send carries the deadline
          // read from chain time at submit (#3412), and the creator's
          // real vault proof, signed at submit (#3379 B3 part 2c).
          args: [payload, PREVIEW_VALID_UNTIL, PREVIEW_PROOF],
        }),
        value: 0n,
        allowAllowanceRevert: true,
        // A stand-in signer at the creator's address answers the
        // placeholder proof, so the dry run reaches every later check.
        standInCreatorSignature: true,
      };
    } catch {
      return null;
    }
    // buildPayload reads only state captured by these deps, plus the
    // ticking clock it is handed — which is why `nowSec` is listed too
    // (Codex #1520 r1): without it a tick re-renders but leaves this memo
    // holding the payload from the last form edit, so the simulation would
    // describe an expiry the ticket no longer has.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [postMode, walletChain, consent.given, decimalsReady, form, effectiveFillMode, expiry, customExpiry, nowSec]);
  const preSign = useTxSimulation(simTx);

  // #1112 — early under-collateral warning for the borrow side, consent
  // FORCED true in the read-only preview so the consent gate doesn't
  // mask the collateral/LTV revert while amounts are being edited.
  const precheckTx = useMemo((): TxSimInput | null => {
    if (side !== 'borrower' || !walletChain || !decimalsReady || !fieldsComplete) {
      return null;
    }
    const payload = buildPayload(true, nowSec, PREVIEW_STAMP_BOUND);
    if (!payload) return null;
    try {
      return {
        to: walletChain.diamondAddress,
        data: encodeFunctionData({
          abi: DIAMOND_ABI_VIEM,
          functionName: 'createOffer',
          // Advisory dry run, never sent: the send carries the deadline
          // read from chain time at submit (#3412), and the creator's
          // real vault proof, signed at submit (#3379 B3 part 2c).
          args: [payload, PREVIEW_VALID_UNTIL, PREVIEW_PROOF],
        }),
        value: 0n,
        allowAllowanceRevert: true,
        // A stand-in signer at the creator's address answers the
        // placeholder proof, so the dry run reaches every later check.
        standInCreatorSignature: true,
      };
    } catch {
      return null;
    }
    // `nowSec` for the same reason as simTx above (Codex #1520 r1).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [side, walletChain, decimalsReady, fieldsComplete, form, effectiveFillMode, expiry, customExpiry, nowSec]);

  // ---- token security (#1036) — fail closed on blocked/unverified ----
  const lendingSec = useTokenSecurity(readChain.chainId, pair?.lendingAsset);
  const collateralSec = useTokenSecurity(readChain.chainId, pair?.collateralAsset);
  const securityLegs = [
    {
      leg: copy.desk.ticket.legLoanAsset,
      needed:
        pair !== null && needsSecurityCheck(readChain.chainId, pair.lendingAsset),
      verdict: lendingSec.data,
      errored: lendingSec.isError,
    },
    {
      leg: copy.desk.ticket.legCollateral,
      needed:
        pair !== null &&
        needsSecurityCheck(readChain.chainId, pair.collateralAsset),
      verdict: collateralSec.data,
      errored: collateralSec.isError,
    },
  ].filter((l) => l.needed);
  const securityBlocked = securityLegs.filter(
    (l) => l.errored || l.verdict === undefined || l.verdict.kind === 'block',
  );
  const securityOk = securityBlocked.length === 0;

  // Gasless posting additionally needs the order-book service (there
  // is nowhere else to publish the signed row) and the signing wallet.
  const gaslessReady = indexerConfigured() && signedOffer.canSign;
  // #1949 (Codex #2489 r1 P1) — a maker's Full opt-in that cannot complete at
  // a fill (blocked by the quote/liquidity refresh, or no ceiling) is NEVER
  // signed, and is never quietly signed as "Full off" either: the order would
  // carry different fee terms from the ones the maker chose. ONE predicate for
  // the button, the blocker text and the submit, so they cannot disagree.
  const makerFullInvalid =
    postMode === 'gasless' && makerFull.full && (makerFull.blocked || makerFull.maxCStar <= 0n);

  const canPost =
    fieldsComplete &&
    formError === null &&
    // Explicit consent gate (Codex #1145 round-1 P2 #2). `formError`
    // validates the terms only; the GASLESS path has no contract backstop
    // — the fill stamps `creatorRiskAndTermsConsent = true` from the
    // signature — so this gate is what stands for the consent.
    consent.given &&
    expiryOk &&
    !iocNeedsExpiry &&
    !overDurationCap &&
    decimalsReady &&
    fees.ready &&
    securityOk &&
    Boolean(walletClient) &&
    Boolean(publicClient) &&
    onSupportedChain &&
    !killed &&
    !busy &&
    !makerFullInvalid &&
    // #4475 — the stamp a borrower order binds is read and shown.
    openingStamp.known &&
    (postMode === 'onchain' || gaslessReady);

  // ---- submit — same sequence as OfferFlow.submitPost -----------------
  async function submit() {
    await withApprovals({
        setError: setErrorText,
        setBusy: (on) => {
          lockRef.current = on;
          setBusy(on);
        },
      }, submitSteps);
  }

  async function submitSteps(flow: ApprovalFlow) {
    if (killed) {
      setError(copy.killSwitch.disabled);
      return;
    }
    // #1961 review round 6 P1 — BOTH posting paths check the Terms, and
    // they check FIRST.
    //
    // `/desk` is exempt from the route gate so a held user can still
    // cancel a live signed order. That exemption is only safe while
    // every ORDER-CREATING path on the page is refused, and posting is
    // where this page creates exposure. The gasless path never reaches
    // `useDiamondWrite` at all — it signs and publishes through
    // `postSignedOffer` — so the write-level enforcement could not see
    // it, and the on-chain path would have mined an approval before
    // being refused.
    //
    // #4240 — the lock is taken BEFORE the Terms check: the check can wait
    // for a read that has not landed yet, and a second click in that
    // wait must not post a second order.
    if (lockRef.current) return; // synchronous re-entrancy lock
    lockRef.current = true;
    const terms = await termsVerdict();
    if (terms !== 'ok') {
      setError(
        terms === 'unknown'
          ? copy.errors.termsCheckUnavailable
          : copy.errors.termsNotAccepted,
      );
      lockRef.current = false;
      return;
    }
    setBusy(true);
    setError(null);
    setPostedHash(null);
    try {
      if (!address || !walletChain || !walletClient || !publicClient) {
        throw new Error(copy.wallet.connectFirst);
      }
      // Submit re-resolves against an EXACT reading, not the ticking one,
      // so the deadline posted on-chain is never rounded to a tick.
      //
      // Deliberate, and the rule's heuristic is what is wrong here: it
      // cannot see that `submit` only ever runs from the post button's
      // onClick (its single call site), so it treats this body as render
      // phase. Reading a ticking value here would be the regression --
      // it would post a deadline up to one tick stale.
      // eslint-disable-next-line react-hooks/purity
      const nowSec = Math.floor(Date.now() / 1000);
      // #4475 — the reviewed stamp bound, re-read live.
      const stampBound = await liveStampBound(publicClient, walletChain.diamondAddress);
      const payload = buildPayload(consent.given, nowSec, stampBound);
      if (!payload) {
        throw new Error(
          customExpiryTooFar()
            ? copy.desk.ticket.expiryTooFar
            : copy.desk.ticket.expiryInvalid,
        );
      }
      // #4431 rule C — the opening rule before any prompt: the copy never
      // asks for an approval or a permit for an offer it would refuse.
      await checkOpening('createOffer', [payload, 0n]);
      // The duration-cap gate above validated against the 5-min-cached
      // fee read — governance lowering maxOfferDurationDays inside that
      // window would let the user mine an approval ahead of an
      // OfferDurationExceedsCap revert. Re-read live before any
      // approval/write (same move as OfferFlow.submitPost).
      const liveFees = await readLiveProtocolFees(
        publicClient,
        walletChain.diamondAddress,
      );
      if (days > liveFees.maxOfferDurationDays) {
        void queryClient.invalidateQueries({ queryKey: ['protocolFees'] });
        throw new Error(copy.desk.ticket.overDurationCap(liveFees.maxOfferDurationDays));
      }
      // What the post sets aside in the creator's vault: the asset and
      // amount its commitment names, which the approval or the Permit2
      // signature must cover (#3379 B3 part 2c).
      const stake = offerStake(payload, { carryOver: false });
      const token = stake.asset;
      const lockedAmount = stake.amount;
      // The wallet's screen, both legs' pauses and the balance, read live
      // before any approval and again before every later prompt.
      await checkOpeningStep(flow, {
        publicClient,
        diamondAddress: walletChain.diamondAddress,
        wallet: address,
        assets: [payload.lendingAsset as `0x${string}`, payload.collateralAsset as `0x${string}`],
        pulls: [
          {
            token,
            amount: lockedAmount,
            symbol: side === 'lender' ? lendingMeta.data?.symbol : collateralMeta.data?.symbol,
          },
        ],
      });
      // First look BEFORE any approval/signature work (Codex #1134
      // round-5 P2): the ticket can sit open long enough for a custom
      // deadline to lapse, and the checks below end with either a
      // Permit2 EIP-712 prompt or a classic approval TRANSACTION —
      // gas that must never be spent on an offer the facet will
      // reject with OfferExpiryInPast. The post-approval last looks
      // further down stay: the deadline can also lapse while the
      // approval itself sits in the wallet/mempool.
      await assertExpiryStillValidLive(publicClient, payload.expiresAt);
      // The post's commitment is signed in the creator's vault domain
      // (#3379 B3 part 2c). A wallet without a vault signs against the
      // address the post itself creates it at, in the same transaction.
      const vault = await creatorVaultAddress(publicClient, walletChain.diamondAddress, address);
      // Permit2 first (#1038): one gasless signature — a witness transfer
      // with the VAULT as spender and the post's commitment as witness —
      // both proves the commitment and replaces the approval transaction.
      // Only when a fresh approval would be needed anyway AND the wallet
      // holds a standing token→Permit2 approval covering the amount.
      // Signature failure falls to classic; a failed post TRANSACTION
      // surfaces (and trips the session breaker so the manual retry
      // routes classic).
      if (permit2.canSign && permitCanCarry(stake)) {
        const viaPermit2 = await permit2RouteOpen({
          publicClient,
          token,
          owner: address,
          spender: walletChain.diamondAddress,
          permit2: permit2.permit2Address,
          amount: lockedAmount,
        });
        if (viaPermit2) {
          // The transaction deadline (#3412), read from chain time before
          // the signature: it is also the commitment's deadline. Outside
          // the catch: a failed read is not a Permit2 failure.
          const validUntil = await readTxValidUntil(publicClient);
          let proof: VaultProof | null = null;
          try {
            proof = await signOfferPostPermitProof({
              flow,
              walletClient,
              owner: address,
              chainId: walletChain.chainId,
              vault,
              params: payload,
              stake,
              deadline: validUntil,
            });
          } catch {
            proof = null; // wallet declined EIP-712 — classic path
          }
          if (proof) {
            // Last look BEFORE the write (and OUTSIDE the catch below
            // — a lapsed deadline is not a Permit2 failure and must
            // not trip the session breaker).
            await assertExpiryStillValidLive(publicClient, payload.expiresAt);
            try {
              const { hash } = await write(flow, 'createOffer', [payload, validUntil, proof]);
              afterPost(hash);
              return;
            } catch (permitErr) {
              permit2SendFailed(flow, permitErr);
              throw permitErr;
            }
          }
        }
      }
      await ensureAllowance({ flow,
        publicClient,
        walletClient,
        token,
        owner: address,
        spender: walletChain.diamondAddress,
        amount: lockedAmount,
      });
      // Last look AFTER the (possible) approval mined: the deadline
      // may have lapsed while the approval sat in the wallet/mempool.
      await assertExpiryStillValidLive(publicClient, payload.expiresAt);
      // The transaction deadline (#3412), read from chain time at the send;
      // also the deadline of the creator's commitment, signed now in its
      // vault's domain (#3379 B3 part 2c).
      const validUntil = await readTxValidUntil(publicClient);
      const proof = await signOfferPostProof({
        flow,
        walletClient,
        owner: address,
        chainId: walletChain.chainId,
        vault,
        params: payload,
        stake,
        deadline: validUntil,
      });
      const { hash } = await write(flow, 'createOffer', [payload, validUntil, proof]);
      afterPost(hash);
    } catch (err) {
      setError(captureTxError(err));
    } finally {
      setBusy(false);
      lockRef.current = false;
    }
  }

  function afterPost(hash: string) {
    setPostedHash(hash);
    consent.clear();
    setAmount('');
    void queryClient.invalidateQueries({ queryKey: ['deskBook'] });
    void queryClient.invalidateQueries({ queryKey: ['deskMarkets'] });
    void queryClient.invalidateQueries({ queryKey: ['activeOffers'] });
    void queryClient.invalidateQueries({ queryKey: ['myOffers'] });
  }

  // ---- submit — GASLESS path (#1131 slice D): one EIP-712 signature,
  // one POST to the indexer's signed book. No transaction, no
  // approvals, no escrow — the maker's funds move from their VAULT
  // free balance at fill time (`createSignedOfferVault`), which is why
  // the balance preflight below WARNS instead of blocking.
  async function submitGasless() {
    const flow = beginFlow();
    if (killed) {
      setError(copy.killSwitch.disabled);
      return;
    }
    // #1961 review round 6 P1 — BOTH posting paths check the Terms, and
    // they check FIRST.
    //
    // `/desk` is exempt from the route gate so a held user can still
    // cancel a live signed order. That exemption is only safe while
    // every ORDER-CREATING path on the page is refused, and posting is
    // where this page creates exposure. The gasless path never reaches
    // `useDiamondWrite` at all — it signs and publishes through
    // `postSignedOffer` — so the write-level enforcement could not see
    // it, and the on-chain path would have mined an approval before
    // being refused.
    //
    // #4240 — the lock is taken BEFORE the Terms check: the check can wait
    // for a read that has not landed yet, and a second click in that
    // wait must not post a second order.
    if (lockRef.current) return;
    lockRef.current = true;
    const terms = await termsVerdict();
    if (terms !== 'ok') {
      setError(
        terms === 'unknown'
          ? copy.errors.termsCheckUnavailable
          : copy.errors.termsNotAccepted,
      );
      lockRef.current = false;
      return;
    }
    setBusy(true);
    setError(null);
    setGaslessPosted(null);
    setGaslessFundsWarn(null);
    try {
      if (!address || !walletChain || !walletClient || !publicClient) {
        throw new Error(copy.wallet.connectFirst);
      }
      // Consent is LOAD-BEARING on this path, not just a UX gate (Codex
      // #1145 round-1 P2 #2): the signed wire order carries NO consent
      // field — `LibSignedOffer.toCreateOfferParams` stamps
      // `creatorRiskAndTermsConsent = true` at fill ("the signature IS
      // the consent") — so signing without the checkbox would
      // manufacture a consent the maker never gave. The on-chain path
      // has a contract backstop (`RiskAndTermsConsentRequired` reverts
      // a consent-false payload); this guard is the gasless
      // equivalent: the button gate can regress, this must not.
      if (!consent.given) {
        throw new Error(copy.desk.ticket.gaslessConsentRequired);
      }
      // #1145 round-2 (Codex P2) — a signed LENDER order must be
      // single-value to be consumable: the matcher's constant
      // collateral:principal ratio check (`SignedOfferRatioNotConstant`)
      // rejects every slice of a ranged lender order because lender
      // collateral is single-value by invariant. Collapse here —
      // structurally, not just via the fill-mode chip state — so the
      // signed wire order can never publish unmatchable partial depth.
      // #4475 — the reviewed stamp bound, re-read live first.
      const stampBound = await liveStampBound(publicClient, walletChain.diamondAddress);
      const built = buildPayload(
        consent.given,
        Math.floor(Date.now() / 1000),
        stampBound,
      );
      const payload = built === null ? null : collapseForSignedPost(built);
      if (!payload) {
        throw new Error(
          customExpiryTooFar()
            ? copy.desk.ticket.expiryTooFar
            : copy.desk.ticket.expiryInvalid,
        );
      }
      // A sanctioned signer's order could sit on the book but can never
      // bind on-chain (the fill Tier-1-gates both parties) — refuse to
      // post a structurally dead order.
      await assertMayOpenLive(
        publicClient,
        walletChain.diamondAddress,
        address,
      );
      // Same live duration-cap + paused-asset gates as the on-chain
      // path: the offer MATERIALIZES through createOffer at fill, so
      // an over-cap tenor or paused leg makes every future fill revert
      // — posting it would only be book pollution.
      const liveFees = await readLiveProtocolFees(
        publicClient,
        walletChain.diamondAddress,
      );
      if (days > liveFees.maxOfferDurationDays) {
        void queryClient.invalidateQueries({ queryKey: ['protocolFees'] });
        throw new Error(
          copy.desk.ticket.overDurationCap(liveFees.maxOfferDurationDays),
        );
      }
      // #3327 — the order signs the fees the review showed as its caps, so
      // a fee change since the review stops the post rather than signing
      // caps the maker never saw.
      if (
        liveFees.treasuryFeeBps !== fees.treasuryFeeBps ||
        !sameLifTerms(liveFees.lifTerms, fees.lifTerms)
      ) {
        void queryClient.invalidateQueries({ queryKey: ['protocolFees'] });
        throw new Error(copy.desk.ticket.feesChanged);
      }
      await Promise.all([
        assertAssetNotPausedLive({
          publicClient,
          diamondAddress: walletChain.diamondAddress,
          asset: payload.lendingAsset as `0x${string}`,
        }),
        assertAssetNotPausedLive({
          publicClient,
          diamondAddress: walletChain.diamondAddress,
          asset: payload.collateralAsset as `0x${string}`,
        }),
      ]);
      // GTT sanity on chain time — the route rejects a lapsed expiresAt
      // too, but failing here keeps the wallet from signing a dead order.
      await assertExpiryStillValidLive(publicClient, payload.expiresAt);
      // ESCROW-REALITY preflight — WARN, never block: a signed offer
      // escrows NOTHING at signing; the fill pulls the committed leg
      // from the maker's vault FREE balance (lender ⇒ amountMax of the
      // lending asset; borrower ⇒ collateralAmountMax of the
      // collateral). The maker may legitimately intend to fund the
      // vault later, so a shortfall only warns that fills will fail
      // while the funds aren't there. Advisory ⇒ read failures are
      // swallowed (no warning beats a false one).
      const stakeToken = (side === 'lender'
        ? payload.lendingAsset
        : payload.collateralAsset) as `0x${string}`;
      const stakeAmount =
        side === 'lender' ? payload.amountMax : payload.collateralAmountMax;
      try {
        // The contract's own free figure: tracked minus liens minus what
        // protected account mode holds back for queued payouts.
        const free = (await publicClient.readContract({
          address: walletChain.diamondAddress,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'freeHolding',
          args: [address, 0, stakeToken, 0n],
        })) as bigint;
        if (free < stakeAmount) {
          const dec =
            side === 'lender'
              ? lendingMeta.data?.decimals
              : collateralMeta.data?.decimals;
          const sym =
            (side === 'lender'
              ? lendingMeta.data?.symbol
              : collateralMeta.data?.symbol) ?? shortAddress(stakeToken);
          setGaslessFundsWarn(
            copy.desk.ticket.gaslessFundsWarn(
              dec !== undefined
                ? formatTokenAmountExact(stakeAmount, dec)
                : String(stakeAmount),
              sym,
            ),
          );
        }
      } catch {
        // advisory only — see above
      }
      // Nonce + deadline (see randomSignedOfferNonce and
      // GASLESS_GTC_DEADLINE_SECONDS for the two policies).
      //
      //  - GTT: `deadline = expiresAt` — the signature dies with the
      //    advertised expiry. Its chain-time sanity is already enforced
      //    by `assertExpiryStillValidLive` above (both bounds, against
      //    LIVE `block.timestamp`).
      //  - GTC: `chainNow + 7d`, anchored to the LIVE block timestamp
      //    (Codex #1145 round-2 P2) — never the device clock. A device
      //    clock running far AHEAD would otherwise sign an order that
      //    stays fillable until that future wall-time, leaving a
      //    gas-costing on-chain cancel as the maker's only revocation —
      //    exactly the unbounded exposure the 7-day policy exists to
      //    bound. `_vetSignedOffer` judges the deadline against
      //    `block.timestamp`, so chain time is the only honest anchor
      //    (the same doctrine as `assertExpiryStillValidLive`).
      // #3327 — drawn at or above the signer's cancel floor (a Diamond
      // that predates the floor has none).
      const nonce = randomSignedOfferNonce(
        (await readSignedOfferCancelFloor(
          publicClient,
          walletChain.diamondAddress,
          address as `0x${string}`,
        )) ?? 0n,
      );
      const deadline =
        payload.expiresAt !== 0n
          ? payload.expiresAt
          : (await liveChainTimestamp(publicClient)) +
            BigInt(GASLESS_GTC_DEADLINE_SECONDS);
      // #1949 — the maker's Full opt-in rides the signed artifact; unticked
      // signs the order with Full off, exactly as before. A ticked choice
      // that is not valid is refused, never downgraded (Codex #2489 r1 P1).
      if (makerFullInvalid) {
        throw new Error(
          makerFull.blocked ? copy.tariff.fullUnavailableNow : copy.tariff.maxCStarRequired,
        );
      }
      const makerFullIntent = makerFull.full
        ? {
            full: true,
            maxCStar: makerFull.maxCStar,
            allowDowngrade: makerFull.allowDowngrade,
          }
        : undefined;
      // The order states what held when it was signed: how the protocol
      // treats each token now, and the settings version of the maker's vault.
      // The desk shows no token as illiquid, so it signs none as illiquid.
      for (const token of [payload.lendingAsset, payload.collateralAsset]) {
        const illiquid = await isAssetIlliquidLive({
          publicClient,
          diamondAddress: walletChain.diamondAddress,
          asset: token,
          failClosed: true,
        });
        if (illiquid) throw new Error(copy.desk.ticket.gaslessIlliquid);
      }
      const settingsVersion = await shownSettingsVersion({
        reader: publicClient as unknown as SettingsReader,
        diamond: walletChain.diamondAddress,
        chainId: walletChain.chainId,
        account: address as `0x${string}`,
      });
      const order = wireFromCreatePayload(
        payload,
        address,
        nonce,
        deadline,
        {
          maxTreasuryFeeBps: liveFees.treasuryFeeBps,
          // #3649 — the initiation fee is term-scaled and the contract
          // compares the cap with the rate at the order's term rounded UP
          // (`LibInitiationFee.rateBpsUp`), so the cap is that rate. The
          // base rate would refuse every fill of a term past the base term.
          maxLoanInitiationFeeBps: lifRateBpsUp(liveFees.lifTerms, days),
        },
        { settingsVersion, lendingAssetIlliquid: false, collateralAssetIlliquid: false },
        makerFullIntent,
      );
      const signature = await signedOffer.sign(flow, order);
      const res = await postSignedOffer(
        walletChain.chainId,
        order,
        signature,
      );
      if (res === null || res.kind === 'unavailable') {
        throw noteReference(new Error(copy.desk.ticket.gaslessUnavailable), res?.reference ?? null);
      }
      if (res.kind === 'rejected') {
        throw noteReference(
          new Error(
            res.error === 'below-offer-floor'
              ? copy.desk.ticket.gaslessBelowFloor
              : res.error === 'below-cancel-floor'
                ? copy.desk.ticket.gaslessBelowCancelFloor
                : res.error === 'account-not-deployed'
                  ? copy.desk.ticket.gaslessNotSetUpOnNetwork
                  : res.error === 'settings-changed'
                    ? copy.desk.ticket.gaslessSettingsChanged
                    : copy.desk.ticket.gaslessRejected(res.error),
          ),
          res.reference,
        );
      }
      setGaslessPosted(res.orderHash);
      consent.clear();
      setAmount('');
      setMakerFull(FULL_TARIFF_OFF);
      void queryClient.invalidateQueries({ queryKey: ['deskSignedBook'] });
      // A signed post can CREATE a market — /offers/markets unions
      // active signed rows (Codex #1145 r4) — so the pair/tenor chips
      // and counts must refresh now, same as afterPost() on the
      // on-chain path, not on the next 30s poll (Codex #1145 r7 P3).
      void queryClient.invalidateQueries({ queryKey: ['deskMarkets'] });
    } catch (err) {
      setError(captureTxError(err), referenceOf(err));
    } finally {
      setBusy(false);
      lockRef.current = false;
    }
  }

  const text = copy.desk.ticket;

  // UX-009 — the FIRST unmet gate, in priority order, shown under the
  // disabled Post button. Gates that already render their own inline
  // message (self-collateral, expiry, duration cap, security) return
  // null so the note never duplicates them; a missing wallet is served
  // by the Connect button below instead of a reason line.
  const blockReason: string | null = (() => {
    if (!address || !walletClient || !publicClient) return null; // Connect button
    if (!onSupportedChain) return text.blockNetwork;
    if (killed) return null; // kill-switch banner already shown
    if (!pair) return text.blockNoMarket;
    if (selfCollateral) return null; // inline danger under the field
    if (!isPositiveDecimal(amount)) return text.blockAmount;
    if (!rateValid) return text.blockRate;
    if (!isPositiveDecimal(collateralAmount)) return text.blockCollateral;
    if (!expiryOk || iocNeedsExpiry || overDurationCap) return null; // inline hints
    if (!decimalsReady || !fees.ready) return text.blockLoading;
    if (securityBlocked.length > 0) return null; // security banner above
    if (postMode === 'gasless' && !gaslessReady) return text.blockGaslessService;
    // #1949 — a maker's Full opt-in that cannot complete at a fill is never
    // signed; the user unticks it or waits. A ceiling below today's quote is
    // NOT a block for a resting order (the control warns instead).
    if (makerFullInvalid) {
      return makerFull.blocked ? copy.tariff.fullUnavailableNow : copy.tariff.maxCStarRequired;
    }
    if (!consent.given) return text.blockConsent;
    return null;
  })();

  // UX-027 — an honest fee/commitment summary before consent: what the
  // escrowed leg is (worded for on-chain escrow vs gasless "at fill"),
  // plus the side's protocol fee (lender yield-fee net rate; borrower
  // one-time LIF on principal). Derived from the same payload the write
  // sends, so the numbers can't drift from the order.
  // #1949 — the principal the maker's tariff is quoted on: the order's FULL
  // size (the largest fill it permits), so the suggested ceiling covers any
  // partial fill — the basis the on-chain creator's arming form uses too.
  const makerFullPrincipal = useMemo((): bigint | undefined => {
    if (postMode !== 'gasless' || !fieldsComplete || !decimalsReady) return undefined;
    const payload = buildPayload(false, nowSec, PREVIEW_STAMP_BOUND);
    if (!payload) return undefined;
    return payload.amountMax > payload.amount ? payload.amountMax : payload.amount;
    // Not keyed on `nowSec`: the size does not move with the clock, and the
    // quote below would otherwise re-run every second.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [postMode, fieldsComplete, decimalsReady, side, form, fillMode, expiry, customExpiry, lendingMeta.data, collateralMeta.data]);

  const feePreview = useMemo((): { commit: string; fee: string; capNote: string | null } | null => {
    if (!fieldsComplete || !decimalsReady || !fees.ready || !fees.lifTerms) return null;
    const payload = buildPayload(false, nowSec, PREVIEW_STAMP_BOUND);
    if (!payload) return null;
    const lendDec = lendingMeta.data?.decimals ?? 18;
    const collDec = collateralMeta.data?.decimals ?? 18;
    const lendSym = lendingMeta.data?.symbol ?? '';
    const collSym = collateralMeta.data?.symbol ?? '';
    const gasless = postMode === 'gasless';
    // #3327 — a gasless order signs both fees as its caps; say so.
    const capNote = gasless
      ? text.feeCapNote(
          String(fees.treasuryFeeBps / 100),
          String(lifRateBpsUp(fees.lifTerms, days) / 100),
        )
      : null;
    if (side === 'lender') {
      const escrow = formatTokenAmountExact(payload.amountMax, lendDec);
      const netRate = (
        (Number(rate) * (10000 - fees.treasuryFeeBps)) /
        10000
      ).toFixed(2);
      return {
        commit: gasless
          ? text.commitAtFill(escrow, lendSym)
          : text.setAsideNow(escrow, lendSym),
        fee: text.netYield(netRate, String(fees.treasuryFeeBps / 100)),
        capNote,
      };
    }
    const lock = formatTokenAmountExact(payload.collateralAmountMax, collDec);
    // #3649 — the fee at this order's term, under the live rule.
    const lifAmt = lifFeeOf(payload.amountMax, fees.lifTerms, days);
    return {
      commit: gasless
        ? text.lockAtFill(lock, collSym)
        : text.lockNow(lock, collSym),
      fee: text.lifNote(
        lifRatePercentText(fees.lifTerms, days),
        formatTokenAmountExact(lifAmt, lendDec),
        lendSym,
      ),
      capNote,
    };
    // buildPayload reads only state captured by these deps, plus the
    // ticking clock (same pattern as simTx above).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    nowSec,
    fieldsComplete,
    decimalsReady,
    fees.ready,
    fees.treasuryFeeBps,
    fees.lifTerms,
    days,
    side,
    rate,
    postMode,
    form,
    fillMode,
    expiry,
    customExpiry,
    lendingMeta.data,
    collateralMeta.data,
    text,
  ]);

  // UX-027 — fill the escrowed-leg field from the wallet balance.
  const fillAmountMax = () => {
    if (lendingBalance.data === undefined || lendingMeta.data === undefined) return;
    setAmount(exactAmountString(lendingBalance.data, lendingMeta.data.decimals));
  };
  const fillCollateralMax = () => {
    if (collateralBalance.data === undefined || collateralMeta.data === undefined) {
      return;
    }
    setCollateralAmount(
      exactAmountString(collateralBalance.data, collateralMeta.data.decimals),
    );
  };
  const showAmountMax =
    side === 'lender' &&
    lendingBalance.data !== undefined &&
    lendingMeta.data !== undefined;
  const showCollateralMax =
    side === 'borrower' &&
    collateralBalance.data !== undefined &&
    collateralMeta.data !== undefined;

  return (
    <div className="card">
      <h2 className="card-title">{text.title}</h2>

      <div className="segmented" style={{ marginBottom: 12 }}>
        <button
          type="button"
          className={side === 'lender' ? 'active' : ''}
          onClick={() => setSide('lender')}
        >
          {text.sideLend}
        </button>
        <button
          type="button"
          className={side === 'borrower' ? 'active' : ''}
          onClick={() => setSide('borrower')}
        >
          {text.sideBorrow}
        </button>
      </div>

      <div className="field">
        <div className="field-label-row">
          <label htmlFor="desk-amount">
            {side === 'lender' ? text.amountLend : text.amountBorrow}
            {lendingMeta.data ? ` (${lendingMeta.data.symbol})` : ''}
          </label>
          {showAmountMax ? (
            <button
              type="button"
              className="input-max"
              onClick={fillAmountMax}
              title={copy.desk.walletBalanceTitle(exactAmountString(lendingBalance.data!, lendingMeta.data!.decimals), lendingMeta.data!.symbol)}
            >
              {text.max}
            </button>
          ) : null}
        </div>
        <input
          id="desk-amount"
          className="input"
          inputMode="decimal"
          placeholder="0.0"
          value={amount}
          onChange={(e) => {
            setAmount(e.target.value.trim());
          }}
        />
        {lendingMeta.data ? (
          <AmountPrecisionHint
            value={amount}
            decimals={lendingMeta.data.decimals}
            symbol={lendingMeta.data.symbol}
          />
        ) : null}
      </div>

      <div className="field">
        <label htmlFor="desk-rate">
          {side === 'lender' ? text.rateLend : text.rateBorrow}
        </label>
        <input
          id="desk-rate"
          className="input"
          inputMode="decimal"
          placeholder="5.0"
          title={text.rateBpsNote}
          value={rate}
          onChange={(e) => {
            setRate(e.target.value.trim());
          }}
        />
      </div>

      {/* The collateral ASSET is the selected market's — read-only, so
          the ticket can never post into a pair the ladder isn't
          showing. Switching pairs (custom included) happens in the
          header. */}
      <div className="field">
        <label>{side === 'lender' ? text.collateralRequire : text.collateralLock}</label>
        <p id="desk-collateral-asset" className="muted" style={{ margin: 0 }}>
          {pair
            ? `${collateralMeta.data ? `${collateralMeta.data.symbol} · ` : ''}${shortAddress(pair.collateralAsset)}`
            : copy.desk.statUnknown}
        </p>
        {pair ? (
          <p className="field-hint">{text.collateralFixedNote}</p>
        ) : null}
      </div>
      {selfCollateral ? (
        <p className="field-hint" style={{ color: 'var(--danger)' }}>
          {text.selfCollateral}
        </p>
      ) : null}

      <div className="field">
        <div className="field-label-row">
          <label htmlFor="desk-collateral-amount">
            {text.collateralAmount}
            {collateralMeta.data ? ` (${collateralMeta.data.symbol})` : ''}
          </label>
          {showCollateralMax ? (
            <button
              type="button"
              className="input-max"
              onClick={fillCollateralMax}
              title={copy.desk.walletBalanceTitle(exactAmountString(collateralBalance.data!, collateralMeta.data!.decimals), collateralMeta.data!.symbol)}
            >
              {text.max}
            </button>
          ) : null}
        </div>
        <input
          id="desk-collateral-amount"
          className="input"
          inputMode="decimal"
          placeholder="0.0"
          value={collateralAmount}
          onChange={(e) => {
            setCollateralAmount(e.target.value.trim());
          }}
        />
        {collateralMeta.data ? (
          <AmountPrecisionHint
            value={collateralAmount}
            decimals={collateralMeta.data.decimals}
            symbol={collateralMeta.data.symbol}
          />
        ) : null}
      </div>

      <div className="field">
        <label>{text.expiryLabel}</label>
        <div className="desk-chips" role="group" aria-label={text.expiryLabel}>
          {(
            [
              ['gtc', text.expiryGtc],
              ['24h', '24h'],
              ['7d', '7d'],
              ['custom', text.expiryCustom],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              className={`desk-chip${expiry === value ? ' active' : ''}`}
              title={
                value === 'gtc' ? text.expiryGtcTitle : text.expiryGttTitle
              }
              onClick={() => {
                setExpiry(value);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        {/* Naive-user redesign — what the selected choice means, visible
            (the chip tooltips alone are invisible on touch screens). */}
        <p className="field-hint">
          {expiry === 'gtc'
            ? // #2378 r4 — a free signed offer cannot stay open indefinitely:
              // its signature carries a 7-day deadline (see
              // GASLESS_GTC_DEADLINE_SECONDS), so say that instead of
              // "until you cancel".
              postMode === 'gasless'
              ? text.expiryGtcSignedHint
              : text.expiryGtcTitle
            : text.expiryGttTitle}
        </p>
        {expiry === 'custom' ? (
          <input
            className="input"
            type="datetime-local"
            style={{ marginTop: 8 }}
            value={customExpiry}
            onChange={(e) => {
              setCustomExpiry(e.target.value);
            }}
          />
        ) : null}
        {expiry === 'custom' && customExpiry !== '' && !expiryOk ? (
          <p className="field-hint" style={{ color: 'var(--danger)' }}>
            {customExpiryTooFar() ? text.expiryTooFar : text.expiryInvalid}
          </p>
        ) : null}
      </div>

      <div className="field">
        <label>{text.fillModeLabel}</label>
        <div className="desk-chips" role="group" aria-label={text.fillModeLabel}>
          {(
            [
              [FILL_PARTIAL, text.fillPartial, text.fillPartialHint],
              [FILL_AON, text.fillAon, text.fillAonHint],
              [FILL_IOC, text.fillIoc, text.fillIocHint],
            ] as const
          ).map(([value, label, hint]) => {
            // Partial is not offerable for gasless lender posts — see
            // gaslessLenderSingleFill above.
            const unavailable =
              value === FILL_PARTIAL && gaslessLenderSingleFill;
            return (
              <button
                key={value}
                type="button"
                className={`desk-chip${effectiveFillMode === value ? ' active' : ''}`}
                title={unavailable ? text.gaslessLenderAonNote : hint}
                disabled={unavailable}
                onClick={() => {
                  setFillMode(value);
                }}
              >
                {label}
              </button>
            );
          })}
        </div>
        {/* What the selected choice means, visible (see the expiry note).
            #2378 r1 — always shown; a signed lend offer's constraint is
            stated BESIDE it, not instead of it, so a lender who picks
            "Short-lived" in sign-only mode still sees what that means. */}
        <p className="field-hint">
          {effectiveFillMode === FILL_AON
            ? text.fillAonHint
            : effectiveFillMode === FILL_IOC
              ? text.fillIocHint
              : text.fillPartialHint}
        </p>
        {gaslessLenderSingleFill ? (
          <p className="field-hint">{text.gaslessLenderAonNote}</p>
        ) : null}
        {iocNeedsExpiry ? (
          <p className="field-hint" style={{ color: 'var(--danger)' }}>
            {text.iocNeedsExpiry}
          </p>
        ) : null}
      </div>

      {/* #1131 slice D — posting mode. On-chain stays the default; the
          gasless chip only changes HOW the order publishes (signature +
          book POST), never the terms above. */}
      <div className="field">
        <label>{text.modeLabel}</label>
        <div className="desk-chips" role="group" aria-label={text.modeLabel}>
          {(
            [
              ['onchain', text.modeOnchain, text.modeOnchainHint],
              ['gasless', text.modeGasless, text.modeGaslessHint],
            ] as const
          ).map(([value, label, hint]) => (
            <button
              key={value}
              type="button"
              className={`desk-chip${postMode === value ? ' active' : ''}`}
              title={hint}
              onClick={() => {
                setPostMode(value);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        {postMode === 'gasless' ? (
          <p className="field-hint">
            {indexerConfigured()
              ? `${text.modeGaslessHint} ${text.gaslessEscrowNote}`
              : text.gaslessNeedsIndexer}
          </p>
        ) : (
          <p className="field-hint">{text.modeOnchainHint}</p>
        )}
      </div>

      <p className="muted" style={{ fontSize: '0.8rem' }}>
        {text.tenorNote(formatDurationDays(days))}
      </p>
      {overDurationCap && fees.ready ? (
        <p className="field-hint" style={{ color: 'var(--danger)' }}>
          {text.overDurationCap(fees.maxOfferDurationDays)}
        </p>
      ) : null}

      {securityBlocked.length > 0 && fieldsComplete ? (
        <div className="banner banner-warn" role="status" style={{ marginBottom: 8 }}>
          <span className="banner-body">
            {securityBlocked
              .map((l) =>
                l.verdict?.kind === 'block'
                  ? text.securityBlocked(l.leg, l.verdict.reasons.join('; '))
                  : text.securityUnknown(l.leg),
              )
              .join(' ')}
          </span>
        </div>
      ) : null}

      <CollateralPrecheck tx={precheckTx} />

      {/* UX-027 — fee & commitment summary before consent. */}
      {feePreview ? (
        <div className="desk-fee-preview" role="note">
          <p className="desk-fee-preview-title">{text.feePreviewTitle}</p>
          <p>{feePreview.commit}</p>
          <p>{feePreview.fee}</p>
          {feePreview.capNote ? <p>{feePreview.capNote}</p> : null}
        </div>
      ) : null}

      <OpeningStampList review={openingStamp} />

      {/* #1949 — the maker's Full tariff opt-in, signed into a gasless order. */}
      {postMode === 'gasless' && pair && fieldsComplete ? (
        <FullTariffOptIn
          role="maker"
          lendingAsset={pair.lendingAsset as `0x${string}`}
          principal={makerFullPrincipal}
          durationDays={days}
          value={makerFull}
          onChange={setMakerFull}
        />
      ) : null}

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
      {/* UX-016 — the auto-untick after a term edit, explained. */}
      <ConsentWithdrawnNote consent={consent} message={text.consentRecheck} />

      <SimulationPreview tx={simTx} result={preSign.result} />

      {killed ? (
        <div className="banner banner-warn" role="alert" style={{ margin: '8px 0' }}>
          <span className="banner-body">{copy.killSwitch.disabled}</span>
        </div>
      ) : null}

      {error ? (
        <p style={{ color: 'var(--danger)', fontSize: '0.85rem' }}>
          {error}
          <ServiceReference reference={errorRef} />
        </p>
      ) : null}
      {postedHash ? (
        <p className="cluster" style={{ alignItems: 'center', gap: 6, color: 'var(--ok)' }}>
          <CircleCheck size={16} aria-hidden />
          <span>
            {text.posted} — {text.postedNext}
          </span>
        </p>
      ) : null}
      {gaslessPosted ? (
        <p className="cluster" style={{ alignItems: 'center', gap: 6, color: 'var(--ok)' }}>
          <CircleCheck size={16} aria-hidden />
          <span>{text.gaslessPosted}</span>
        </p>
      ) : null}
      {gaslessFundsWarn ? (
        <div className="banner banner-warn" role="status" style={{ margin: '8px 0' }}>
          <span className="banner-body">{gaslessFundsWarn}</span>
        </div>
      ) : null}

      {/* UX-009 — a disconnected wallet gets a Connect button here, not
          a dead-disabled Post; the ticket has no wallet affordance
          otherwise. */}
      {!address ? (
        <button
          type="button"
          className="btn btn-primary btn-block"
          onClick={() => setOpen(true)}
        >
          {copy.wallet.connect}
        </button>
      ) : (
        <button
          type="button"
          className="btn btn-primary btn-block"
          disabled={!canPost}
          onClick={() =>
            void (postMode === 'gasless' ? submitGasless() : submit())
          }
        >
          {postMode === 'gasless'
            ? busy
              ? text.gaslessPosting
              : text.gaslessPost
            : busy
              ? text.posting
              : text.post}
        </button>
      )}
      {/* UX-009 — the first unmet gate, so the greyed button says why. */}
      {blockReason ? (
        <p data-testid="post-blocker" className="field-hint" style={{ textAlign: 'center', marginTop: 6 }}>
          {blockReason}
        </p>
      ) : null}
    </div>
  );
}
