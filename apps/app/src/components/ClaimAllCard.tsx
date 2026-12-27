/**
 * Claim-All card (#1268 / E-10) — collect every ready payout in ONE
 * wallet signature via `MulticallFacet.multicall`, instead of one
 * transaction per claim.
 *
 * The card is additive: the per-loan claim (on the position detail
 * page) and the standalone rewards button still exist as the granular
 * path. This is the convenience batch over the same claims.
 *
 * Honesty:
 *   - Each item is `allowFailure: true`, so an item another party
 *     finalized between preview and tx is SKIPPED, not fatal — the rest
 *     still execute. Per-item success is surfaced by RE-DERIVING
 *     eligibility after the receipt: claimed items drop off the lists
 *     below; anything skipped remains, claimable on its own.
 *   - `withdrawVPFIFromVault` pulls parked VPFI that backs the fee
 *     discount, so it is opt-IN (off by default) with a warning.
 *   - The batch may include `claimInteractionRewards`; a live,
 *     fail-closed sanctions re-read gates submission (matching the
 *     standalone rewards button).
 *   - The card renders only once the rewards + vault-VPFI reads have
 *     SETTLED, so a still-loading read never silently drops a leg; if
 *     either read failed, that leg is unknown (never zero, never an
 *     earlier answer the query still holds): it stays out of the batch
 *     and the card says so instead of pretending the batch is complete
 *     (#4643).
 */
import { useState } from 'react';
import { CheckCircle2, LoaderCircle } from 'lucide-react';
import { usePublicClient } from 'wagmi';
import { useQueryClient } from '@tanstack/react-query';
import { copy } from '../content/copy';
import type { ClaimableLoan } from '../data/claimables';
import { useInteractionRewards } from '../data/rewards';
import { payoutNotes, useClaimPayoutText } from '../data/useClaimPayout';
import { assertVpfiTokenLive, useVpfi } from '../data/vpfi';
import { assertRecipientNotBarredLive, useRecipientBarCheck } from '../data/sanctions';
import {
  buildClaimAllItems,
  claimAllView,
  defaultSelectedKeys,
  encodeClaimAllCalls,
  legAmountForBatch,
  MAX_CLAIM_ALL,
  readClaimLeg,
} from '../data/claimAll';
import { useActiveChain } from '../chain/useActiveChain';
import { useDiamondWrite } from '../contracts/diamond';
import { captureTxError } from '../lib/errors';
import { ASSET_KIND, vaultManagerLookup, type RouteAccount } from '../data/protectedAccount';
import { positionPayoutText } from '../lib/payoutRouteText';
import { withdrawalDoneText, withdrawalNotes, withdrawalRefusalText } from '../lib/withdrawalText';
import { useOwnWithdrawal, withdrawalOutcome, withdrawalPayee, withdrawalSendable, type WithdrawalOutcome } from '../data/ownWithdrawal';
import { AssetType } from '../lib/types';
import {
  useVisibleWindow,
  ShowMoreButton,
  LIST_WINDOW_PAGE,
} from '../lib/visibleWindow';
import { beginFlow } from '../chainOnly/walletReads';

/** What the batch's VPFI withdrawal did: a leg with no record of its own was
 *  skipped, since the batch lets each leg fail alone. */
function vpfiOutcomeText(outcome: WithdrawalOutcome | null): string {
  return outcome === null ? copy.withdrawal.batchVpfiSkipped : `${copy.withdrawal.batchVpfi} ${withdrawalDoneText(outcome)}`;
}

export function ClaimAllCard({ loans }: { loans: ClaimableLoan[] }) {
  const { address, walletChain, onSupportedChain, readChain } = useActiveChain();
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const queryClient = useQueryClient();
  const { write } = useDiamondWrite();

  const rewards = useInteractionRewards();
  const vpfi = useVpfi();
  // Cached screen for the disabled state — the contract's own BAR (flagged,
  // or marked while the oracle is unreachable; Codex #2489 r8), since the
  // batch's reward leg refuses exactly that; the live re-read below answers
  // the same way at submit time.
  const sanctions = useRecipientBarCheck();
  const sanctionsClear = sanctions.ready && !sanctions.barred;

  // Where the batch's vault-VPFI leg goes and whether it can be sent at all:
  // the one rule every withdrawal reads. No other leg leaves a vault for a
  // wallet, so none of them changes what the platform's withdrawal limit
  // answers for this one.
  const vpfiFree = !vpfi.isError && vpfi.data?.token ? (vpfi.data.withdrawable ?? 0n) : 0n;
  const { protection, plan: vpfiPlan, confirm } = useOwnWithdrawal(
    vpfiFree > 0n ? { kind: ASSET_KIND.ERC20, asset: vpfi.data!.token!, amount: vpfiFree } : null,
  );
  const me: RouteAccount = { address: address ?? undefined, snap: protection.data, readFailed: protection.isError };
  const managerOf = vaultManagerLookup([me], address);
  const holderManager = address ? managerOf(address) : null;
  // Who the batch's VPFI withdrawal pays; the notes below name it.
  const vpfiPayee = withdrawalPayee(vpfiPlan, address);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcomeNote, setOutcomeNote] = useState<string | null>(null);
  // User's EXPLICIT checkbox choices, keyed by item key. Anything not
  // here follows the item's default — so a manual uncheck survives a
  // background balance/candidate refresh (the reset-to-defaults shape
  // would silently re-check it), while a claimed item simply leaves the
  // map behind harmlessly.
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});

  // Per-wallet/chain opt-ins must NOT leak: `rewards` / `vpfi-vault`
  // keys are wallet-agnostic, so a prior opt-in to the vault withdrawal
  // would start CHECKED for the next cached account without an unmount.
  // Reset the override map when the acting identity changes (Codex #1291
  // r1) — render-phase, the useVisibleWindow pattern.
  const identity = `${readChain.chainId}|${address?.toLowerCase() ?? ''}`;
  const [prevIdentity, setPrevIdentity] = useState(identity);
  if (prevIdentity !== identity) {
    setPrevIdentity(identity);
    setOverrides({});
    setOutcomeNote(null);
  }

  // Wait for rewards + vault VPFI to SETTLE before offering the batch:
  // a still-loading read defaults its amount to 0n, which would silently
  // drop that leg from a batch the user thinks is complete.
  // The last batch's outcome stays on screen even once its claims leave the
  // list and no further batch is on offer: it may be the only place a
  // payment kept in the vault is explained.
  const outcomeOnly = outcomeNote ? (
    <section className="card" style={{ marginBottom: 16 }}>
      <div className="banner banner-info" role="status">
        <span className="banner-body">{outcomeNote}</span>
      </div>
    </section>
  ) : null;
  if (rewards.isPending || vpfi.isPending) return outcomeOnly;

  // #4643: a leg whose read failed is unknown, never zero. It stays out of
  // the batch and the card says so below; an earlier answer the query still
  // holds after a failed refetch is not used. A leg the network does not
  // have (rewards answered null) leaves without a line.
  const rewardsLeg = readClaimLeg(rewards, (r) => r.pending);
  const vpfiLeg = readClaimLeg(vpfi, (v) => v.withdrawable);
  const items = buildClaimAllItems({
    loans,
    rewardsPending: legAmountForBatch(rewardsLeg),
    vpfiFree: legAmountForBatch(vpfiLeg),
    vpfiPayee,
    labels: copy.claimAll,
  });

  // #4643 / Codex #4774 r1: a leg that could not be read is stated wherever
  // the card stands, including when the batch itself is not on offer. The
  // unread leg is exactly what can shrink the list below two items, so
  // gating its notice on the batch would hide the unknown at the moment it
  // matters. One element, rendered by both returns below.
  const unreadNotices =
    rewardsLeg.kind === 'unread' || vpfiLeg.kind === 'unread' ? (
      <>
        {rewardsLeg.kind === 'unread' ? (
          <p className="muted" data-testid="claim-all-unread-rewards" style={{ marginTop: 0, fontSize: 13 }}>
            {copy.claims.allRewardsUnavailable}
          </p>
        ) : null}
        {vpfiLeg.kind === 'unread' ? (
          <p className="muted" data-testid="claim-all-unread-vpfi" style={{ marginTop: 0, fontSize: 13 }}>
            {copy.claims.allVpfiUnavailable}
          </p>
        ) : null}
      </>
    ) : null;

  // The batch only makes sense for two or more payouts — a single claim
  // already has its own button/row. (Claims.tsx suppresses the "no
  // claims yet" empty state when there ARE non-loan payouts, so a pure
  // rewards+vault batch no longer contradicts it — Codex #1291 r1.)
  const view = claimAllView(items.length, [rewardsLeg, vpfiLeg]);
  if (view === 'none') return outcomeOnly;
  if (view === 'unreadOnly') {
    return (
      <>
        {outcomeOnly}
        <section className="card" style={{ marginBottom: 16 }} data-testid="claim-all-unread">
          <div className="card-title">
            <CheckCircle2 aria-hidden />
            <h2 style={{ margin: 0 }}>{copy.claims.allTitle}</h2>
          </div>
          {unreadNotices}
        </section>
      </>
    );
  }

  // Pre-check defaults only up to the FIRST window page: seeding up to
  // MAX_CLAIM_ALL (30) while the checklist initially renders one page
  // (25) would pre-select items hidden below the fold, breaking the
  // per-item preview promise (Codex #1291 r1). Never exceed the batch
  // bound either.
  const defaultOn = defaultSelectedKeys(
    items,
    Math.min(LIST_WINDOW_PAGE, MAX_CLAIM_ALL),
  );
  const isSelected = (key: string) => overrides[key] ?? defaultOn.has(key);
  const selectedKeys = items.filter((i) => isSelected(i.key)).map((i) => i.key);
  const selectedCount = selectedKeys.length;

  const hasVpfiVault = items.some((i) => i.kind === 'vpfi-vault');
  // Where the batch pays, by what each leg is. A loan claim pays into the
  // position holder's own vault as free balance; the vault-VPFI withdrawal is
  // the only leg that leaves a vault for a wallet, so it alone can wait in
  // the queue; a protected account's interaction rewards are credited to its
  // vault (the reward claim's own rule).
  const selectedKinds = new Set(items.filter((i) => isSelected(i.key)).map((i) => i.kind));
  const claimsToVaultNote =
    selectedKinds.has('loan-lender') || selectedKinds.has('loan-borrower') ? positionPayoutText(holderManager) : null;
  const record = protection.isError ? null : (protection.data?.record ?? null);
  const vpfiNotes = selectedKinds.has('vpfi-vault') ? withdrawalNotes(vpfiPlan) : [];
  const rewardsToVaultNote =
    selectedKinds.has('rewards') && record?.enabled ? copy.protection.payoutRouteRewardsToVault : null;
  const tooMany = selectedCount > MAX_CLAIM_ALL;
  const vpfiLegBlocked = selectedKinds.has('vpfi-vault') && !withdrawalSendable(vpfiPlan);
  const vpfiRefusal = vpfiLegBlocked ? withdrawalRefusalText(vpfiPlan) : null;
  const canSubmit =
    !busy &&
    onSupportedChain &&
    sanctionsClear &&
    selectedCount > 0 &&
    !tooMany &&
    !vpfiLegBlocked;

  function toggle(key: string) {
    const now = isSelected(key);
    setOverrides((prev) => ({ ...prev, [key]: !now }));
  }

  async function submit() {
    const flow = beginFlow();
    setBusy(true);
    setError(null);
    setOutcomeNote(null);
    try {
      if (!address || !walletChain || !publicClient) {
        throw new Error(copy.wallet.connectFirst);
      }
      // The batch can include claimInteractionRewards (and fund-out
      // claim/withdraw paths). Re-read the BAR live, FAIL-OPEN (Codex #2489
      // r4, r8): every leg screens on chain — the reward claim with the
      // marker-aware rule since #1566 — so an unreadable oracle does not block
      // an unmarked wallet here while the contract would pay it, and a marked
      // wallet is refused here as it would be there. The re-read only spares a
      // doomed signature.
      await assertRecipientNotBarredLive(publicClient, walletChain.diamondAddress, address);
      const chosen = items.filter((i) => isSelected(i.key));
      if (chosen.length === 0) return;
      const sendsVpfi = chosen.some((leg) => leg.kind === 'vpfi-vault');
      if (sendsVpfi) {
        // The leg moves the token the network names NOW; stop when it is no
        // longer the one on this list.
        try {
          await assertVpfiTokenLive(publicClient, walletChain.diamondAddress, vpfi.data!.token!);
        } catch (err) {
          void queryClient.invalidateQueries({ queryKey: ['vpfi'] });
          throw err;
        }
      }
      // Read again: the payee inside the batch is the one shown, or nothing
      // is sent.
      const vpfiSent = sendsVpfi ? await confirm() : null;
      const calls = encodeClaimAllCalls(chosen);
      const { receipt } = await write(flow, 'multicall', [calls]);
      // A loan claim paid the position holder's vault. The VPFI withdrawal's
      // outcome is read from the receipt, never assumed: it may have been
      // queued, or held in the vault.
      const outcomeText = [
        chosen.some((leg) => leg.loan) ? positionPayoutText(holderManager) : null,
        vpfiSent ? vpfiOutcomeText(withdrawalOutcome(receipt.logs, address, address, vpfiSent)) : null,
      ]
        .filter(Boolean)
        .join(' ');
      setOutcomeNote(outcomeText || null);
      // Post-receipt re-derivation surfaces per-item outcome: claimed
      // items disappear from these lists; skipped items remain.
      void queryClient.invalidateQueries({ queryKey: ['claimables'] });
      // #4537 C4 — a claim also moves what a basket loan holds or records for
      // its side.
      void queryClient.invalidateQueries({ queryKey: ['loanLive'] });
      void queryClient.invalidateQueries({ queryKey: ['interactionRewards'] });
      void queryClient.invalidateQueries({ queryKey: ['vpfi'] });
      void queryClient.invalidateQueries({ queryKey: ['protectedAccount'] });
      void queryClient.invalidateQueries({ queryKey: ['withdrawLimit'] });
    } catch (err) {
      setError(captureTxError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card" style={{ marginBottom: 16 }}>
      <div className="card-title">
        <CheckCircle2 aria-hidden />
        <h2 style={{ margin: 0 }}>{copy.claims.allTitle}</h2>
      </div>
      <p className="muted" style={{ marginTop: 0 }}>
        {copy.claims.allBlurb}
      </p>

      <ClaimAllChecklist
        items={items}
        isSelected={isSelected}
        onToggle={toggle}
        disabled={busy}
      />

      {hasVpfiVault ? (
        <p className="muted" style={{ marginTop: 0, fontSize: 13 }}>
          {copy.claims.allVpfiNote}
        </p>
      ) : null}
      {unreadNotices}
      <p className="muted" style={{ marginTop: 0, fontSize: 13 }}>
        {copy.claims.allResidualNote}
      </p>
      {claimsToVaultNote ? (
        <p className="muted" style={{ marginTop: 0, fontSize: 13 }} data-testid="claims-to-vault">
          {claimsToVaultNote}
        </p>
      ) : null}
      {vpfiNotes.length > 0 ? (
        <p className="muted" style={{ marginTop: 0, fontSize: 13 }} data-testid="batch-vpfi-withdrawal">
          {[copy.withdrawal.batchVpfi, ...vpfiNotes].join(' ')}
        </p>
      ) : null}
      {rewardsToVaultNote ? (
        <p className="muted" style={{ marginTop: 0, fontSize: 13 }}>
          {rewardsToVaultNote}
        </p>
      ) : null}
      {vpfiRefusal ? (
        <p className="muted" role="status" style={{ marginTop: 0, fontSize: 13 }}>
          {`${copy.withdrawal.batchVpfi} ${vpfiRefusal}`}
        </p>
      ) : null}

      {tooMany ? (
        <div className="banner banner-warning" role="alert">
          <span className="banner-body">
            {copy.claims.allTooMany(MAX_CLAIM_ALL)}
          </span>
        </div>
      ) : null}
      {outcomeNote ? (
        <div className="banner banner-info" role="status">
          <span className="banner-body">{outcomeNote}</span>
        </div>
      ) : null}
      {error ? (
        <div className="banner banner-danger" role="alert">
          <span className="banner-body">{error}</span>
        </div>
      ) : null}

      <button
        type="button"
        className="btn btn-primary"
        disabled={!canSubmit}
        onClick={() => void submit()}
      >
        {busy ? <LoaderCircle className="spin" aria-hidden size={18} /> : null}
        {busy
          ? copy.claims.allWorking
          : selectedCount === 0
            ? copy.claims.allEmpty
            : copy.claims.allButton(selectedCount)}
      </button>
    </section>
  );
}

/** The windowed include/exclude checklist — a whale with dozens of
 *  claimable loans renders a page at a time, not every checkbox at
 *  once (matches the Claims row list's PAG-003 windowing). */
function ClaimAllChecklist({
  items,
  isSelected,
  onToggle,
  disabled,
}: {
  items: ReturnType<typeof buildClaimAllItems>;
  isSelected: (key: string) => boolean;
  onToggle: (key: string) => void;
  disabled: boolean;
}) {
  const resetKey = items.map((i) => i.key).join('|');
  const { shown, hasMore, hiddenCount, nextCount, loadMore } = useVisibleWindow(
    items,
    resetKey,
  );
  return (
    <>
      <ul
        style={{
          listStyle: 'none',
          padding: 0,
          margin: '0 0 12px',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        {shown.map((item) => (
          <li key={item.key}>
            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                checked={isSelected(item.key)}
                onChange={() => onToggle(item.key)}
                disabled={disabled}
              />
              {item.loan ? <LoanItemLabel loan={item.loan} /> : <span>{item.label}</span>}
            </label>
          </li>
        ))}
      </ul>
      <div style={{ marginBottom: 12 }}>
        <ShowMoreButton
          hasMore={hasMore}
          hiddenCount={hiddenCount}
          nextCount={nextCount}
          onClick={loadMore}
        />
      </div>
    </>
  );
}

/** A loan item's checklist label, stating the payout the same way the
 *  claim row below does (UX3-004 — it used to say "your proceeds").
 *  Its own component because the payout text reads token metadata, which
 *  is a hook and so cannot run inside the pure item builder. */
function LoanItemLabel({ loan }: { loan: ClaimableLoan }) {
  const payout = useClaimPayoutText(loan);
  const notes = payoutNotes(payout, 'consent');
  const isRental = loan.assetType !== AssetType.ERC20;
  return (
    <span>
      {copy.claimAll.itemLabel(
        isRental ? copy.claimAll.rentalNoun : copy.claimAll.loanNoun,
        loan.loanId,
        payout.what,
      )}
      {/* #2373 r6 — a payout the claim can still change carries its reason,
          and one that can be lost in part says so, on every surface that
          states it, not only on the loan page. */}
      {notes ? <span className="claim-payout-note">{notes}</span> : null}
    </span>
  );
}
