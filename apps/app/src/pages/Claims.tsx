/**
 * Claim Center — everything ready to collect, each row saying what
 * will be received and why (Journey C1). Claims deep-link to the loan
 * detail page, which owns the actual claim action.
 */
import { useState } from 'react';
import { Gift, LoaderCircle, Sparkles } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useWalletModal } from '../chain/walletModal';
import { usePublicClient } from 'wagmi';
import { useQueryClient } from '@tanstack/react-query';
import { copy } from '../content/copy';
import { useMyClaimables, type ClaimableLoan } from '../data/claimables';
import { payoutNotes, useClaimPayoutText } from '../data/useClaimPayout';
import { useHeldReward, useInteractionRewards } from '../data/rewards';
import { inFinalNotice, useRewardExpiryCountdown } from '../data/rewardExpiry';
import { useNowSec } from '../hooks/useNowSec';
import { assertRecipientNotBarredLive, useRecipientBarCheck } from '../data/sanctions';
import { useActiveChain } from '../chain/useActiveChain';
import { useDiamondWrite } from '../contracts/diamond';
import { EmptyState, UnavailableState } from '../components/EmptyState';
import { ClaimAllCard } from '../components/ClaimAllCard';
import { SellerClaimsCard, useSellerClaimsListed } from '../components/SellerClaimsCard';
import { KeptOfferAmountsCard } from '../components/KeptOfferAmountsCard';
import { useKeptOfferAmountsListed } from '../data/keptOfferAmounts';
import { ExtendReservesCard, useExtendReservesListed } from '../components/ExtendReservesCard';
import { AssetType } from '../lib/types';
import { formatDate, formatTokenAmount } from '../lib/format';
import { captureTxError } from '../lib/errors';
import { WindowedRowList } from '../lib/visibleWindow';
import { beginFlow } from '../chainOnly/walletReads';
import { claimRuns, readsPartOfEntries } from '@vaipakam/lib/rewardClaimPreview';

/** Interaction-reward VPFI, kept visually separate from loan claims
 *  so the source of funds is never confused (Journey C1). */
function RewardsCard() {
  const rewards = useInteractionRewards();
  // #2489 r2 — a balance set aside for this wallet, read and claimed on its
  // own. Shown only where the combined claim cannot be previewed (an exhausted
  // pool, a held staging page): there it is the part the wallet can still
  // take. Where the preview succeeds its figure already INCLUDES this balance
  // (the combined claim pays it), so a second line would count it twice.
  const held = useHeldReward();
  const heldAmount = held.data ?? 0n;
  // RL-3 (#1956) — the soonest estimated return of an unclaimed reward; dark
  // (nothing renders) until governance sets the claim horizon.
  const expiry = useRewardExpiryCountdown();
  const nowSec = useNowSec();
  const { address, walletChain, onSupportedChain } = useActiveChain();
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  // The claims refuse a BARRED wallet on chain (#1566): flagged now, or
  // carrying a committed marker while the oracle is unreachable. This gate
  // reads that same predicate (Codex #2489 r8), so a marked wallet in an outage
  // is shown blocked rather than handed a button that can only revert.
  const sanctions = useRecipientBarCheck();
  const sanctionsClear = sanctions.ready && !sanctions.barred;
  const { write } = useDiamondWrite();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [heldBusy, setHeldBusy] = useState(false);
  const [heldError, setHeldError] = useState<string | null>(null);

  /** The live re-read before a reward payout is signed (the button gate is a
   *  cached read), FAIL-OPEN like every other preflight (Codex #2489 r4) and
   *  reading the contract's own bar (r8): both claim entries screen on chain
   *  with the marker-aware rule, so an unmarked wallet during an oracle outage
   *  is claim-executable there — and its expiry clock keeps running — while a
   *  marked one is refused; the preflight answers the same way. The contract is
   *  the authority; this only spares a doomed transaction. */
  async function preflight() {
    if (!address || !walletChain || !publicClient) {
      throw new Error(copy.wallet.connectFirst);
    }
    await assertRecipientNotBarredLive(publicClient, walletChain.diamondAddress, address);
  }

  async function claimHeld() {
    const flow = beginFlow();
    setHeldBusy(true);
    setHeldError(null);
    try {
      await preflight();
      await write(flow, 'claimHeldInteractionRewards', [0 /* RewardDelivery.Default */]);
      void queryClient.invalidateQueries({ queryKey: ['interactionRewards'] });
    } catch (err) {
      setHeldError(captureTxError(err));
    } finally {
      setHeldBusy(false);
    }
  }

  // A flagged wallet is exactly the case where the combined preview errors and
  // this block renders (Codex #2489 r7): the balance is set aside, not ready
  // — the button below is disabled and the claim would revert. While the
  // screen has not answered — still loading, OR its only read so far failed
  // (fail-open keeps the button, but "ready" would be a claim the screen never
  // made; security review of #2489) — say "set aside" and nothing more.
  const heldState = !sanctions.ready || !sanctions.known ? 'unknown' : sanctions.barred ? 'blocked' : 'ready';
  const heldCopy =
    heldState === 'unknown'
      ? copy.rewards.heldSetAside(formatTokenAmount(heldAmount, 18))
      : heldState === 'blocked'
        ? `${copy.rewards.heldSetAside(formatTokenAmount(heldAmount, 18))} ${copy.rewards.heldBlockedNote}`
        : `${copy.rewards.heldReady(formatTokenAmount(heldAmount, 18))} ${copy.rewards.heldNote}`;
  const heldBlock =
    heldAmount > 0n ? (
      <div data-testid="rewards-held" data-held-state={heldState} style={{ marginTop: 12 }}>
        <p>{heldCopy}</p>
        {heldError ? (
          <div className="banner banner-danger" role="alert">
            <span className="banner-body">{heldError}</span>
          </div>
        ) : null}
        <button
          type="button"
          className="btn btn-secondary"
          disabled={heldBusy || !onSupportedChain || !sanctionsClear}
          onClick={() => void claimHeld()}
        >
          {heldBusy ? <LoaderCircle className="spin" aria-hidden size={18} /> : null}
          {heldBusy ? copy.common.waitingForWallet : copy.rewards.claimHeld}
        </button>
      </div>
    ) : held.isError ? (
      <p className="muted" style={{ margin: '12px 0 0' }} data-testid="rewards-held-unread">
        {copy.rewards.heldUnread}
      </p>
    ) : null;

  const snapshot = rewards.data;
  // Transport failure ≠ "no rewards" — say we couldn't check rather
  // than silently hiding possibly-claimable VPFI. A rewards facet this
  // network does not have reads as null, and the card is hidden below:
  // never "nothing to claim" for a feature that is not here (#4641).
  if (!snapshot && rewards.isError) {
    return (
      <section className="card" style={{ marginBottom: 16 }} data-testid="rewards-card">
        <div className="card-title">
          <Sparkles aria-hidden />
          <h2 style={{ margin: 0 }}>{copy.rewards.title}</h2>
        </div>
        <p className="muted" style={{ margin: 0 }}>
          {copy.rewards.unavailable}
        </p>
        <button
          type="button"
          className="btn btn-secondary"
          style={{ marginTop: 12 }}
          onClick={() => {
            void rewards.refetch();
            if (held.isError) void held.refetch();
          }}
        >
          {copy.common.tryAgain}
        </button>
        {heldBlock}
      </section>
    );
  }
  // Still loading, or rewards not on this network (null): nothing — the
  // held line belongs only to the branch above, where the combined claim's
  // preview is known to be unavailable.
  if (!snapshot) return null;

  const { answer } = snapshot;
  const paying = snapshot.pending > 0n;
  const part = readsPartOfEntries(answer)
    ? {
        from: (answer.window.from + 1n).toString(),
        to: answer.window.to.toString(),
        total: answer.window.total.toString(),
        size: (answer.window.to - answer.window.from).toString(),
      }
    : null;

  async function claim() {
    const flow = beginFlow();
    setBusy(true);
    setError(null);
    try {
      await preflight();
      await write(flow, 'claimInteractionRewards', []);
      void queryClient.invalidateQueries({ queryKey: ['interactionRewards'] });
    } catch (err) {
      setError(captureTxError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card" style={{ marginBottom: 16 }} data-testid="rewards-card">
      <div className="card-title">
        <Sparkles aria-hidden />
        <h2 style={{ margin: 0 }}>{copy.rewards.title}</h2>
      </div>
      {claimRuns(answer) ? (
        <>
          {paying ? (
            <p>
              {copy.rewards.readyToClaim(formatTokenAmount(snapshot.pending, 18))}{' '}
              {copy.rewards.blurb}
            </p>
          ) : null}
          {/* #1787 — a claim that pays nothing still runs and moves the
              wallet's claim on, the only way a later claim reaches the rest,
              so it is offered and said to be exactly that. */}
          {part ? (
            <p
              className={paying ? 'muted' : undefined}
              style={paying ? { margin: '0 0 12px' } : undefined}
              data-testid={paying ? 'rewards-window' : 'rewards-window-move-on'}
            >
              {paying
                ? copy.rewards.windowPart(part.from, part.to, part.total)
                : copy.rewards.windowMoveOn(part.size, part.from, part.to, part.total)}
            </p>
          ) : paying ? null : (
            <p data-testid="rewards-runs-unpaid">
              {answer.toDay === 0n
                ? copy.rewards.runsUnpaid
                : copy.rewards.runsUnpaidDays(answer.fromDay.toString(), answer.toDay.toString())}
            </p>
          )}
          {error ? (
            <div className="banner banner-danger" role="alert">
              <span className="banner-body">{error}</span>
            </div>
          ) : null}
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || !onSupportedChain || !sanctionsClear}
            onClick={() => void claim()}
          >
            {busy ? <LoaderCircle className="spin" aria-hidden size={18} /> : null}
            {busy ? copy.common.waitingForWallet : paying ? copy.rewards.claim : part ? copy.rewards.claimMoveOn : copy.rewards.claimUnpaid}
          </button>
        </>
      ) : answer.kind === 'waiting' ? (
        <p className="muted" style={{ margin: 0 }} data-testid="rewards-waiting">
          {(answer.why === 'global' ? copy.rewards.waitingFigures : copy.rewards.waitingFunding)(answer.day.toString())}
        </p>
      ) : (
        <p className="muted" style={{ margin: 0 }}>
          {copy.rewards.empty}
        </p>
      )}
      {expiry.data?.soonest ? (
        inFinalNotice(expiry.data.soonest.expiresAt, nowSec) ? (
          <div
            className="banner banner-warn"
            role="status"
            style={{ marginTop: 12 }}
            data-testid="reward-expiry-countdown"
          >
            <span className="banner-body">
              {copy.rewards.expiryFinalNotice(formatDate(expiry.data.soonest.expiresAt))}
            </span>
          </div>
        ) : (
          <p className="muted" style={{ margin: '12px 0 0' }} data-testid="reward-expiry-countdown">
            {copy.rewards.expiryCountdown(formatDate(expiry.data.soonest.expiresAt))}
          </p>
        )
      ) : expiry.isError ? (
        // The scan failed (a transport fault, or an entry it could not read):
        // say so rather than show nothing, which reads as "no deadline" (Codex
        // #2489 r5). A revert is the dark state, not an error.
        <p className="muted" style={{ margin: '12px 0 0' }} data-testid="reward-expiry-unavailable">
          {copy.rewards.expiryUnavailable}
        </p>
      ) : null}
    </section>
  );
}

function ClaimRow({ loan }: { loan: ClaimableLoan }) {
  const isRental = loan.assetType !== AssetType.ERC20;
  // #2662 — a link to the loan page, where the claim is confirmed with the
  // exact figure; the list itself rounds, like every browsing row.
  const payout = useClaimPayoutText(loan, 'rounded');
  const { what, why } = payout;
  const note = payoutNotes(payout, 'context');

  return (
    <Link to={`/positions/${loan.loanId}`} className="item-row">
      <span className="row-main">
        <span className="row-title">{what}</span>
        <br />
        <span className="row-sub">
          {isRental ? copy.claims.row.rental : copy.claims.row.loan} #{loan.loanId} · {why}
        </span>
        {note ? (
          <>
            <br />
            <span className="row-sub">{note}</span>
          </>
        ) : null}
      </span>
      <span className="btn btn-primary btn-sm">{copy.claims.claim}</span>
    </Link>
  );
}

export function Claims() {
  const { isConnected, address, readChain } = useActiveChain();
  const { setOpen } = useWalletModal();
  // On-chain-authoritative (issue #921 item 7 / #958): the hook confirms
  // each candidate loan via `getClaimable`, so a lender's
  // `fallback_pending` loan surfaces without a client-side merge, and a
  // sold/settled position never shows a phantom claim. `undefined` =
  // loading, `null` = unavailable (never a confident partial list).
  const claimables = useMyClaimables();
  const rowsLoading = claimables.isLoading || claimables.data === undefined;
  const rowsUnavailable = claimables.data === null;
  const rows: ClaimableLoan[] =
    rowsLoading || rowsUnavailable ? [] : claimables.data!;

  // Pending interaction rewards still count as "something to claim":
  // with zero loan rows but a pending reward, RewardsCard is showing a
  // real payout, so the "Nothing to claim" empty state would be false.
  // (Free vault VPFI is deliberately NOT counted here: it is surfaced on
  // this page only WITHIN a Claim-All batch of ≥2 payouts — a solo
  // vault balance is withdrawn on /vpfi, so suppressing the empty state
  // for it would leave a dead screen with nothing actionable, Codex
  // #1291 r2.) The hook dedupes with RewardsCard's read (same key).
  const rewards = useInteractionRewards();
  // A set-aside balance shows (and is claimable) only where the combined
  // preview is unavailable — where it does, "Nothing to claim" under it would
  // be false too (Codex #2489 r5). Same key as the card's own read.
  const held = useHeldReward();
  // #1209 — interest earned on positions this wallet sold is listed in its
  // own card, so "Nothing to claim" under it would be false too.
  const sellerClaimsListed = useSellerClaimsListed();
  // #2814 — an extension reserve is the depositor's own money, withdrawable
  // at any time, and listed in its own card.
  const extendReservesListed = useExtendReservesListed();
  // #3744 — offer amounts kept for this wallet's offer tokens.
  const keptAmountsListed = useKeptOfferAmountsListed();
  const hasOtherClaimable =
    // The card's own rule: a claim that runs is offered, whatever it pays.
    claimRuns(rewards.data?.answer ?? null) ||
    (rewards.isError && (held.isError || (held.data ?? 0n) > 0n)) ||
    sellerClaimsListed ||
    extendReservesListed ||
    keptAmountsListed;

  return (
    <div>
      <h1 className="page-title">{copy.claims.title}</h1>
      <p className="page-lede">{copy.claims.lede}</p>

      {!isConnected ? (
        <EmptyState
          icon={Gift}
          title={copy.wallet.connectFirst}
          action={
            <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}>
              {copy.wallet.connect}
            </button>
          }
        />
      ) : (
        <>
          <RewardsCard />
          <SellerClaimsCard />
          <KeptOfferAmountsCard />
          <ExtendReservesCard />
          {/* #1268 / E-10 — one-signature Claim-All over the settled,
              confirmed claimables (+ rewards + free vault VPFI). Only
              once the claimables list is settled, so the batch never
              advertises a partial loan set that's still loading. */}
          {!rowsLoading && !rowsUnavailable ? (
            <ClaimAllCard loans={rows} />
          ) : null}
          {rowsLoading ? (
            <EmptyState icon={LoaderCircle} title={copy.claims.checking} />
          ) : rowsUnavailable ? (
            <UnavailableState body={copy.claims.unavailable} onRetry={() => void claimables.refetch()} />
          ) : rows.length === 0 ? (
            // No loan claims. If a reward / vault-VPFI payout is showing
            // above, the cards already say what's claimable — a "Nothing
            // to claim" panel here would be false (Codex #1291 r1).
            hasOtherClaimable ? null : (
              // UX-023 — say where claims come from and point forward.
              <EmptyState
                icon={Gift}
                title={copy.claims.empty}
                body={copy.claims.emptyBody}
                action={
                  <Link to="/positions" className="btn btn-secondary">
                    {copy.claims.emptyCta}
                  </Link>
                }
              />
            )
          ) : (
            // #1247 PAG-003 — a long-lived wallet's terminal history
            // only ever grows; render it a page at a time.
            <WindowedRowList
              rows={rows}
              resetKey={`${readChain.chainId}|${address?.toLowerCase() ?? ''}`}
              render={(loan) => (
                <ClaimRow key={`${loan.loanId}-${loan.role}`} loan={loan} />
              )}
            />
          )}
        </>
      )}
    </div>
  );
}
