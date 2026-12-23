/**
 * Open orders panel (#1129 §3) — the wallet's open offers with
 * rate / size / filled-progress / expiry, cancel, and the FIRST amend
 * UI for OfferMutateFacet (#193): pencil → inline form → ONE
 * `modifyOffer` transaction, same offerId, same position NFT.
 *
 * Rows come from `useMyOffersFull` (union of offers the wallet
 * CREATED and offers whose position NFT it currently HOLDS — chain-
 * authoritative with the indexer as the redundancy leg). Both cancel
 * AND amend are gated on `offer.creator === wallet`: the contracts
 * authorize only the creator; held-not-created rows render read-only.
 *
 * Amend pre-fills from a LIVE `getOffer` read, never the indexer row
 * — `modifyOffer` treats "supplied == existing" as "leave this
 * cluster alone", and the indexer row doesn't even carry
 * `collateralAmountMax`. A GROW (larger lender principal / borrower
 * collateral escrow) pulls the delta from the wallet via the Diamond
 * allowance, and there is NO `modifyOfferWithPermit` — so grows get
 * an allowance precheck + a classic "Approve first" button.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Inbox, LoaderCircle, Pencil } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { usePublicClient, useWalletClient } from 'wagmi';
import { copy } from '../../content/copy';
import { useActiveChain } from '../../chain/useActiveChain';
import {
  DIAMOND_ABI_VIEM,
  useDiamondWrite,
  useTermsBlockNonExitWrites,
} from '../../contracts/diamond';
import {
  useChargeableVpfi,
  useCStarQuote,
  useFeeEntitlementConfig,
} from '../../data/tariff';
import { VPFI_DECIMALS } from '../../data/vpfi';
import { ensureAllowance, useTokenMeta } from '../../contracts/erc20';
import { type ApprovalFlow, approvalsUsed, withApprovals, setStepCheck } from '../../contracts/approvalFlow';
import { readTxValidUntil } from '../../contracts/txDeadline';
import {
  assertAssetNotPausedLive,
  assertErc20BalanceLive,
  assertRowActionStillValid,
  isAssetIlliquidLive,
} from '../../contracts/preflights';
import { assertMayOpenLive } from '../../data/sanctions';
import { CANCEL_COOLDOWN_SECONDS } from '../../contracts/loanLive';
import { useMyOffersFull } from '../../data/hooks';
import {
  readLinkedOfferIds,
  useAmendSource,
  useDeskSignedBook,
  type DeskPair,
} from '../../data/desk';
import {
  signedOfferRemaining,
  signedOfferTypedMessage,
  type SignedOrderWire,
} from '../../lib/signedOffer';
import type { IndexedSignedOffer } from '../../data/indexer';
import { readAllowance, useAllowanceForPlan } from '../../lib/submitProgress';
import { EmptyState, UnavailableState } from '../EmptyState';
import { AssetType } from '../../lib/types';
import { captureTxError, isPlainDecimal } from '../../lib/errors';
import { armedCeilingOf, shouldWarnCeilingBelowQuote } from './armedCeiling';
import { WindowedRowList } from '../../lib/visibleWindow';
import { percentToBps, MAX_INTEREST_BPS } from '../../lib/offerSchema';
import {
  exactAmountString,
  exactUnitsOrNull,
  formatBpsAsPercent,
  formatDate,
  formatDurationDays,
  formatTokenAmount,
  formatTokenAmountExact,
  parseExactUnits,
  shortAddress,
} from '../../lib/format';
import { AmountPrecisionHint } from '../AmountPrecisionHint';
import type { IndexedOffer } from '../../data/indexer';
import { useMayCancelOffer, useMayChangeOffer } from '../../data/offerHolder';
import { offerTermNow } from '../../lib/dueBy';
import { beginFlow } from '../../chainOnly/walletReads';

const text = copy.desk.orders;

/** Chain-time anchor for the cancel-cooldown gate: block.timestamp at
 *  fetch + the device stamp it was read at, so renders between polls
 *  can tick `nowSec + wall-elapsed` WITHOUT ever trusting the device
 *  clock as the base (same doctrine as refinancePending /
 *  loanSalePending — the facet judges the window on chain time). */
interface ChainNowAnchor {
  nowSec: number;
  atMs: number;
}

function anchorEffNow(anchor: ChainNowAnchor | undefined): number | null {
  if (!anchor) return null;
  return anchor.nowSec + Math.max(0, Math.floor((Date.now() - anchor.atMs) / 1000));
}

/** Percent-string → bps for the amend inputs; `null` = unparseable.
 *  Gated on the same strict decimal shape the OrderTicket's inputs
 *  use — `percentToBps` is parseFloat-backed, so without the gate
 *  '11abc' / '5%' silently become 11% / 5%. */
function pctToBpsStrict(s: string): number | null {
  if (!isPlainDecimal(s)) return null;
  const bps = percentToBps(s);
  if (bps === null || bps < 0 || bps > MAX_INTEREST_BPS) return null;
  return bps;
}

/** UX-046 — an HONEST fill-percent label: integer division truncated
 *  (99.6% → "99%", 0.4% → "0%" beside a visible bar). Round to a whole
 *  percent, and guard both extremes so a partially-filled order never
 *  reads as 0% or 100%: a non-zero fill that rounds to 0 shows "<1%",
 *  and a not-yet-complete fill that rounds to 100 shows "99%+". */
function fillPctLabel(filled: bigint, max: bigint): string {
  if (max <= 0n) return '0%';
  if (filled >= max) return '100%';
  const pct = Number((filled * 10000n) / max) / 100; // 2-dp, floored
  const rounded = Math.round(pct);
  if (filled > 0n && rounded === 0) return '<1%';
  if (rounded >= 100) return '99%+';
  return `${rounded}%`;
}

/** Bar width as a real percentage (never rounded to 0/100), so the meter
 *  matches the label's honesty — a nearly-full order shows a nearly-full
 *  bar even when the label reads "99%+". */
function fillBarPct(filled: bigint, max: bigint): number {
  if (max <= 0n) return 0;
  return Math.min(Number((filled * 10000n) / max) / 100, 100);
}

function AmendForm({
  offer,
  onDone,
}: {
  offer: IndexedOffer;
  onDone: () => void;
}) {
  const { address, walletChain, onSupportedChain } = useActiveChain();
  const { data: walletClient } = useWalletClient();
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const { write } = useDiamondWrite();
  const termsVerdict = useTermsBlockNonExitWrites();
  const queryClient = useQueryClient();
  const source = useAmendSource(offer.offerId);
  const lendingMeta = useTokenMeta(offer.lendingAsset);
  const collateralMeta = useTokenMeta(offer.collateralAsset);

  // String form state, seeded once the live source lands.
  const [fields, setFields] = useState<{
    seededFor: number;
    amount: string;
    amountMax: string;
    rate: string;
    rateMax: string;
    collateral: string;
    collateralMax: string;
  } | null>(null);
  const [busy, setBusy] = useState<'approve' | 'save' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const lendDec = lendingMeta.data?.decimals;
  const collDec = collateralMeta.data?.decimals;

  if (
    fields === null &&
    source.data !== undefined &&
    lendDec !== undefined &&
    collDec !== undefined
  ) {
    const s = source.data;
    setFields({
      seededFor: offer.offerId,
      amount: exactAmountString(s.amount, lendDec),
      amountMax: exactAmountString(s.amountMax, lendDec),
      rate: String(s.interestRateBps / 100),
      rateMax: String(s.interestRateBpsMax / 100),
      collateral: exactAmountString(s.collateralAmount, collDec),
      collateralMax: exactAmountString(s.collateralAmountMax, collDec),
    });
  }

  // Strict decimal gate — the same `isPlainDecimal` rule the
  // OrderTicket's inputs enforce. The exact amount parse refuses letters
  // and a leading minus already (fail closed), but the rate
  // fields are parseFloat-backed — so '-5' / '11abc' / '5%' must be
  // rejected here, not silently coerced. Amount-style fields may be
  // empty (the parser below treats empty as '0').
  const malformed =
    fields !== null &&
    ![
      fields.amount || '0',
      fields.amountMax || '0',
      fields.collateral || '0',
      fields.collateralMax || '0',
      fields.rate,
      fields.rateMax,
    ].every(isPlainDecimal);

  /** Parse the form back into `OfferModifyParams`; null while invalid. */
  const parsed = useMemo(() => {
    if (!fields || malformed || lendDec === undefined || collDec === undefined) {
      return null;
    }
    try {
      // #2390 — exact: a field finer than its token is refused (its hint
      // names it), never rounded into a different on-chain amount.
      const amount = exactUnitsOrNull(fields.amount || '0', lendDec);
      const amountMax = exactUnitsOrNull(fields.amountMax || '0', lendDec);
      const rate = pctToBpsStrict(fields.rate);
      const rateMax = pctToBpsStrict(fields.rateMax);
      const collateral = exactUnitsOrNull(fields.collateral || '0', collDec);
      const collateralMax = exactUnitsOrNull(fields.collateralMax || '0', collDec);
      if (
        amount === null ||
        amountMax === null ||
        collateral === null ||
        collateralMax === null ||
        rate === null ||
        rateMax === null
      ) {
        return null;
      }
      return {
        amount,
        amountMax,
        interestRateBps: BigInt(rate),
        interestRateBpsMax: BigInt(rateMax),
        collateralAmount: collateral,
        collateralAmountMax: collateralMax,
        // #3635 A — the offer's market link, carried unchanged.
        linkKind: source.data?.linkKind ?? 0,
        linkMarginBps: source.data?.linkMarginBps ?? 0,
        // #3713 — not asked here yet: an amend that moves the checked rate
        // outside the band is refused by name; one that leaves it needs none.
        rateFarFromAverageAcknowledged: false,
      };
    } catch {
      return null;
    }
  }, [fields, malformed, lendDec, collDec, source.data]);

  const src = source.data;
  // Contract-locked single-value shapes (Codex #1134 round-3): a
  // lender ERC-20 offer must keep `collateralAmountMax ==
  // collateralAmount` (LenderCollateralRangeNotAllowed), and an AON
  // offer must keep `amount == amountMax` — create enforces it
  // (AonRequiresSingleValueAmount) and the facet does NOT re-check on
  // modify, so a diverging amend would silently break the all-or-none
  // size semantics. Each pair renders as ONE field driving both.
  const isLenderRow = src?.offerType === 0;
  const isAon = src?.fillMode === 1;
  const changed =
    parsed !== null &&
    src !== undefined &&
    (parsed.amount !== src.amount ||
      parsed.amountMax !== src.amountMax ||
      Number(parsed.interestRateBps) !== src.interestRateBps ||
      Number(parsed.interestRateBpsMax) !== src.interestRateBpsMax ||
      parsed.collateralAmount !== src.collateralAmount ||
      parsed.collateralAmountMax !== src.collateralAmountMax);

  // Strictly-positive amounts — the facet's AmountMustBePositive /
  // AmountMaxMustBePositive fire on ANY amount mutation, and the
  // collateral pair mirrors _assertCollateralInvariants' strict rule
  // for ERC-20/ERC-20 rows (the only shape the desk lists) WITH its
  // one carve-out: an explicit both-zero collateral pair (the
  // no-collateral LENDER shape) stays valid; mixed zero/positive
  // never is. The carve-out is lender-side ONLY (Codex #1134
  // round-4 P2): a BORROWER row zeroing both collateral fields would
  // have the modify path refund the borrower's escrowed collateral
  // and leave an active borrow order with no lock — borrower rows
  // require strictly positive collateral + collateralMax.
  const nonPositive =
    parsed !== null &&
    (parsed.amount <= 0n ||
      parsed.amountMax <= 0n ||
      (!(
        isLenderRow &&
        parsed.collateralAmount === 0n &&
        parsed.collateralAmountMax === 0n
      ) &&
        (parsed.collateralAmount <= 0n || parsed.collateralAmountMax <= 0n)));

  // Client-side mirror of the contract invariants that would waste a
  // transaction: min ≤ max per cluster, neither ceiling below its
  // already-filled floor (ModifyBelowFilledFloor covers the borrower
  // collateral leg too), and the locked single-value pairs staying
  // equal (belt-and-suspenders — the UI drives both from one field).
  const invalid =
    parsed !== null &&
    src !== undefined &&
    (parsed.amount > parsed.amountMax ||
      parsed.interestRateBps > parsed.interestRateBpsMax ||
      parsed.collateralAmount > parsed.collateralAmountMax ||
      parsed.amountMax < src.amountFilled ||
      parsed.collateralAmountMax < src.collateralAmountFilled ||
      (isAon && parsed.amount !== parsed.amountMax) ||
      (isLenderRow && parsed.collateralAmountMax !== parsed.collateralAmount));

  // GROW detection — the escrowed leg per side (#193 settle helpers):
  // lender ERC-20 pre-vaults `amountMax` in the lending asset;
  // borrower ERC-20 pre-vaults `collateralAmountMax` in the
  // collateral asset. The contract pulls exactly the positive delta.
  const growInfo = useMemo((): {
    token: `0x${string}`;
    delta: bigint;
    symbol: string | undefined;
    decimals: number | undefined;
  } | null => {
    if (!parsed || !src) return null;
    if (src.offerType === 0) {
      const delta = parsed.amountMax - src.amountMax;
      return delta > 0n
        ? {
            token: src.lendingAsset as `0x${string}`,
            delta,
            symbol: lendingMeta.data?.symbol,
            decimals: lendDec,
          }
        : null;
    }
    const delta = parsed.collateralAmountMax - src.collateralAmountMax;
    return delta > 0n
      ? {
          token: src.collateralAsset as `0x${string}`,
          delta,
          symbol: collateralMeta.data?.symbol,
          decimals: collDec,
        }
      : null;
  }, [parsed, src, lendingMeta.data, collateralMeta.data, lendDec, collDec]);

  const allowance = useAllowanceForPlan({
    chainId: walletChain?.chainId,
    token: growInfo?.token,
    owner: address as `0x${string}` | undefined,
    spender: walletChain?.diamondAddress,
  });
  const needsApproval =
    growInfo !== null &&
    allowance.data !== undefined &&
    allowance.data < growInfo.delta;
  // Allowance unknown on a grow → hold Save (fail closed) until read.
  const allowanceKnown = growInfo === null || allowance.data !== undefined;

  /** Mirror of the OrderTicket submit preflights, scoped to the amend
   *  (Codex #1134 round-6 P2): `modifyOffer`'s `_assertMutableBy` gate
   *  screens the caller for sanctions and requires BOTH legs unpaused
   *  on every mutation, and a GROW additionally pulls the delta from
   *  the wallet — so all three facts must be re-checked LIVE before
   *  the "Approve first" transaction can spend allowance gas, and
   *  again before the save (they can go stale while the approval
   *  mines). Balance check is scoped to the grow delta asset+amount;
   *  same failure copy as the ticket (the helpers throw the friendly
   *  messages). */
  async function runAmendPreflights(): Promise<void> {
    if (!address || !walletChain || !publicClient || !src) return;
    // #1961 review round 7 P2 — the Terms verdict belongs among the
    // preflights, for the reason the comment at the approve() call site
    // already gives: approval gas must never be spent on an amend that
    // will be rejected. An amend GROWS an order, so it is new exposure
    // and gated; without this the wallet paid for a larger allowance
    // and kept it, with the Save that needed it refused.
    const terms = await termsVerdict();
    if (terms !== 'ok') {
      throw new Error(
        terms === 'unknown'
          ? copy.errors.termsCheckUnavailable
          : copy.errors.termsNotAccepted,
      );
    }
    await assertMayOpenLive(
      publicClient,
      walletChain.diamondAddress,
      address,
    );
    const checks: Promise<void>[] = [
      assertAssetNotPausedLive({
        publicClient,
        diamondAddress: walletChain.diamondAddress,
        asset: src.lendingAsset as `0x${string}`,
      }),
      assertAssetNotPausedLive({
        publicClient,
        diamondAddress: walletChain.diamondAddress,
        asset: src.collateralAsset as `0x${string}`,
      }),
    ];
    if (growInfo) {
      checks.push(
        assertErc20BalanceLive({
          publicClient,
          token: growInfo.token,
          owner: address,
          amount: growInfo.delta,
          symbol: growInfo.symbol,
        }),
      );
    }
    await Promise.all(checks);
  }

  async function approve() {
    await withApprovals({ setError, setBusy: (on) => setBusy(on ? 'approve' : null) }, approveSteps);
  }

  async function approveSteps(flow: ApprovalFlow) {
    // Same validity gates as Save (Codex #1134 round-7 P2): a grow
    // with an otherwise-invalid shape (lender raising `amountMax`
    // while setting `amount > amountMax`, or zeroing a required
    // amount) still computes a positive delta, so `needsApproval`
    // can be true while Save is disabled — without this gate the
    // Approve button would spend an approval transaction on an
    // amend the UI already knows cannot be saved.
    if (invalid || nonPositive) return;
    if (!growInfo || !address || !walletChain || !walletClient || !publicClient) {
      return;
    }
    setBusy('approve');
    setError(null);
    try {
      // Preflights BEFORE the allowance transaction — approval gas
      // must never be spent on an amend modifyOffer will reject. Asked
      // again before each approve prompt (a reset to zero makes two).
      setStepCheck(flow, runAmendPreflights);
      await runAmendPreflights();
      await ensureAllowance({ flow,
        publicClient,
        walletClient,
        token: growInfo.token,
        owner: address,
        spender: walletChain.diamondAddress,
        amount: growInfo.delta,
      });
      // The approval is what this button asks for; saving is a step of its own.
      approvalsUsed(flow);
      await allowance.refetch();
    } catch (err) {
      setError(captureTxError(err));
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    const flow = beginFlow();
    if (!parsed || !changed || invalid || nonPositive) return;
    setBusy('save');
    setError(null);
    try {
      // Last look — the same facts re-checked after any approval
      // mined and immediately before the state-changing write.
      await runAmendPreflights();
      // Grow allowance last look (Codex #1134 round-7 P2): the cached
      // `useAllowanceForPlan` read that armed Save can go stale — the
      // user can spend or revoke the Diamond allowance after the
      // Approve step, and `modifyOffer` would then revert inside its
      // delta pull AFTER gas is spent. Re-read live immediately before
      // the write; on a shortfall re-arm the explicit Approve-first
      // step (this form's two-step UX) instead of silently minting a
      // second wallet transaction inside Save. An unreadable allowance
      // fails closed the same way.
      if (growInfo) {
        if (!address || !walletChain || !publicClient) return;
        const live = await readAllowance({
          publicClient,
          token: growInfo.token,
          owner: address,
          spender: walletChain.diamondAddress,
        });
        if (live === undefined || live < growInfo.delta) {
          void allowance.refetch();
          throw new Error(text.amendAllowanceLost);
        }
      }
      // RPC read-diet PR A (§4.1.2) — same blocking row-action
      // preflight as cancel: an amend against a just-consumed offer
      // surfaces inline instead of as a doomed signature.
      //
      // The transaction deadline (#3412) is read from chain time here, as
      // late as possible, and the preflight simulates the very call sent.
      if (!publicClient) throw new Error(copy.errors.noRpcClient);
      const validUntil = await readTxValidUntil(publicClient);
      if (address && walletChain) {
        await assertRowActionStillValid({
          publicClient,
          diamond: walletChain.diamondAddress,
          account: address,
          functionName: 'modifyOffer',
          args: [BigInt(offer.offerId), parsed, validUntil],
        });
      }
      await write(flow, 'modifyOffer', [BigInt(offer.offerId), parsed, validUntil]);
      void queryClient.invalidateQueries({ queryKey: ['myOffers'] });
      void queryClient.invalidateQueries({ queryKey: ['activeOffers'] });
      void queryClient.invalidateQueries({ queryKey: ['deskBook'] });
      void queryClient.invalidateQueries({ queryKey: ['deskMarkets'] });
      void queryClient.invalidateQueries({
        queryKey: ['deskAmendSource', walletChain?.chainId, offer.offerId],
      });
      onDone();
    } catch (err) {
      setError(captureTxError(err));
    } finally {
      setBusy(null);
    }
  }

  if (source.isError) {
    return (
      <div className="card" style={{ marginTop: 8 }}>
        <p className="muted">{text.amendLoadFailed}</p>
      </div>
    );
  }
  if (!fields || !src) {
    return (
      <div className="card" style={{ marginTop: 8 }}>
        <p className="muted cluster" style={{ alignItems: 'center', gap: 6 }}>
          <LoaderCircle size={14} className="spin" aria-hidden />{' '}
          {text.readingValues}
        </p>
      </div>
    );
  }

  const setField = (key: keyof NonNullable<typeof fields>, value: string) =>
    setFields((f) => {
      if (!f) return f;
      const v = value.trim();
      const next = { ...f, [key]: v };
      // Locked single-value pairs — one field drives both (see the
      // isLenderRow / isAon derivation above for the contract rules).
      if (key === 'amount' && isAon) next.amountMax = v;
      if (key === 'collateral' && isLenderRow) next.collateralMax = v;
      return next;
    });

  // [field, label, unit, token decimals — undefined for the rate fields,
  // which carry no token precision].
  type AmendInput = [keyof NonNullable<typeof fields>, string, string, number | undefined];
  const inputs: readonly AmendInput[] = [
    [
      'amount',
      isAon ? text.amendAmountAon : text.amendMinAmount,
      lendingMeta.data?.symbol ?? '',
      lendDec,
    ],
    // AON size is single-value — the min field above drives both.
    ...(isAon
      ? []
      : ([
          ['amountMax', text.amendMaxAmount, lendingMeta.data?.symbol ?? '', lendDec],
        ] as AmendInput[])),
    ['rate', text.amendRate, text.rateUnit, undefined],
    ['rateMax', text.amendRateMax, text.rateUnit, undefined],
    ['collateral', text.amendCollateral, collateralMeta.data?.symbol ?? '', collDec],
    // Lender collateral is single-value — the field above drives both.
    ...(isLenderRow
      ? []
      : ([
          [
            'collateralMax',
            text.amendCollateralMax,
            collateralMeta.data?.symbol ?? '',
            collDec,
          ],
        ] as AmendInput[])),
  ];

  return (
    <div className="card" style={{ marginTop: 8 }}>
      <p className="muted" style={{ marginBottom: 8, fontSize: '0.85rem' }}>
        {text.amendTitle}
      </p>
      <div className="desk-amend-grid">
        {inputs.map(([key, label, unit, decimals]) => (
          <div className="field" style={{ margin: 0 }} key={key}>
            <label htmlFor={`amend-${offer.offerId}-${key}`}>{label}</label>
            <input
              id={`amend-${offer.offerId}-${key}`}
              className="input"
              inputMode="decimal"
              title={unit}
              value={fields[key] as string}
              onChange={(e) => setField(key, e.target.value)}
            />
            <AmountPrecisionHint
              value={fields[key] as string}
              decimals={decimals}
              symbol={unit}
            />
          </div>
        ))}
      </div>

      {malformed ? (
        <p style={{ color: 'var(--danger)', fontSize: '0.85rem', marginTop: 8 }}>
          {text.amendMalformed}
        </p>
      ) : null}
      {nonPositive ? (
        <p style={{ color: 'var(--danger)', fontSize: '0.85rem', marginTop: 8 }}>
          {text.amendPositive}
        </p>
      ) : null}
      {invalid ? (
        <p style={{ color: 'var(--danger)', fontSize: '0.85rem', marginTop: 8 }}>
          {text.amendInvalid}
        </p>
      ) : null}
      {growInfo && growInfo.decimals !== undefined ? (
        <p className="muted" style={{ fontSize: '0.85rem', marginTop: 8 }}>
          {text.amendGrowNote(
            formatTokenAmountExact(growInfo.delta, growInfo.decimals),
            growInfo.symbol ?? shortAddress(growInfo.token),
          )}
        </p>
      ) : null}
      {error ? (
        <p style={{ color: 'var(--danger)', fontSize: '0.85rem', marginTop: 8 }}>
          {error}
        </p>
      ) : null}

      <div className="cluster" style={{ marginTop: 12 }}>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={onDone}
          disabled={busy !== null}
        >
          {text.close}
        </button>
        {needsApproval ? (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            // Mirrors Save's validity gates (Codex #1134 round-7 P2) —
            // approval gas must never be spent while the form is in a
            // shape Save itself refuses.
            disabled={busy !== null || !onSupportedChain || invalid || nonPositive}
            onClick={() => void approve()}
          >
            {busy === 'approve' ? text.approving : text.approveFirst}
          </button>
        ) : null}
        <button
          type="button"
          className="btn btn-primary btn-sm"
          style={{ flex: 1 }}
          disabled={
            busy !== null ||
            !onSupportedChain ||
            !changed ||
            invalid ||
            nonPositive ||
            !allowanceKnown ||
            needsApproval
          }
          title={!changed ? text.amendNoChange : undefined}
          onClick={() => void save()}
        >
          {busy === 'save' ? text.saving : text.save}
        </button>
      </div>
    </div>
  );
}

/**
 * #1355 — the CREATOR's Full VPFI tariff opt-in on a standing offer.
 * The opt-in is not a create-time param: the contract arms it
 * post-create via `ProfileFacet.setOfferCreatorFullTariff` (creator-
 * gated, pre-accept), so this inline form is the arming surface. It
 * seeds from a LIVE `getOffer` read (the durable signed artifact the
 * fill charges against), never the indexer row. Ceiling suggestion is
 * quoted against `amountMax` — the largest fill the offer permits —
 * so the ceiling covers any partial fill.
 */
function FullTariffArmForm({
  offer,
  onDone,
}: {
  offer: IndexedOffer;
  onDone: () => void;
}) {
  const { onSupportedChain, readChain } = useActiveChain();
  const publicClient = usePublicClient({ chainId: readChain.chainId });
  const { write } = useDiamondWrite();
  const queryClient = useQueryClient();
  const config = useFeeEntitlementConfig();

  const live = useQuery({
    queryKey: ['offerFullTariff', readChain.chainId, offer.offerId],
    enabled: Boolean(publicClient),
    staleTime: 0,
    queryFn: async () => {
      const o = (await publicClient!.readContract({
        address: readChain.diamondAddress,
        abi: DIAMOND_ABI_VIEM,
        functionName: 'getOffer',
        args: [BigInt(offer.offerId)],
      })) as Record<string, unknown>;
      const amount = BigInt((o.amount as bigint) ?? 0n);
      const amountMax = BigInt((o.amountMax as bigint) ?? 0n);
      const amountFilled = BigInt((o.amountFilled as bigint) ?? 0n);
      return {
        creatorFull: Boolean(o.creatorFull),
        creatorMaxCStar: BigInt((o.creatorMaxCStar as bigint) ?? 0n),
        creatorAllowFullDowngrade: Boolean(o.creatorAllowFullDowngrade),
        // Codex #1412 r2 — the LIVE principal ceiling (an amend on
        // another device / a lagging indexer row must not misprice
        // the suggested maxCStar).
        //
        // MINUS what is already filled (Codex #1703 r2): `LibOfferMatch` caps
        // the next match at `amountMax - amountFilled`, so on a partially
        // filled offer the original size is not a fill anyone can still get.
        // Quoting it would price a hypothetical, warn about a ceiling that no
        // reachable fill would breach, and push the creator to authorize more
        // VPFI than any remaining fill can consume. Every consumer here wants
        // the same thing — the largest fill STILL POSSIBLE.
        principalCeiling: (() => {
          const size = amountMax > amount ? amountMax : amount;
          return size > amountFilled ? size - amountFilled : 0n;
        })(),
      };
    },
  });

  const quote = useCStarQuote({
    lendingAsset: offer.lendingAsset as `0x${string}`,
    principal: live.data?.principalCeiling,
    // #4734 — a request due by a date quotes the term a fill now binds.
    durationDays: offerTermNow(offer),
  });
  // Codex #1412 r3 — an ILLIQUID principal fails a Full opt-in on
  // chain even when priceable; arming gates on the live verdict, and
  // a failed read blocks (failClosed throws → isError).
  const liquidity = useQuery({
    queryKey: [
      'principalLiquidity',
      readChain.chainId,
      offer.lendingAsset.toLowerCase(),
    ],
    enabled: config.enabled && Boolean(publicClient),
    staleTime: 30_000,
    queryFn: () =>
      isAssetIlliquidLive({
        publicClient: publicClient!,
        diamondAddress: readChain.diamondAddress,
        asset: offer.lendingAsset,
        failClosed: true,
      }),
  });
  const quoted =
    !quote.isError && quote.data?.numeraireOk === true
      ? quote.data.cStar
      : undefined;
  // Arming (saving full=true) needs the feature live AND both reads
  // settled affirmatively; clears never need any of it.
  const armAllowed =
    config.enabled && quoted !== undefined && liquidity.data === false;
  // Codex #1412 r4/r6 — the MAKER's own CHARGEABLE vault VPFI vs the
  // quote (raw tracked − encumbered, what the Full charge draws — the
  // tier-derived balance nets frozen proceeds and would cry wolf). A
  // strict Full armed on an under-funded vault makes every later fill
  // revert with nothing the taker can see. Warning-tier (the balance
  // at FILL time is what the chain judges; the maker may fund later).
  const chargeable = useChargeableVpfi();
  const makerBalanceShort =
    quoted !== undefined &&
    chargeable.data !== undefined &&
    chargeable.data < quoted;

  const [fields, setFields] = useState<{
    seededFor: number;
    full: boolean;
    ceiling: string;
    allowDowngrade: boolean;
  } | null>(null);

  // #1702 — the SAME failure as `makerBalanceShort`, from the other input: a
  // strict Full armed with a ceiling the live quote already exceeds makes every
  // later fill revert (`FeeEntitlementTariffAboveAuth`) with nothing the taker
  // can see or fix. Worse than the acceptance-side case #1700 fixed, because
  // the creator commits FIRST and is not present when the fills fail.
  //
  // WARNING-tier, for the reason stated on `makerBalanceShort` directly above
  // and NOT as a fresh judgement of mine: what the chain judges is the quote at
  // FILL time, and the quote may fall back — so the app says so and leaves the
  // decision, exactly as it does for an under-funded vault. Saving is
  // reversible here; an acceptance is not, which is why that side blocks and
  // this one does not.
  // Extracted to `armedCeiling.ts` so it can be unit-asserted (#1703 follow-up):
  // the desk carries no test ids, so the only in-component tier would be a
  // text-located UI drive, and a flaky spec is worse than the documented gap.
  const armedCeiling = armedCeilingOf(fields);
  const ceilingBelowQuote = shouldWarnCeilingBelowQuote({
    armAllowed,
    quoted,
    armedCeiling,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  // Codex #1412 r2 (P3) — seed only once BOTH the live offer AND the
  // quote have settled (either priced or known-unpriceable), so the
  // advertised +10% suggestion can't be lost to a quote that lands
  // after the faster getOffer read. A degenerate zero-principal row
  // never quotes (the hook stays disabled) — seed empty then.
  // Codex #1412 r3 — while DARK the only action is clearing, which
  // needs no quote: seed from the live offer immediately, or a failing
  // quote read would strand an armed offer unclearable.
  const quoteSettled =
    quote.data !== undefined ||
    quote.isError ||
    live.data?.principalCeiling === 0n ||
    !config.enabled;
  if (fields === null && live.data !== undefined && quoteSettled) {
    const suggested =
      quoted !== undefined ? quoted + quoted / 10n : undefined;
    setFields({
      seededFor: offer.offerId,
      full: live.data.creatorFull,
      ceiling:
        live.data.creatorMaxCStar > 0n
          ? exactAmountString(live.data.creatorMaxCStar, VPFI_DECIMALS)
          : suggested !== undefined
            ? exactAmountString(suggested, VPFI_DECIMALS)
            : '',
      allowDowngrade: live.data.creatorAllowFullDowngrade,
    });
  }

  async function save() {
    const flow = beginFlow();
    if (!fields) return;
    setError(null);
    setSaved(null);
    let ceiling = 0n;
    if (fields.full) {
      // Codex #1412 r1/r3 — never STORE a Full opt-in the UI already
      // knows can't complete: while the feature is dark only clears
      // may save, and arming needs the quote AND the principal-
      // liquidity read settled affirmatively (an unpriceable OR
      // illiquid principal fails Full on chain).
      if (!config.enabled) {
        setError(copy.tariff.armDarkNote);
        return;
      }
      if (!armAllowed) {
        setError(
          quote.data === undefined && !quote.isError
            ? copy.tariff.quoteLoading
            : copy.tariff.fullUnavailableNow,
        );
        return;
      }
      if (!isPlainDecimal(fields.ceiling)) {
        setError(copy.tariff.maxCStarRequired);
        return;
      }
      // #2390 — exact: a ceiling finer than VPFI's precision is refused
      // and named, never rounded into a different authorization.
      const exact = parseExactUnits(fields.ceiling, VPFI_DECIMALS);
      if (exact === 'too-precise') {
        setError(copy.common.amountTooPrecise('VPFI', String(VPFI_DECIMALS)));
        return;
      }
      if (exact === 'invalid') {
        setError(copy.tariff.maxCStarRequired);
        return;
      }
      ceiling = exact;
      if (ceiling <= 0n) {
        setError(copy.tariff.maxCStarRequired);
        return;
      }
    }
    setBusy(true);
    try {
      // Codex #1412 r2 — same stale-row preflight as cancel/amend: an
      // offer accepted or cancelled while the cached row is still
      // visible must fail HERE, not as a mined revert.
      if (publicClient) {
        await assertRowActionStillValid({
          publicClient,
          diamond: readChain.diamondAddress,
          account: offer.creator as `0x${string}`,
          functionName: 'setOfferCreatorFullTariff',
          args: [BigInt(offer.offerId), fields.full, ceiling, fields.allowDowngrade],
        });
      }
      await write(flow, 'setOfferCreatorFullTariff', [
        BigInt(offer.offerId),
        fields.full,
        ceiling,
        fields.allowDowngrade,
      ]);
      setSaved(fields.full ? copy.tariff.armSaved : copy.tariff.armClearedSaved);
      void queryClient.invalidateQueries({
        queryKey: ['offerFullTariff', readChain.chainId, offer.offerId],
      });
    } catch (err) {
      setError(captureTxError(err));
    } finally {
      setBusy(false);
    }
  }

  if (fields === null) {
    return (
      <p className="muted" style={{ margin: '8px 0 0', fontSize: '0.85rem' }}>
        {copy.tariff.quoteLoading}
      </p>
    );
  }

  return (
    <div className="card" style={{ marginTop: 8, padding: 12 }}>
      <p style={{ margin: 0, fontWeight: 600, fontSize: '0.9rem' }}>
        {copy.tariff.armTitle}
      </p>
      <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.85rem' }}>
        {copy.tariff.makerNote} {copy.tariff.dualFeeNote}{' '}
        {copy.tariff.nonRefundNote}
      </p>
      {offer.offerType === 0 ? (
        // Codex #1412 r6 — the matched-fill path charges the tariff
        // against the BORROWER offer id and ignores a counterparty
        // lender offer's creatorFull (#1366 r3 P2, contract follow-up
        // #1369-adjacent). Until that lands, a lender's Full applies
        // only to DIRECT accepts — say so, or the makerNote overpromises.
        <div className="banner banner-warn" role="note" style={{ marginTop: 8 }}>
          <span className="banner-body">
            {copy.tariff.makerLenderMatchCaveat}
          </span>
        </div>
      ) : null}
      <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.85rem' }}>
        {
          // Codex #1412 r4 (P3) — an errored quote reports UNAVAILABLE
          // first: never an indefinite "loading", never a stale figure.
          quote.isError
            ? copy.tariff.fullUnavailableNow
            : quote.data === undefined
              ? copy.tariff.quoteLoading
              : !quote.data.numeraireOk || liquidity.isError || liquidity.data === true
                ? copy.tariff.fullUnavailableNow
                : copy.tariff.quoteLine(
                    formatTokenAmountExact(quote.data.cStar, VPFI_DECIMALS),
                  )
        }
      </p>
      {makerBalanceShort && quoted !== undefined && chargeable.data !== undefined ? (
        <p
          className="muted"
          role="alert"
          style={{ margin: '4px 0 0', fontSize: '0.85rem', color: 'var(--danger)' }}
        >
          {copy.tariff.balanceShort(
            formatTokenAmountExact(chargeable.data, VPFI_DECIMALS),
            formatTokenAmountExact(quoted, VPFI_DECIMALS),
          )}
        </p>
      ) : null}
      {ceilingBelowQuote && quoted !== undefined && armedCeiling !== undefined ? (
        <p
          className="muted"
          role="alert"
          style={{ margin: '4px 0 0', fontSize: '0.85rem', color: 'var(--danger)' }}
        >
          {copy.tariff.armedCeilingBelowQuote(
            exactAmountString(quoted, VPFI_DECIMALS),
            exactAmountString(armedCeiling, VPFI_DECIMALS),
          )}
        </p>
      ) : null}
      {!config.enabled ? (
        // Codex #1412 r1 — while the feature is dark the form stays
        // reachable so an ALREADY-ARMED offer can be cleared (a strict
        // armed offer is unfillable while dark), but new opt-ins are
        // blocked: the checkbox below can only be unticked.
        <div className="banner banner-info" role="note" style={{ marginTop: 8 }}>
          <span className="banner-body">{copy.tariff.armDarkNote}</span>
        </div>
      ) : null}
      <label
        className="cluster"
        style={{ marginTop: 8, fontSize: '0.9rem', alignItems: 'flex-start' }}
      >
        <input
          type="checkbox"
          checked={fields.full}
          // Ticking ON needs arming to be possible; unticking always is.
          disabled={!fields.full && !armAllowed}
          onChange={(e) => setFields({ ...fields, full: e.target.checked })}
          style={{ marginTop: 3 }}
        />
        <span>{copy.tariff.armEnableLabel}</span>
      </label>
      {fields.full ? (
        <>
          <label style={{ display: 'block', marginTop: 8, fontSize: '0.85rem' }}>
            {copy.tariff.maxCStarLabel}
            <input
              type="text"
              inputMode="decimal"
              value={fields.ceiling}
              onChange={(e) => setFields({ ...fields, ceiling: e.target.value })}
              style={{ display: 'block', marginTop: 4, width: '100%' }}
            />
          </label>
          <AmountPrecisionHint
            value={fields.ceiling}
            decimals={VPFI_DECIMALS}
            symbol="VPFI"
          />
          <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.8rem' }}>
            {copy.tariff.maxCStarHelp}
          </p>
          <label
            className="cluster"
            style={{ marginTop: 8, fontSize: '0.85rem', alignItems: 'flex-start' }}
          >
            <input
              type="checkbox"
              checked={fields.allowDowngrade}
              onChange={(e) =>
                setFields({ ...fields, allowDowngrade: e.target.checked })
              }
              style={{ marginTop: 3 }}
            />
            <span>{copy.tariff.downgradeLabel}</span>
          </label>
          <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.8rem' }}>
            {fields.allowDowngrade
              ? copy.tariff.downgradeHelpAllow
              : copy.tariff.downgradeHelpStrict}
          </p>
        </>
      ) : null}
      {error ? (
        <p
          role="alert"
          style={{ margin: '6px 0 0', fontSize: '0.85rem', color: 'var(--danger)' }}
        >
          {error}
        </p>
      ) : null}
      {saved ? (
        <p className="muted" style={{ margin: '6px 0 0', fontSize: '0.85rem' }}>
          {saved}
        </p>
      ) : null}
      <div className="cluster" style={{ marginTop: 8, gap: 8 }}>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          disabled={
            !onSupportedChain ||
            busy ||
            // Codex #1412 r1/r3 — arming needs the feature live AND
            // both reads affirmative; clears (full unticked) always
            // save.
            (fields.full && !armAllowed)
          }
          onClick={() => void save()}
        >
          {busy ? copy.tariff.armSaving : copy.tariff.armSave}
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={busy}
          onClick={onDone}
        >
          {copy.offerFlow.back}
        </button>
      </div>
    </div>
  );
}

function OrderRow({ offer }: { offer: IndexedOffer }) {
  const { address, onSupportedChain, readChain } = useActiveChain();
  const publicClient = usePublicClient({ chainId: readChain.chainId });
  const { write } = useDiamondWrite();
  const queryClient = useQueryClient();
  const meta = useTokenMeta(offer.lendingAsset);
  const [amending, setAmending] = useState(false);
  const [armingTariff, setArmingTariff] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const feeEntitlement = useFeeEntitlementConfig();

  // #3744 — amending, cancelling and arming the tariff follow the offer's
  // position token, not its creator: the Diamond's own holder rule answers
  // it (`useMayChangeOffer`).
  const mayChange = useMayChangeOffer(offer.offerId);
  const isHolder = mayChange === true;
  // Cancelling has its own authority: a refinance request stays its
  // creator's even after its token moved (`useMayCancelOffer`).
  const mayCancelRead = useMayCancelOffer(offer.offerId);
  const mayCancel = mayCancelRead === true;
  // Codex #1412 r1 — while the feature is dark, an offer that was
  // armed BEFORE the switch went off still needs its clear path (a
  // strict armed offer is unfillable while dark). Read the live flag
  // only in that narrow case, so the common dark posture costs no
  // extra RPC unless the row is the creator's own ERC-20 offer.
  const armedWhileDark = useQuery({
    queryKey: ['offerFullTariffArmed', readChain.chainId, offer.offerId],
    enabled:
      Boolean(publicClient) &&
      isHolder &&
      feeEntitlement.ready &&
      !feeEntitlement.enabled &&
      offer.assetType === AssetType.ERC20,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const o = (await publicClient!.readContract({
        address: readChain.diamondAddress,
        abi: DIAMOND_ABI_VIEM,
        functionName: 'getOffer',
        args: [BigInt(offer.offerId)],
      })) as Record<string, unknown>;
      return Boolean(o.creatorFull);
    },
  });
  // #1355 — the creator's Full-tariff arming surface: ERC-20 offers
  // only (rentals bear no tariff). Live-enabled feature ⇒ full form;
  // dark ⇒ only when the offer is actually armed (clear path).
  const canArmTariff =
    isHolder &&
    offer.assetType === AssetType.ERC20 &&
    (feeEntitlement.enabled || armedWhileDark.data === true);
  const isLending = offer.offerType === 0;
  const rateBps = isLending ? offer.interestRateBps : offer.interestRateBpsMax;
  const filled = BigInt(offer.amountFilled || '0');
  const max = BigInt(offer.amountMax || '0');
  const remaining = max > filled ? max - filled : 0n;
  const fillLabel = fillPctLabel(filled, max);
  const barPct = fillBarPct(filled, max);

  // Cancel-cooldown gate (Codex #1134 round-3) — mirrors
  // OfferCancelFacet's exact CancelCooldownActive condition:
  // `amountFilled == 0 && createdAt != 0 &&
  // block.timestamp < createdAt + MIN_OFFER_CANCEL_DELAY &&
  // !isOfferExpired(offer)` — so expired and partially-filled rows
  // keep the immediate cancel, exactly like the contract. Since #664
  // the contract applies it whatever the partial-fill flag says, so
  // this gate no longer assumes that flag. A row
  // without `createdAt` (older indexer worker) fails open: the chain-
  // sourced rows that normally feed this panel always carry it.
  const createdAt = offer.createdAt ?? 0;
  const cooldownDeadline = createdAt + Number(CANCEL_COOLDOWN_SECONDS);
  const rowExpiresAt =
    offer.expiresAt !== undefined && offer.expiresAt !== 0 ? offer.expiresAt : null;
  const cooldownBase = mayCancel && filled === 0n && createdAt > 0;
  const blockedGiven = (nowSec: number | null): boolean =>
    cooldownBase &&
    (nowSec === null || // chain time unknown yet — hold (fail closed)
      (nowSec < cooldownDeadline &&
        !(rowExpiresAt !== null && nowSec >= rowExpiresAt)));

  // ONE shared anchor per chain (queryKey-deduped across rows), polled
  // only while this row might still be inside its window and stopped
  // the moment the anchor proves it elapsed — a parked desk tab must
  // not stream block reads (RPC-diet doctrine).
  // RPC read-diet PR A (§4.1.3): the old shape polled this anchor
  // every 5s. A clock mostly needs an offset: the countdown runs on
  // the offset-corrected local clock between reads, with a SLOW 15s
  // re-check while (and only while) a row is actually inside its
  // ≤5-minute window — chain time can JUMP relative to wall time
  // (anvil time travel in the fork harness; sequencer drift), and a
  // pure one-shot anchor would then hold Cancel disabled long after
  // the chain unlocked it (the fork-tier spec 17 run proved exactly
  // that). Bounded: at most ~20 reads per posted offer vs ~60 before,
  // and ZERO once no own row is inside a cooldown window.
  const chainNowKey = ['deskChainNow', readChain.chainId];
  const cachedAnchor = queryClient.getQueryData<ChainNowAnchor>(chainNowKey);
  const chainNowQ = useQuery({
    queryKey: chainNowKey,
    enabled: Boolean(publicClient) && blockedGiven(anchorEffNow(cachedAnchor)),
    refetchInterval: 15_000,
    queryFn: async (): Promise<ChainNowAnchor> => {
      const block = await publicClient!.getBlock({ blockTag: 'latest' });
      return { nowSec: Number(block.timestamp), atMs: Date.now() };
    },
  });
  const anchor = chainNowQ.data ?? cachedAnchor;
  const effNow = anchorEffNow(anchor);
  // FAIL-CLOSED enable (§4.1.3): the button unlocks only on a RAW
  // chain-read timestamp (`anchor.nowSec` is a lower bound of chain
  // time — time only moves forward), never on the extrapolated clock
  // alone. A device clock running ahead can therefore never enable
  // Cancel early and hand the user a doomed CancelCooldownActive
  // transaction; the extrapolated clock only drives the countdown
  // display and decides WHEN to spend the confirm read.
  const rawNow = anchor ? anchor.nowSec : null;
  const cancelBlocked = blockedGiven(rawNow);
  const cooldownRemaining =
    effNow === null
      ? Number(CANCEL_COOLDOWN_SECONDS)
      : Math.max(1, cooldownDeadline - effNow);

  // 1 s re-render tick while blocked, so the countdown title tracks
  // the anchored clock — and the confirm effect below sees the
  // extrapolated clock cross the unlock boundary.
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!cancelBlocked) return;
    const timer = setInterval(() => setTick((n) => n + 1), 1_000);
    return () => clearInterval(timer);
  }, [cancelBlocked]);

  // The boundary confirm: when the corrected countdown says the
  // window elapsed but the last RAW read hasn't proven it, spend one
  // refetch so the unlock lands within ~a second of the real boundary
  // instead of at the next 15s re-check. Throttled to one attempt per
  // 10s: a failed or still-early confirm must not turn each 1s tick
  // render into another refetch (Codex #1228 r2). Actual fill/cancel
  // state changes still arrive via the offer.changed push nudge.
  const confirmTriedAtRef = useRef(0);
  useEffect(() => {
    if (!cancelBlocked || chainNowQ.isFetching) return;
    if (effNow === null || blockedGiven(effNow)) return;
    const now = Date.now();
    if (now - confirmTriedAtRef.current < 10_000) return;
    confirmTriedAtRef.current = now;
    void chainNowQ.refetch();
  });

  async function cancel() {
    const flow = beginFlow();
    setCancelling(true);
    setError(null);
    try {
      // RPC read-diet PR A (§4.1.2) — this row refreshes at push
      // latency, not tip parity, so a counterparty may have consumed
      // the offer moments ago: simulate the exact call BEFORE the
      // wallet prompt (revert → inline reason, transport → fail open).
      if (publicClient && address) {
        await assertRowActionStillValid({
          publicClient,
          diamond: readChain.diamondAddress,
          account: address,
          functionName: 'cancelOffer',
          args: [BigInt(offer.offerId)],
        });
      }
      await write(flow, 'cancelOffer', [BigInt(offer.offerId)]);
      void queryClient.invalidateQueries({ queryKey: ['myOffers'] });
      void queryClient.invalidateQueries({ queryKey: ['activeOffers'] });
      void queryClient.invalidateQueries({ queryKey: ['deskBook'] });
      void queryClient.invalidateQueries({ queryKey: ['deskMarkets'] });
    } catch (err) {
      setError(captureTxError(err));
    } finally {
      setCancelling(false);
    }
  }

  return (
    <div>
      <div className="item-row">
        <span className="row-main">
          <span className="row-title">
            {isLending ? copy.offers.lenderOffer : copy.offers.borrowerOffer} ·{' '}
            <span title={`${rateBps} bps`}>{formatBpsAsPercent(rateBps)}</span> ·{' '}
            {meta.data ? formatTokenAmount(offer.amountMax, meta.data.decimals) : '…'}{' '}
            {meta.data?.symbol ?? ''}
          </span>
          <br />
          <span className="row-sub">
            #{offer.offerId} · {formatDurationDays(offerTermNow(offer))} ·{' '}
            {offer.expiresAt
              ? copy.offers.expiresLabel(formatDate(offer.expiresAt))
              : copy.offers.advancedNoExpiry}
            {filled > 0n && meta.data
              ? text.fillSummary(
                  formatTokenAmount(filled, meta.data.decimals),
                  fillLabel,
                  formatTokenAmount(remaining, meta.data.decimals),
                )
              : ''}
          </span>
          {filled > 0n ? (
            <span
              className="desk-fill-bar"
              title={text.filledTooltip(fillLabel)}
              role="img"
              aria-label={text.filledTooltip(fillLabel)}
            >
              <span style={{ width: `${barPct}%` }} />
            </span>
          ) : null}
          {error ? (
            <>
              <br />
              <span className="row-sub" style={{ color: 'var(--danger)' }}>
                {error}
              </span>
            </>
          ) : null}
        </span>
        {isHolder || mayCancel ? (
          <span className="cluster" style={{ gap: 8 }}>
            {isHolder ? (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                title={text.amendTitle}
                onClick={() => setAmending((a) => !a)}
              >
                <Pencil size={14} aria-hidden /> {text.amend}
              </button>
            ) : null}
            {canArmTariff ? (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                title={copy.tariff.armTitle}
                onClick={() => setArmingTariff((a) => !a)}
              >
                {copy.tariff.armButton}
              </button>
            ) : null}
            {mayCancel ? (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={!onSupportedChain || cancelling || cancelBlocked}
                title={
                  cancelBlocked ? text.cancelCooldown(cooldownRemaining) : undefined
                }
                onClick={() => void cancel()}
              >
                {cancelling ? text.cancelling : text.cancel}
              </button>
            ) : null}
          </span>
        ) : (
          <span className="badge badge-neutral">
            {mayChange === false ? text.heldNotCreated : text.holderUnread}
          </span>
        )}
      </div>
      {amending && isHolder ? (
        <AmendForm offer={offer} onDone={() => setAmending(false)} />
      ) : null}
      {armingTariff && canArmTariff ? (
        <FullTariffArmForm
          offer={offer}
          onDone={() => setArmingTariff(false)}
        />
      ) : null}
    </div>
  );
}

/**
 * The wallet's own GASLESS signed orders for the SELECTED market
 * (#1131 slice D). Deliberately market-scoped where the on-chain rows
 * above are market-agnostic (created ∪ holder): the signed book's only
 * query surface is the market-scoped `GET /signed-offers`, so a
 * cross-market "all my signed orders" list would need a by-signer
 * route the worker doesn't expose yet — the honest v1 lists the
 * selected market and SAYS so (`copy.desk.orders.signedNote`).
 *
 * Cancel is the on-chain `cancelSignedOffer(order)` — the ONLY way to
 * revoke a signature the book already holds (an off-chain delete would
 * merely hide it; anyone who saved the row could still fill it). The
 * copy explains that this costs gas, unlike posting.
 *
 * Rendering rule: the block appears only when the wallet HAS signed
 * rows in this market. Empty and unavailable both render nothing — the
 * block never claims "no signed orders", so the silence stays honest,
 * and an older worker without the /signed-offers route doesn't pin a
 * permanent error line into every desk visit.
 */
function SignedOrdersBlock({
  pair,
  days,
}: {
  pair: DeskPair | null;
  days: number;
}) {
  const { address, onSupportedChain, readChain: signedReadChain } = useActiveChain();
  // #1247 PAG-011 — signer-scoped: own orders must never be clipped
  // out of the capped shared book by other makers' depth.
  const signedBook = useDeskSignedBook(pair, days, address ?? undefined);
  const queryClient = useQueryClient();
  const { write } = useDiamondWrite();
  const [busyHash, setBusyHash] = useState<string | null>(null);
  const [error, setError] = useState<{ hash: string; msg: string } | null>(null);
  // Codex #1145 round-4 P3 — an APPEND-ONLY set of successfully
  // cancelled order hashes (never cleared when another row's cancel
  // starts): with two own rows still in the cached book, clearing a
  // single-hash state on the next cancel would re-show row A's button
  // and let the same idempotent cancelSignedOffer mine twice.
  const [cancelledHashes, setCancelledHashes] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const me = address?.toLowerCase();
  const own = useMemo(
    () =>
      (signedBook.data?.offers ?? []).filter(
        (r) => me !== undefined && r.signer.toLowerCase() === me,
      ),
    [signedBook.data, me],
  );
  // Codex #1269 r2 — the signer-scoped read is still per-side capped;
  // a maker with >100 own orders on one side gets a clipped page and
  // must not read it as "all your signed orders".
  const ownTruncated = signedBook.data?.truncated === true;
  // The read is scoped to this signer, so every row left out is theirs.
  const ownUnreadable = (signedBook.data?.unreadable ?? 0) > 0;

  const lendingMeta = useTokenMeta(pair?.lendingAsset);

  if (own.length === 0 && !ownUnreadable) return null;

  async function cancel(row: IndexedSignedOffer) {
    const flow = beginFlow();
    setBusyHash(row.orderHash);
    setError(null);
    try {
      await write(flow, 'cancelSignedOffer', [signedOfferTypedMessage(row.order)]);
      setCancelledHashes((prev) => new Set(prev).add(row.orderHash));
      void queryClient.invalidateQueries({ queryKey: ['deskSignedBook'] });
      // Cancelling the market's last/best signed row changes
      // /offers/markets (it unions active signed rows) — refresh the
      // pair/tenor chips now, mirroring the gasless-post path (Codex
      // #1145 r8 P3).
      void queryClient.invalidateQueries({ queryKey: ['deskMarkets'] });
    } catch (err) {
      setError({ hash: row.orderHash, msg: captureTxError(err) });
    } finally {
      setBusyHash(null);
    }
  }

  const rateOf = (o: SignedOrderWire): number =>
    Number(o.offerType) === 0
      ? Number(o.interestRateBps)
      : Number(o.interestRateBpsMax);

  return (
    <div style={{ marginTop: 16 }}>
      <p style={{ margin: '0 0 4px', fontWeight: 600 }}>{text.signedTitle}</p>
      <p className="muted" style={{ margin: '0 0 8px', fontSize: '0.8rem' }}>
        {text.signedNote} {text.signedCancelNote}
      </p>
      {ownTruncated ? (
        // Codex #1269 r2 — the signer-scoped read is per-side capped at
        // 100; a clipped page must never read as "all your orders".
        <p className="muted" style={{ margin: '0 0 8px', fontSize: '0.8rem' }}>
          {text.signedTruncated}
        </p>
      ) : null}
      {ownUnreadable ? (
        <p className="muted" style={{ margin: '0 0 8px', fontSize: '0.8rem' }} data-testid="own-signed-unreadable">
          {text.signedUnreadable}
        </p>
      ) : null}
      {/* #1247 PAG-005 — same window as the on-chain block (the
          server slice bounds this at 100/side, but the pattern stays
          uniform and the DOM stays a page at a time). */}
      <WindowedRowList
        rows={own}
        resetKey={`${signedReadChain.chainId}|${address?.toLowerCase() ?? ''}|${pair ? `${pair.lendingAsset}-${pair.collateralAsset}` : ''}|${days}`}
        render={(row) => {
          const remaining = signedOfferRemaining(row.order, row.filledAmount);
          return (
            <div className="item-row" key={row.orderHash}>
              <span className="row-main">
                <span className="row-title">
                  {Number(row.order.offerType) === 0
                    ? copy.offers.lenderOffer
                    : copy.offers.borrowerOffer}{' '}
                  ·{' '}
                  <span title={`${rateOf(row.order)} bps`}>
                    {formatBpsAsPercent(rateOf(row.order))}
                  </span>{' '}
                  ·{' '}
                  {lendingMeta.data
                    ? formatTokenAmount(remaining, lendingMeta.data.decimals)
                    : '…'}{' '}
                  {lendingMeta.data?.symbol ?? ''}
                  <span
                    className="desk-signed-chip"
                    style={{ marginLeft: 8 }}
                    title={copy.desk.signed.badgeTooltip}
                  >
                    {copy.desk.signed.badge}
                  </span>
                </span>
                <br />
                <span className="row-sub">
                  {shortAddress(row.orderHash)} ·{' '}
                  {formatDurationDays(
                    offerTermNow({
                      durationDays: Number(row.order.durationDays),
                      dueBy: Number(row.order.dueBy),
                    }),
                  )}{' '}
                  ·{' '}
                  {row.expiresAt
                    ? copy.offers.expiresLabel(formatDate(row.expiresAt))
                    : copy.offers.advancedNoExpiry}
                </span>
                {row.replayPending === true && !cancelledHashes.has(row.orderHash) ? (
                  <>
                    <br />
                    <span className="row-sub" data-testid="signed-replay-pending">
                      {text.signedReplayPending}
                    </span>
                  </>
                ) : null}
                {cancelledHashes.has(row.orderHash) ? (
                  <>
                    <br />
                    <span className="row-sub" style={{ color: 'var(--ok)' }}>
                      {text.signedCancelled}
                    </span>
                  </>
                ) : null}
                {error && error.hash === row.orderHash ? (
                  <>
                    <br />
                    <span className="row-sub" style={{ color: 'var(--danger)' }}>
                      {error.msg}
                    </span>
                  </>
                ) : null}
              </span>
              {/* Codex #1145 round-3 P3 — once THIS row's cancel
                  succeeded, hide the button until the cached
                  /signed-offers query drops the row:
                  `cancelSignedOffer` doesn't reject an already-
                  cancelled order, so a second click during the
                  cache/indexer catch-up window would mine a second,
                  pointless cancellation and burn gas. Membership in
                  the append-only set — see cancelledHashes above. */}
              {cancelledHashes.has(row.orderHash) ? null : (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={!onSupportedChain || busyHash !== null}
                  title={text.signedCancelNote}
                  onClick={() => void cancel(row)}
                >
                  {busyHash === row.orderHash
                    ? text.signedCancelling
                    : text.signedCancel}
                </button>
              )}
            </div>
          );
        }}
      />
    </div>
  );
}

export function OpenOrdersPanel({
  pair,
  days,
}: {
  /** The desk's selected market — scopes the signed-orders block ONLY
   *  (the on-chain list stays market-agnostic, as before). */
  pair: DeskPair | null;
  days: number;
}) {
  const offers = useMyOffersFull();
  const { isConnected, address, readChain } = useActiveChain();
  const publicClient = usePublicClient({ chainId: readChain.chainId });

  // Desk scope: ERC-20/ERC-20 rate offers only — NFT/rental listings
  // stay on their own pages.
  const erc20Rows = useMemo(
    () =>
      offers.data?.rows.filter(
        (o) =>
          o.assetType === AssetType.ERC20 &&
          o.collateralAssetType === AssetType.ERC20,
      ) ?? null,
    [offers.data],
  );

  // Linked vehicles never belong here — a borrower-style lender-sale
  // vehicle (`saleOfferToLoanId`) or a lender-style Preclose Option-3
  // offset vehicle (`offsetOfferToLoanId`, Codex #1134 round-4 P3) is
  // managed from its own surface, and OfferMutateFacet._assertMutableBy
  // reverts SaleVehicleImmutable / OffsetVehicleImmutable, so an Amend
  // button on one only mints a doomed transaction. Both worker flags
  // (`isSaleVehicle` / `isOffsetVehicle`) drop the row IMMEDIATELY in
  // the filter below (Codex #1134 round-6 P2 — honoring the offset
  // flag only via the RPC linked-check left a worker-flagged offset
  // vehicle showing Amend/Cancel while that batch loads or after it
  // fails). The batched getOfferLinkedLoanId probe stays as the
  // authoritative backstop: lender rows are ALWAYS probed (an older
  // worker omits `isOffsetVehicle`), and borrower rows are probed when
  // `isSaleVehicle` is absent (chain-sourced, or an older worker).
  // The probe fails open (rows kept) while in flight or on error.
  const unflagged = useMemo(
    () =>
      (erc20Rows ?? []).filter(
        (o) => o.offerType === 0 || o.isSaleVehicle === undefined,
      ),
    [erc20Rows],
  );
  const linkedCheck = useQuery({
    queryKey: [
      'deskOrdersLinkedOffers',
      readChain.chainId,
      unflagged.map((o) => o.offerId),
    ],
    enabled: unflagged.length > 0 && Boolean(publicClient),
    queryFn: () =>
      readLinkedOfferIds(publicClient!, readChain.diamondAddress, unflagged),
  });
  const rows = useMemo(() => {
    if (erc20Rows === null) return null;
    return erc20Rows.filter(
      (o) =>
        o.isSaleVehicle !== true &&
        o.isOffsetVehicle !== true &&
        linkedCheck.data?.has(o.offerId) !== true,
    );
  }, [erc20Rows, linkedCheck.data]);

  if (!isConnected) {
    return <EmptyState icon={Inbox} title={copy.wallet.connectFirst} />;
  }
  if (offers.isLoading) {
    return <EmptyState icon={LoaderCircle} title={text.loading} />;
  }
  if (offers.data == null || rows === null) {
    return <UnavailableState body={text.unavailable} failed={offers.failedRead} />;
  }
  if (rows.length === 0) {
    return (
      <>
        <EmptyState icon={Inbox} title={text.empty} />
        <SignedOrdersBlock pair={pair} days={days} />
      </>
    );
  }
  return (
    <>
      {/* #1247 PAG-005 — a market-maker wallet can hold hundreds of
          open orders (data caps allow 500–2000); render a page at a
          time. */}
      <WindowedRowList
        rows={rows}
        resetKey={`${readChain.chainId}|${address?.toLowerCase() ?? ''}|${pair ? `${pair.lendingAsset}-${pair.collateralAsset}` : ''}|${days}`}
        render={(o) => <OrderRow key={o.offerId} offer={o} />}
      />
      <SignedOrdersBlock pair={pair} days={days} />
    </>
  );
}
