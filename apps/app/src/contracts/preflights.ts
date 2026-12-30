/**
 * Submit-time preflights — the LIVE reads every write path runs
 * immediately before an approval or signature. The review checklists
 * run on CACHED queries (fine for display); these exist because
 * an approve() or an NFT's own send succeeds regardless of balances,
 * pauses, or ownership, so any stale fact turns into a wasted,
 * user-paid transaction unless it's re-checked at the moment of truth.
 *
 * Failure postures (deliberate, per check):
 *   - balance / ownership: FAIL CLOSED — nothing has been sent yet,
 *     so blocking on an unreadable chain is free and re-trying is
 *     cheap. A stale "yes" is exactly the bug class.
 *   - pause: FAIL OPEN on read errors — the contract still guards
 *     (requireAssetNotPaused); the read exists only to save gas.
 */
import { erc20Abi } from 'viem';
import type { PublicClient } from 'viem';
import {
  BaseError,
  ContractFunctionRevertedError,
  ContractFunctionZeroDataError,
} from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { copy } from '../content/copy';
import { acceptBlockReason } from './acceptErrors';
import { loanGraceSeconds, type GraceBucket } from '@vaipakam/lib/loanClock';
import { defaultGraceSeconds } from '../lib/grace';
import { formatTokenAmount } from '../lib/format';
import { PositionGoneError, readPositionOwnerOn } from './positionNft';
import { LIQUIDITY_ANSWER, liquidNow } from '@vaipakam/lib/liquidityAnswer';
import { simulateNamedStep } from './settingsVersion';

export { defaultGraceSeconds };

/** Live ERC-20 balance gate. Throws `needMore` when short; throws the
 *  transport error when the read fails (fail closed). */
export async function assertErc20BalanceLive(opts: {
  publicClient: PublicClient;
  token: `0x${string}`;
  owner: `0x${string}`;
  amount: bigint;
  symbol?: string;
}): Promise<void> {
  let held: bigint;
  try {
    held = await opts.publicClient.readContract({
      address: opts.token,
      abi: erc20Abi,
      functionName: 'balanceOf',
      args: [opts.owner],
    });
  } catch {
    // Fail closed, in words the user can act on — a raw viem
    // transport message is not a next step.
    throw new Error(copy.errors.checkRetry);
  }
  if (held < opts.amount) {
    // F-20260703-005 (#988) — tell the user HOW MUCH is missing, not
    // just that something is. The decimals read runs only on this
    // failure path; if it fails, fall back to the amount-less message
    // rather than formatting the shortfall at a guessed scale (a wrong
    // number is worse than none).
    let shortBy: string | undefined;
    try {
      const decimals = await opts.publicClient.readContract({
        address: opts.token,
        abi: erc20Abi,
        functionName: 'decimals',
      });
      shortBy = formatTokenAmount(opts.amount - held, decimals);
    } catch {
      shortBy = undefined;
    }
    throw new Error(
      shortBy
        ? copy.errors.needMoreBy(shortBy, opts.symbol ?? copy.errors.requiredAssetFallback)
        : copy.errors.needMore(opts.symbol ?? copy.errors.requiredAssetFallback),
    );
  }
}

/** Live per-asset pause gate (AdminFacet.isAssetPaused). Fail-open on
 *  read errors — createOffer/acceptOffer still enforce the pause. */
export async function assertAssetNotPausedLive(opts: {
  publicClient: PublicClient;
  diamondAddress: `0x${string}`;
  asset: `0x${string}`;
}): Promise<void> {
  const paused = await opts.publicClient
    .readContract({
      address: opts.diamondAddress,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'isAssetPaused',
      args: [opts.asset],
    })
    .catch(() => false);
  if (paused) {
    throw new Error(copy.errors.assetPaused);
  }
}

/** Live position-NFT ownership gate. Throws when the
 *  connected wallet no longer holds the position (transferred or closed)
 *  or the read fails — fail closed either way, nothing was sent. */
export async function assertPositionNftHeldLive(opts: {
  publicClient: PublicClient;
  diamondAddress: `0x${string}`;
  tokenId: string;
  expectedOwner: `0x${string}`;
}): Promise<void> {
  let owner: string;
  try {
    owner = (await readPositionOwnerOn(opts.publicClient, opts.diamondAddress, BigInt(opts.tokenId))) as string;
  } catch (err) {
    // Fail closed either way, but say the TRUE thing: only the chain's own
    // answer means the token is gone (closed or claimed → the position
    // really moved); any other failure means we couldn't check —
    // "transferred" would be a false claim and "refresh" wouldn't help.
    throw new Error(err instanceof PositionGoneError ? copy.errors.positionMoved : copy.errors.checkRetry);
  }
  if (owner.toLowerCase() !== opts.expectedOwner.toLowerCase()) {
    throw new Error(copy.errors.positionMoved);
  }
}

/** The grace a loan of this term opened NOW would record, as the contract
 *  answers it (`ConfigFacet.getOpeningGrace`). For an offer or a request that
 *  has not become a loan yet; an open loan keeps the schedule it opened with,
 *  so read {@link readLoanGraceSecondsLive} for one. A FAILED read THROWS:
 *  the built-in schedule in its place could enable signing against a wrong
 *  grace label. Callers show a retry instead. */
export async function readOpeningGraceSecondsLive(opts: {
  publicClient: PublicClient;
  diamondAddress: `0x${string}`;
  durationDays: number;
}): Promise<bigint> {
  const [, graceSeconds] = (await opts.publicClient.readContract({
    address: opts.diamondAddress,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'getOpeningGrace',
    args: [BigInt(opts.durationDays)],
  })) as readonly [number, bigint];
  return graceSeconds;
}

/** The grace an OPEN loan is held to: the rows of the schedule it recorded
 *  when it opened (`Loan.graceSchedule`), walked by its live term. A later
 *  change of the schedule for new loans never reaches it. A FAILED read
 *  THROWS, for the reason above: a wrong window could also refuse a valid
 *  repayment. */
export async function readLoanGraceSecondsLive(opts: {
  publicClient: PublicClient;
  diamondAddress: `0x${string}`;
  /** The live loan's own terms (`LoanLive` carries both). */
  loan: { durationDays: bigint; graceSchedule: number };
}): Promise<bigint> {
  const { durationDays, graceSchedule } = opts.loan;
  // Number 0 is the built-in schedule, which the contract stores no rows for.
  const rows =
    graceSchedule === 0
      ? []
      : ((await opts.publicClient.readContract({
          address: opts.diamondAddress,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'getGraceSchedule',
          args: [graceSchedule],
        })) as readonly GraceBucket[]);
  const seconds = loanGraceSeconds(new Map([[graceSchedule, rows]]), graceSchedule, durationDays);
  if (seconds === null) throw new Error(copy.errors.checkRetry);
  return seconds;
}

/** `VaipakamDiamond.FunctionDoesNotExist()` — the Diamond fallback's
 *  revert for a selector no facet hosts. No arguments, so the revert data
 *  is exactly these four bytes. */
const FUNCTION_DOES_NOT_EXIST_SELECTOR = '0xa9ad62f8';

/** True when a viem contract call reverted with the Diamond's own
 *  `FunctionDoesNotExist()`. Read from the error's STRUCTURE, never its
 *  message: viem keeps the revert data on `raw` whether or not it could
 *  decode it — decoded is the normal case now that the combined Diamond
 *  ABI carries the proxy's errors (#2399), undecoded what an ABI without
 *  that declaration leaves (and then `signature` carries it too). */
export function isFunctionDoesNotExistRevert(e: unknown): boolean {
  const reverted =
    e instanceof BaseError
      ? (e.walk((x) => x instanceof ContractFunctionRevertedError) as
          | ContractFunctionRevertedError
          | null)
      : null;
  if (!reverted) return false;
  const raw = reverted.signature ?? reverted.raw ?? '';
  return raw.toLowerCase().startsWith(FUNCTION_DOES_NOT_EXIST_SELECTOR);
}

/** True when a contract read failed because the Diamond doesn't cut the
 *  selector — as opposed to a transient RPC/ABI error. Shared by the
 *  accept signers' gate previews and the signed-fill KYC preflight so
 *  every "older deploy without the view" branch classifies identically.
 *
 *  Structural first (#2399): once the combined ABI declared the proxy's
 *  error, viem began DECODING it, and the decoded message reads
 *  `FunctionDoesNotExist()` with no selector in it — a text match on the
 *  selector alone stopped recognising the very revert it exists for. The
 *  text match stays as the fallback for errors that are not viem's.
 *
 *  #4645: for a viem error the structural check IS the answer. Its message
 *  text can carry what an RPC wrote, and a phrase there must not make a
 *  feature read as absent (an absent feature is hidden, #4642), so the text
 *  fallback runs only for an error viem did not produce. */
export function isMissingSelectorError(e: unknown): boolean {
  if (isFunctionDoesNotExistRevert(e)) return true;
  if (e instanceof BaseError) return false;
  const msg = String(
    (e as { data?: string; message?: string })?.data ??
      (e as Error)?.message ??
      '',
  );
  return /function does not exist|functiondoesnotexist|functionnotfound|0xa9ad62f8/i.test(msg);
}

/** LiquidityStatus enum values (LibVaipakam): 0 = Liquid, 1 = Illiquid. */
export const LIQUIDITY_LIQUID = 0;

/** Live liquidity read for one asset. Returns true when ILLIQUID.
 *  Zero address (no collateral leg) is never illiquid. An answer that
 *  rests on a price the protocol cannot use now is not known, the same as
 *  a failed read, never "illiquid". Fail-open on
 *  read errors for WARNING purposes only — callers that must fail
 *  closed should not use this helper. */
export async function isAssetIlliquidLive(opts: {
  publicClient: PublicClient;
  diamondAddress: `0x${string}`;
  asset: string;
  /** Throw on read failure instead of assuming liquid. Use wherever
   *  the answer gates a DISCLOSURE (an unknown must not silently
   *  render as "liquid, no warning needed"). */
  failClosed?: boolean;
}): Promise<boolean> {
  if (
    !opts.asset ||
    opts.asset.toLowerCase() === '0x0000000000000000000000000000000000000000'
  ) {
    return false;
  }
  let liquid: boolean | null;
  try {
    liquid = liquidNow(await opts.publicClient.readContract({
      address: opts.diamondAddress,
      abi: DIAMOND_ABI_VIEM,
      functionName: LIQUIDITY_ANSWER,
      args: [opts.asset as `0x${string}`],
    }));
  } catch {
    liquid = null;
  }
  if (liquid === null && opts.failClosed) throw new Error(copy.errors.checkRetry);
  return liquid === false;
}

/**
 * #1145 (Codex round-3 P2) — fail a SIGNED-OFFER fill BEFORE the
 * AcceptTerms signature and allowance approval when tiered KYC
 * enforcement would reject it on-chain. The materialized fill runs
 * `_acceptOffer`'s check — `ProfileFacet.meetsKYCRequirement` for BOTH
 * parties at the transaction's numeraire value — and reverts
 * `KYCRequired`; the direct-accept signer previews its gates before any
 * signature, so the signed path must too. A signed order has no offer
 * id until it materializes, so the offer-keyed previews
 * (`OfferPreviewFacet.previewAccept`, the #627
 * `calculateTransactionValueNumeraire` view) can't be reused — the
 * value is recomputed here mirroring
 * `OfferAcceptFacet._liquidNumeraireValue` exactly: each LIQUID leg
 * contributes `amount × price × 1e18 / 10^feedDecimals /
 * 10^tokenDecimals` (OracleFacet.getAssetPrice); an illiquid/unpriced
 * leg contributes 0. A just-materialized offer can carry no sale link,
 * so the sale-vehicle collateral substitution never applies.
 *
 * Gated on `AdminFacet.isKYCEnforcementEnabled` FIRST, so the retail
 * deploy (enforcement OFF — `meetsKYCRequirement` short-circuits true)
 * pays one cheap read and zero oracle round-trips — the same
 * flag-gating `IntentPreviewFacet.previewIntent` applies for the same
 * reason. This makes the preflight a no-op passthrough on retail while
 * staying real on the KYC-enabled industrial forks.
 *
 * Fail postures: a missing selector (older deploy without the getter)
 * PASSES — the contract still enforces; any transport failure fails
 * CLOSED (retrying is free, a wasted signature + approval is not — the
 * same posture as the direct signer's risk-gate preview).
 */
export async function assertSignedFillKycEligibleLive(opts: {
  publicClient: PublicClient;
  diamondAddress: `0x${string}`;
  /** The order's maker (`order.signer`). */
  maker: `0x${string}`;
  /** The prospective taker (the connected wallet). */
  taker: `0x${string}`;
  lendingAsset: `0x${string}`;
  /** Role-aware effective principal — what `_acceptOffer` gates KYC
   *  on: a LENDER order's headline max (`amountMax`), a BORROWER
   *  order's headline floor (`amount`). */
  lendingAmount: bigint;
  collateralAsset: `0x${string}`;
  collateralAmount: bigint;
}): Promise<void> {
  let enforced: boolean;
  try {
    enforced = (await opts.publicClient.readContract({
      address: opts.diamondAddress,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'isKYCEnforcementEnabled',
    })) as boolean;
  } catch (err) {
    if (isMissingSelectorError(err)) return; // pre-getter deploy — the contract still enforces
    throw new Error(copy.errors.checkRetry);
  }
  if (!enforced) return; // retail default — the on-chain check short-circuits true

  let makerOk: boolean;
  let takerOk: boolean;
  try {
    const [lendValue, collValue] = await Promise.all([
      liquidNumeraireValueLive(opts, opts.lendingAsset, opts.lendingAmount),
      liquidNumeraireValueLive(opts, opts.collateralAsset, opts.collateralAmount),
    ]);
    const valueNumeraire = lendValue + collValue;
    [makerOk, takerOk] = (await Promise.all([
      opts.publicClient.readContract({
        address: opts.diamondAddress,
        abi: DIAMOND_ABI_VIEM,
        functionName: 'meetsKYCRequirement',
        args: [opts.maker, valueNumeraire],
      }),
      opts.publicClient.readContract({
        address: opts.diamondAddress,
        abi: DIAMOND_ABI_VIEM,
        functionName: 'meetsKYCRequirement',
        args: [opts.taker, valueNumeraire],
      }),
    ])) as [boolean, boolean];
  } catch {
    throw new Error(copy.errors.checkRetry);
  }
  if (!makerOk || !takerOk) {
    throw new Error(copy.desk.signed.kycBlocked);
  }
}

/** `LibVaipakam.RiskAccessLevel` ordinals (BlueChipOnly = 0,
 *  BroadLiquid = 1, IlliquidCustom = 2). */
const RISK_LEVEL_BROAD_LIQUID = 1;
const RISK_LEVEL_ILLIQUID_CUSTOM = 2;

/**
 * #1145 (Codex round-6 P2) — fail a SIGNED-OFFER fill BEFORE the
 * AcceptTerms signature and allowance approval when the progressive
 * risk-access gate (#671/#728) would reject it on-chain. A signed
 * order's MAKER is never gated at signing (nothing touches the chain),
 * so the fill is where their create-time gate finally runs: the
 * materialization (`OfferCreateFacet` create chokepoint,
 * OfferCreateFacet.sol:882) asserts the MAKER against the pair, and the
 * loan-init gate (`LoanFacet._maybeRunInitialRiskGates`,
 * LoanFacet.sol:608-646) re-asserts the maker (standing consent only)
 * and gates the TAKER via `assertAcceptorMayTransact`. A down-tiered /
 * consent-revoked maker or an under-tiered taker therefore reverts
 * `RiskTierTooLow` / `IlliquidPairNotConsented` /
 * `MidTierPairNotAcknowledged` only at the write — after the taker
 * signed and possibly mined an approval — unless it's previewed here.
 *
 * WHY NOT `previewOfferAcceptBlock`: it is offerId-keyed
 * (RiskPreviewFacet.sol:71) and a signed order has no offer id until it
 * materializes mid-fill. Instead this composes the party/pair-keyed
 * views `RiskAccessFacet` exposes for exactly this pre-flight purpose
 * ("Surfaced so the frontend can pre-flight the gate" —
 * RiskAccessFacet.sol:469), which are the SAME primitives
 * `LibRiskAccess.previewActorBlock` (LibRiskAccess.sol:482-500) chains:
 *   - `pairRequiredRiskLevel(pair)`  = `_pairRequiredLevel`;
 *   - `getEffectiveRiskTier(actor)`  = `effectiveTier` (read-time
 *     re-locked: stale terms anchor + raise-cooldown both fold in);
 *   - `hasIlliquidPairConsent(actor, pair)` = `_illiquidConsentEffective`
 *     (set + version-fresh + arming cooldown elapsed);
 *   - `midTierStrictBlocked(actor, pair)`   = `midTierStrictBlock`.
 * The PairId is built from the signed order verbatim — the same fields
 * `toCreateOfferParams` materializes, which both enforcing gates
 * classify against, so preview and gate cannot disagree on the pair.
 *
 * MAKER posture: exact `previewActorBlock` mirror (tier, then standing
 * illiquid consent, then strict-mode mid-tier ack) — both enforcing
 * sites gate the maker standing-consent-only (the creator authors no
 * #662 accept ack).
 *
 * TAKER posture: `assertAcceptorMayTransact` (LibRiskAccess.sol:366)
 * additionally lets the taker's #662 acknowledgement SUBSTITUTE for a
 * standing illiquid-pair consent — but only for legs the gate VERIFIED
 * illiquid via its own liquidity check (`_ackCoversIlliquidLegs`'s
 * `*AckVerified` flags, LibRiskAccess.sol:445-470). On THIS flow that
 * substitution can never be the deciding factor: the signed-fill
 * signer (useSignedOfferAcceptTermsSigning) hard-aborts on any
 * live-illiquid leg before signing (the compact confirm has
 * no in-kind-default disclosure surface), so an `IlliquidCustom`-
 * required pair that would reach the write owes its level to a
 * non-liquidity reason (derived tier-0 asset, rental prepay) —
 * exactly the legs the ack is never verified for and standing consent
 * remains mandatory. Requiring the taker's standing consent here is
 * therefore exact for this flow, not a lossy approximation.
 *
 * Gated on `ConfigFacet.getRiskAccessGateEnabled` FIRST
 * (ConfigFacet.sol:1865) — the retail deploy (gate OFF, the deploy
 * default) pays one cheap read and passes through, the same
 * flag-gating posture as the KYC preflight above.
 *
 * Fail postures (matching the KYC preflight): a missing selector
 * PASSES — an older deploy without the gate machinery (or its views)
 * still enforces on-chain; any transport failure fails CLOSED
 * (retrying is free, a wasted signature + approval is not).
 */
export async function assertSignedFillRiskAccessLive(opts: {
  publicClient: PublicClient;
  diamondAddress: `0x${string}`;
  /** The order's maker (`order.signer`). */
  maker: `0x${string}`;
  /** The prospective taker (the connected wallet). */
  taker: `0x${string}`;
  lendingAsset: `0x${string}`;
  /** `LibVaipakam.AssetType` ordinal of the lending leg (`order.assetType`). */
  lendingAssetType: number;
  lendingTokenId: bigint;
  collateralAsset: `0x${string}`;
  collateralAssetType: number;
  collateralTokenId: bigint;
  prepayAsset: `0x${string}`;
}): Promise<void> {
  let gateEnabled: boolean;
  try {
    gateEnabled = (await opts.publicClient.readContract({
      address: opts.diamondAddress,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'getRiskAccessGateEnabled',
    })) as boolean;
  } catch (err) {
    if (isMissingSelectorError(err)) return; // pre-gate deploy — nothing to mirror
    throw new Error(copy.errors.checkRetry);
  }
  if (!gateEnabled) return; // retail default — every enforcing site short-circuits

  // The exact PairId both enforcing gates classify against — the
  // signed order's fields verbatim (`toCreateOfferParams` copies them
  // into the materialized offer unchanged). `pairKey` canonicalizes
  // ERC-20 token ids / unused prepay on-chain, so passing them through
  // is safe for every asset shape.
  const pair = {
    lendAsset: opts.lendingAsset,
    lendType: opts.lendingAssetType,
    lendTokenId: opts.lendingTokenId,
    collAsset: opts.collateralAsset,
    collType: opts.collateralAssetType,
    collTokenId: opts.collateralTokenId,
    prepayAsset: opts.prepayAsset,
  };

  let blocked: boolean;
  try {
    const [required, makerTier, takerTier] = (await Promise.all([
      opts.publicClient.readContract({
        address: opts.diamondAddress,
        abi: DIAMOND_ABI_VIEM,
        functionName: 'pairRequiredRiskLevel',
        args: [pair],
      }),
      opts.publicClient.readContract({
        address: opts.diamondAddress,
        abi: DIAMOND_ABI_VIEM,
        functionName: 'getEffectiveRiskTier',
        args: [opts.maker],
      }),
      opts.publicClient.readContract({
        address: opts.diamondAddress,
        abi: DIAMOND_ABI_VIEM,
        functionName: 'getEffectiveRiskTier',
        args: [opts.taker],
      }),
    ])) as [number, number, number];

    if (Number(makerTier) < Number(required) || Number(takerTier) < Number(required)) {
      blocked = true; // RiskTierTooLow, either party
    } else if (Number(required) === RISK_LEVEL_ILLIQUID_CUSTOM) {
      // Standing per-pair consent, BOTH parties (taker included — see
      // the header note on why the #662 ack substitution can never
      // decide this flow).
      const [makerConsent, takerConsent] = (await Promise.all([
        opts.publicClient.readContract({
          address: opts.diamondAddress,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'hasIlliquidPairConsent',
          args: [opts.maker, pair],
        }),
        opts.publicClient.readContract({
          address: opts.diamondAddress,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'hasIlliquidPairConsent',
          args: [opts.taker, pair],
        }),
      ])) as [boolean, boolean];
      blocked = !makerConsent || !takerConsent;
    } else if (Number(required) === RISK_LEVEL_BROAD_LIQUID) {
      // Strict-mode mid-tier ack — the #662 ack does NOT substitute
      // (`assertAcceptorMayTransact`'s non-illiquid branch), so both
      // parties mirror the same view. False for non-strict vaults.
      const [makerStrict, takerStrict] = (await Promise.all([
        opts.publicClient.readContract({
          address: opts.diamondAddress,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'midTierStrictBlocked',
          args: [opts.maker, pair],
        }),
        opts.publicClient.readContract({
          address: opts.diamondAddress,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'midTierStrictBlocked',
          args: [opts.taker, pair],
        }),
      ])) as [boolean, boolean];
      blocked = makerStrict || takerStrict;
    } else {
      blocked = false; // BlueChipOnly pair — the base tier always covers it
    }
  } catch (err) {
    // The gate flag read TRUE but a view is missing: a partial /
    // pre-#728 deploy — the contract still enforces; pass, like the
    // KYC preflight's missing-getter branch.
    if (isMissingSelectorError(err)) return;
    throw new Error(copy.errors.checkRetry);
  }
  if (blocked) {
    throw new Error(copy.desk.signed.riskBlocked);
  }
}

/** One leg of `_liquidNumeraireValue`, read live. Throws the raw
 *  transport error on an unreadable leg (the caller maps it to
 *  `checkRetry`) — an unknown price must not silently value a leg at 0
 *  and wave through a taker the contract would reject. */
async function liquidNumeraireValueLive(
  opts: { publicClient: PublicClient; diamondAddress: `0x${string}` },
  asset: `0x${string}`,
  amount: bigint,
): Promise<bigint> {
  if (amount === 0n) return 0n;
  const liquid = liquidNow(
    await opts.publicClient.readContract({
      address: opts.diamondAddress,
      abi: DIAMOND_ABI_VIEM,
      functionName: LIQUIDITY_ANSWER,
      args: [asset],
    }),
  );
  if (liquid === null) throw new Error(copy.errors.checkRetry); // a price that cannot be used now
  if (!liquid) return 0n; // illiquid leg ≡ 0, per the contract
  const [[price, feedDecimals], tokenDecimals] = await Promise.all([
    opts.publicClient.readContract({
      address: opts.diamondAddress,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'getAssetPrice',
      args: [asset],
    }) as Promise<[bigint, number]>,
    opts.publicClient.readContract({
      address: asset,
      abi: erc20Abi,
      functionName: 'decimals',
    }),
  ]);
  return (
    (amount * price * 10n ** 18n) /
    10n ** BigInt(feedDecimals) /
    10n ** BigInt(tokenDecimals)
  );
}

/**
 * RPC read-diet PR A (design §4.1.2) — BLOCKING click-time preflight
 * for money actions fired straight from a push-finality list row
 * (Positions / OpenOrders cancel and amend). Those rows refresh at
 * push latency rather than tip parity, so a counterparty can consume
 * the offer inside the window and the row stays armed; simulating the
 * exact call first turns that into an inline "this offer just
 * changed" outcome instead of a doomed wallet signature.
 *
 * Posture: a REVERT throws the friendly reason (fail closed — the
 * action would burn gas); transport trouble RETURNS (fail open — the
 * wallet + chain still enforce, and blocking a legitimate cancel on
 * an RPC hiccup would strand the user's own funds behind an outage).
 */
export async function assertRowActionStillValid(opts: {
  publicClient: PublicClient;
  diamond: `0x${string}`;
  account: `0x${string}`;
  functionName: string;
  args: readonly unknown[];
}): Promise<void> {
  try {
    await simulateNamedStep(
      opts.publicClient,
      { functionName: opts.functionName, args: opts.args },
      { diamond: opts.diamond, account: opts.account },
    );
  } catch (err) {
    // Same revert taxonomy the live-row readers use: only a genuine
    // contract revert blocks; anything transport-shaped passes.
    const revertLike =
      err instanceof BaseError &&
      (err.walk((e) => e instanceof ContractFunctionRevertedError) !== null ||
        err.walk((e) => e instanceof ContractFunctionZeroDataError) !== null);
    if (revertLike) throw err;
  }
}

/**
 * #1645 — refuse an acceptance the CONTRACT would refuse, before the
 * AcceptTerms signature and the approval.
 *
 * `OfferPreviewFacet.previewAccept` already classifies every blocker
 * `_acceptOffer` reverts on, in the same order the accept applies them,
 * so its `errorCode` is the transaction's own verdict delivered without
 * gas. Until now no surface read it: the app took `lifEstimate` and
 * dropped the code, so a buyer could sign, submit and learn about a
 * blocker from a revert they had paid for. The #1835 stale-listing work
 * made that concrete — a pre-#1779 listing previewed as fillable — but
 * it was never specific to that code, and this reads all of them.
 *
 * FIRST-FAILURE PARITY IS THE POINT. The classifier is ordered to match
 * `_acceptOffer` exactly, so whatever it names is what the transaction
 * would have hit first. Do not reorder, filter or "improve" the reason
 * here — a surface that shows a different blocker than the one the
 * chain would raise is the divergence this exists to remove.
 *
 * Fail postures, matching the KYC preflight above rather than the
 * pause one, because this runs before a SIGNATURE:
 *   - a clear code (`None`): pass.
 *   - any other known code: BLOCK, with that code's words.
 *   - an out-of-range code: BLOCK generically. The app can be older
 *     than the Diamond, and the enum grows by appending, so an
 *     unrecognised code is a refusal we lack words for — never an
 *     all-clear.
 *   - the selector not routed (an older deploy without the view, which
 *     the Diamond answers with `FunctionDoesNotExist`): PASS. The
 *     contract still enforces; refusing here would block every accept
 *     on a deploy that simply predates the preview. Confirmed against
 *     the LOUPE rather than inferred from the error, because a nested
 *     unrouted dependency raises the identical selector — see the
 *     branch itself.
 *   - anything else (transport trouble, or the view itself reverting):
 *     FAIL CLOSED with a retry. Retrying a read is free; a wasted
 *     signature and approval is not.
 */
/** `previewAccept(uint256,address)` — asked of the loupe by selector,
 *  because that is the routing question the fail-open branch turns on. */
const PREVIEW_ACCEPT_SELECTOR = '0xa9582660';

export async function assertAcceptPreviewClearLive(opts: {
  publicClient: PublicClient;
  diamondAddress: `0x${string}`;
  offerId: bigint;
  acceptor: `0x${string}`;
}): Promise<void> {
  let preview: { errorCode: number };
  try {
    preview = (await opts.publicClient.readContract({
      address: opts.diamondAddress,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'previewAccept',
      args: [opts.offerId, opts.acceptor],
    })) as { errorCode: number };
  } catch (err) {
    // An unrouted selector is NOT a failed check — it is a deploy
    // without this view. The Diamond's fallback reverts
    // `FunctionDoesNotExist()`; read it from the error's structure, in
    // the decoded and the raw form alike, never from the message text.
    if (!isFunctionDoesNotExistRevert(err)) {
      throw new Error(copy.errors.checkRetry);
    }
    // That selector alone does NOT prove the deploy lacks this view.
    // `previewAccept` reaches other facets through the Diamond, so an
    // unrouted DEPENDENCY (country, KYC-threshold, numeraire) raises the
    // very same error from a nested call and would otherwise read as
    // "old deploy, carry on" — waving through a preview that is broken
    // rather than absent, on exactly the deployment where the accept
    // will hit the same missing dependency.
    //
    // Ask the loupe instead of inferring: it answers about the selector
    // we actually called. Only a zero address means unrouted, and only
    // then do we pass. A loupe that cannot answer leaves us knowing
    // nothing, which is the fail-closed case.
    try {
      const host = (await opts.publicClient.readContract({
        address: opts.diamondAddress,
        abi: DIAMOND_ABI_VIEM,
        functionName: 'facetAddress',
        args: [PREVIEW_ACCEPT_SELECTOR],
      })) as `0x${string}`;
      if (/^0x0{40}$/i.test(host)) return;
    } catch {
      // fall through to fail closed
    }
    throw new Error(copy.errors.checkRetry);
  }
  const reason = acceptBlockReason(Number(preview.errorCode));
  if (reason !== null) throw new Error(reason);
}
