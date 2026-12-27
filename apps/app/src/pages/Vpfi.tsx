/**
 * VPFI fee discounts — optional utility, never a prerequisite
 * (Journey V1).
 *
 * Availability decides the page state FIRST (audit F-20260702-003):
 * if the Diamond has no VPFI token registered on the active chain,
 * the unavailable explanation leads and no deposit controls render.
 *
 * When available and connected, the page shows the tracked vault
 * balance, the ACTIVE (effective) discount vs the balance-implied raw
 * tier — with a plain "warming up" note when they differ, since the
 * fee path applies a minimum-holding gate, a recency-weighted average
 * and a lowest-tier-over-history clamp (three separate checks) —
 * the platform-level consent toggle, and deposit/withdraw with the
 * standard review receipt before signing.
 */
import { useLocation } from 'react-router-dom';
import { useEffect, useMemo, useState } from 'react';
import { CircleCheck, Coins, LoaderCircle } from 'lucide-react';
import { useWalletModal } from '../chain/walletModal';
import { usePublicClient, useWalletClient } from 'wagmi';
import { useQueryClient } from '@tanstack/react-query';
import { encodeFunctionData } from 'viem';
import { getDeployment, isNotInstalled, PLATFORM_TOKEN_AND_TRANSPORT } from '@vaipakam/contracts/deployments';
import { copy } from '../content/copy';
import { ASSET_KIND, ownFundingVerdict } from '../data/protectedAccount';
import { useOwnWithdrawal, withdrawalOutcome, withdrawalPayee, withdrawalSendable } from '../data/ownWithdrawal';
import { withdrawalDoneText, withdrawalReceives, withdrawalRefusalText } from '../lib/withdrawalText';
import { shortAddress } from '../lib/format';
import { useActiveChain } from '../chain/useActiveChain';
import { useLatestAttempt } from '../lib/useLatestAttempt';
import { assertMayOpenLive, assertRecipientNotBarredLive, openingNotice, useSanctionsCheck } from '../data/sanctions';
import { checkOpeningStep } from '../contracts/openingChecks';
import { tierState } from '@vaipakam/lib/tierStanding';
import { tierReasonText } from '../lib/tierReason';
import { assertVpfiTokenLive, useVpfi, useVpfiTierTable, VPFI_DECIMALS } from '../data/vpfi';
import {
  DIAMOND_ABI_VIEM,
  useDiamondWrite,
} from '../contracts/diamond';
import { SimulationPreview } from '../components/SimulationPreview';
import { AmountPrecisionHint } from '../components/AmountPrecisionHint';
import type { TxSimInput } from '../contracts/useTxSimulation';
import { ensureAllowance } from '../contracts/erc20';
import { type ApprovalFlow, withApprovals } from '../contracts/approvalFlow';
import {
  permit2SendFailed,
  usePermit2Signing,
} from '../contracts/usePermit2Signing';
import { permit2RouteOpen } from '../lib/submitProgress';
import {
  exactAmountString,
  exactUnitsOrNull,
  formatBpsAsPercent,
  formatTokenAmount,
  formatTokenAmountExact,
} from '../lib/format';
import { isPositiveDecimal, captureTxError } from '../lib/errors';
import { flowDisabled } from '../lib/killSwitch';
import { ReviewReceipt, type ReceiptData } from '../components/ReviewReceipt';
import { beginFlow } from '../chainOnly/walletReads';

type VaultAction = 'deposit' | 'withdraw';

export function Vpfi() {
  // The section fragment from the router's location: in the chain-only
  // copy the browser's hash is the route itself (#/help#risks), so
  // window.location.hash would name the route, not the section (#4431).
  const { hash: routeHash } = useLocation();
  const {
    readChain,
    address,
    isConnected,
    onSupportedChain,
    walletChain,
  } = useActiveChain();
  const { setOpen } = useWalletModal();
  const vpfi = useVpfi();
  const { write } = useDiamondWrite();
  const permit2 = usePermit2Signing();
  const { data: walletClient } = useWalletClient();
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const queryClient = useQueryClient();

  const tierTable = useVpfiTierTable();
  // Figures only from a read of THIS chain (#2812 r3): while the table is
  // loading or unreadable the page shows none, never a default set.
  const tierRows = tierTable.state === 'live' ? tierTable.rows : [];
  // A deposit is new money into a vault, so it asks the opening screen and
  // is blocked BEFORE the approval tx, like the offer flows. A withdrawal
  // and the discount consent ask only whether the wallet is barred. Held
  // pending while the check loads.
  const sanctions = useSanctionsCheck();
  const sanctionsClear = sanctions.barReady && !sanctions.barred;
  const [action, setAction] = useState<VaultAction>('deposit');
  const depositNotice = action === 'deposit' && address ? openingNotice(sanctions) : null;
  const [amount, setAmount] = useState('');
  const [reviewing, setReviewing] = useState(false);
  // #1037 — which prompt the in-flight action is on (null = idle).
  const [phase, setPhase] = useState<
    null | 'pending' | 'approving' | 'permitting' | 'submitting'
  >(null);
  const busy = phase !== null;
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  // "Added to your wallet" IS A CLAIM ABOUT A SPECIFIC TOKEN IN A SPECIFIC
  // WALLET ON A SPECIFIC CHAIN (#2044 round 2 P2) — so the state carries that
  // identity rather than a bare `true`. Attempt ordering settles which PRESS
  // may report; it cannot notice that the page is now showing a different
  // subject. This page stays mounted across an account switch, a chain
  // switch, and a token-cache refresh, so a bare boolean let an approval for
  // one token label another, and left "Added" standing over a wallet that had
  // never been asked.
  //
  // Keyed, both resolve themselves: a late approval writes the identity its
  // closure captured, which no longer matches the rendered one. No reset
  // effect, and nothing to keep in sync with the list of things that can
  // change underneath a pending prompt.
  const [watchedKey, setWatchedKey] = useState<string | null>(null);
  // See the watch button below: a pending prompt must not report for a
  // newer press or a different snapshot (#2044 round 1 P2).
  const watchAttempt = useLatestAttempt();

  const snapshot = vpfi.data;
  const tierReason = snapshot
    ? tierReasonText(
        tierState({
          consent: snapshot.consent,
          home: snapshot.explain?.canonical ?? null,
          effective: { tier: snapshot.effectiveTier, bps: BigInt(snapshot.effectiveBps) },
          explain: snapshot.explain,
        }),
        (tier) => tierRows[tier - 1]?.discount,
      )
    : null;
  const watchKey =
    address && walletChain && snapshot?.token
      ? `${address.toLowerCase()}:${walletChain.chainId}:${snapshot.token.toLowerCase()}`
      : null;
  const watched = watchedKey !== null && watchedKey === watchKey;

  const amountWei = useMemo(() => {
    if (!isPositiveDecimal(amount)) return null;
    // #2390 — exact: excess precision is refused, never rounded.
    return exactUnitsOrNull(amount, VPFI_DECIMALS);
  }, [amount]);

  // One rule for where this withdrawal goes and whether it can be sent now
  // (`data/ownWithdrawal.ts`), asked about exactly what is typed. Deposits read
  // the same protection answer.
  const { protection, plan, confirm } = useOwnWithdrawal(
    action === 'withdraw' && snapshot?.token && amountWei
      ? { kind: ASSET_KIND.ERC20, asset: snapshot.token, amount: amountWei }
      : null,
  );
  const withdrawRefusal = address ? withdrawalRefusalText(plan) : null;
  const withdrawReady = withdrawalSendable(plan);
  const payee = withdrawalPayee(plan, address);
  // A deposit reads the same funding rule as the depository card: a wallet
  // whose account was moved to a new wallet cannot fund it (the contract
  // refuses), so neither the deposit nor its approval is offered.
  const funding = ownFundingVerdict(protection.data, protection.isError);
  const depositRefusal =
    !address || protection.isLoading
      ? null
      : funding.kind === 'unread'
        ? copy.vpfi.depositProtectionUnknown
        : funding.kind === 'retired'
          ? copy.vpfi.depositRetired(shortAddress(funding.controller))
          : null;
  const depositReady = funding.kind === 'open';

  // A withdrawal above what may leave the vault now reverts. When that
  // figure could not be read there is no maximum to offer or check against,
  // so no withdrawal is offered either.
  const maxWei =
    (action === 'deposit' ? snapshot?.walletBalance : vpfi.isError ? null : snapshot?.withdrawable) ?? null;
  const overMax = amountWei !== null && maxWei !== null && amountWei > maxWei;
  const maxUnread = snapshot !== undefined && maxWei === null;

  const receipt = useMemo((): ReceiptData | null => {
    if (!amountWei || overMax || maxUnread) return null;
    const amtStr = `${formatTokenAmountExact(amountWei, VPFI_DECIMALS)} VPFI`;
    if (action === 'deposit') {
      return {
        youReceive: copy.vpfi.receiptDeposit.youReceive,
        youLock: copy.vpfi.depositYouLock(amtStr),
        youMayOwe: copy.vpfi.nothing,
        youCanLose: copy.vpfi.receiptDeposit.youCanLose,
        fees: copy.vpfi.receiptDeposit.fees,
        whenThisEnds: copy.vpfi.receiptDeposit.whenThisEnds,
      };
    }
    if (!withdrawReady) return null;
    return {
      youReceive: withdrawalReceives(plan, amtStr),
      youLock: copy.vpfi.nothing,
      youMayOwe: copy.vpfi.nothing,
      youCanLose: `${copy.vpfi.receiptWithdraw.youCanLoseLead} ${copy.vpfi.withdrawWarning}`,
      fees: copy.vpfi.receiptWithdraw.fees,
      whenThisEnds: copy.vpfi.receiptWithdraw.whenThisEnds,
    };
  }, [action, amountWei, overMax, maxUnread, withdrawReady, plan]);

  // #1028 item 2 — advisory pre-sign dry run of the exact vault
  // action calldata. Deposits approve first, so the zero-allowance
  // revert at preview time is the expected benign case.
  const simTx = useMemo((): TxSimInput | null => {
    if (!walletChain || !amountWei || overMax || maxUnread || (action !== 'deposit' && !payee)) return null;
    return {
      to: walletChain.diamondAddress,
      data: encodeFunctionData({
        abi: DIAMOND_ABI_VIEM,
        functionName:
          action === 'deposit' ? 'depositVPFIToVault' : 'withdrawVPFIFromVault',
        args: action === 'deposit' ? [amountWei] : [amountWei, payee, amountWei],
      }),
      value: 0n,
      allowAllowanceRevert: action === 'deposit',
    };
  }, [walletChain, action, amountWei, overMax, maxUnread, payee]);

  function refresh() {
    void queryClient.invalidateQueries({ queryKey: ['vpfi'] });
    // A withdrawal can take a place in the queue and use the limit's room.
    void queryClient.invalidateQueries({ queryKey: ['protectedAccount'] });
    void queryClient.invalidateQueries({ queryKey: ['withdrawLimit'] });
  }

  async function runVaultAction() {
    await withApprovals({ setError, setBusy: (on) => setPhase(on ? 'pending' : null) }, runVaultActionSteps);
  }

  async function runVaultActionSteps(flow: ApprovalFlow) {
    // #1028 — kill switch: deposits only (opening exposure). The
    // withdraw path is a close-out and is structurally unkillable.
    if (action === 'deposit' && flowDisabled('vpfi-deposit')) {
      setError(copy.killSwitch.disabled);
      return;
    }
    if (!amountWei || !address || !walletChain || !walletClient || !publicClient || !snapshot?.token)
      return;
    setPhase('pending');
    setError(null);
    try {
      // The page gates on a CACHED read — re-screen live before any
      // approval/write, by the rule the contract asks of each action.
      await (action === 'deposit' ? assertMayOpenLive : assertRecipientNotBarredLive)(
        publicClient,
        walletChain.diamondAddress,
        address,
      );
      // Both actions move the token the network names NOW; the reviewed one
      // is asked for again, so a change never mines a useless approval or
      // moves a token the user did not review.
      try {
        await assertVpfiTokenLive(publicClient, walletChain.diamondAddress, snapshot.token);
      } catch (err) {
        refresh();
        throw err;
      }
      if (action === 'deposit') {
        // The Max/over-max gates use the CACHED snapshot balance —
        // re-read live so funds moved after review fail before the
        // approval can mine.
        await checkOpeningStep(flow, {
          publicClient,
          diamondAddress: walletChain.diamondAddress,
          wallet: address,
          assets: [],
          pulls: [{ token: snapshot.token, amount: amountWei, symbol: 'VPFI' }],
        });
        // Permit2 first (#1038): one gasless signature instead of the
        // approval transaction — only when an approval would be
        // needed at all AND the wallet holds a standing VPFI→Permit2
        // approval covering the amount (SignatureTransfer pulls AS
        // the Permit2 contract; without that approval the WithPermit
        // call categorically reverts).
        let deposited = false;
        if (permit2.canSign) {
          const viaPermit2 = await permit2RouteOpen({
            publicClient,
            token: snapshot.token,
            owner: address,
            spender: walletChain.diamondAddress,
            permit2: permit2.permit2Address,
            amount: amountWei,
          });
          if (viaPermit2) {
            // Phase 1 — the permit signature: any failure is
            // pre-transaction, fall to classic unconditionally.
            setPhase('permitting');
            let signed: Awaited<ReturnType<typeof permit2.sign>> | null = null;
            try {
              signed = await permit2.sign(flow, {
                token: snapshot.token,
                amount: amountWei,
                spender: walletChain.diamondAddress,
              });
            } catch {
              signed = null;
            }
            if (signed) {
              // Phase 2 — the transaction: NO classic fallback from
              // here — ambiguous errors may ride a tx that still
              // mines (double execution), and definitive reverts
              // would doom the classic retry too, after minting a
              // fresh approval for nothing. Errors surface after
              // tripping the session breaker, so a manual retry
              // routes classic.
              setPhase('submitting');
              try {
                await write(flow, 'depositVPFIToVaultWithPermit', [
                  amountWei,
                  signed.permit,
                  signed.signature,
                ]);
                deposited = true;
              } catch (permitErr) {
                permit2SendFailed(flow, permitErr);
                throw permitErr;
              }
            }
          }
        }
        if (!deposited) {
          // #4242 — no Terms check before the approval: PLT-071 never asks
          // for the Terms on a deposit, and the write gate lists both VPFI
          // deposits as exits.
          await ensureAllowance({ flow,
            onPrompt: () => setPhase('approving'),
            publicClient,
            walletClient,
            token: snapshot.token,
            owner: address,
            spender: walletChain.diamondAddress,
            amount: amountWei,
          });
          setPhase('submitting');
          await write(flow, 'depositVPFIToVault', [amountWei]);
        }
        setDone(copy.vpfi.depositDone);
      } else {
        setPhase('submitting');
        const sent = await confirm();
        const recipient = withdrawalPayee(sent, address);
        if (recipient === null) throw new Error(copy.withdrawal.changed);
        // VPFI arrives in full, so the least that has to arrive is all of it.
        const { receipt: txReceipt } = await write(flow, 'withdrawVPFIFromVault', [amountWei, recipient, amountWei]);
        // The receipt says what happened; the wallet is never assumed paid.
        setDone(withdrawalDoneText(withdrawalOutcome(txReceipt.logs, address, address, sent)));
      }
      setAmount('');
      setReviewing(false);
      refresh();
    } catch (err) {
      setError(captureTxError(err));
    } finally {
      setPhase(null);
    }
  }

  async function toggleConsent() {
    const flow = beginFlow();
    if (!snapshot) return;
    setPhase('pending');
    setError(null);
    try {
      // Tier-1 write — re-screen live (the page gate is a cached read;
      // the setter itself doesn't re-read sanctions).
      if (address && walletChain && publicClient) {
        await assertRecipientNotBarredLive(
          publicClient,
          walletChain.diamondAddress,
          address,
        );
      }
      const turningOff = snapshot.consent;
      const next = !snapshot.consent;
      await write(flow, 'setVPFIDiscountConsent', [next]);
      // Read-after-write honesty: the tx is MINED, so `next` IS the
      // chain state — but public testnet RPCs can serve pre-tx state
      // for several seconds, and an immediate invalidate would refetch
      // the OLD consent and leave the checkbox visually unchanged
      // (looking like the click did nothing, inviting a second tx).
      // Patch the cache with the mined value; the periodic refetch
      // reconciles once the RPC catches up.
      queryClient.setQueryData(
        ['vpfi', readChain.chainId, address?.toLowerCase()],
        (old: typeof snapshot | undefined) =>
          old ? { ...old, consent: next } : old,
      );
      if (turningOff) {
        // Per VPFIDiscountFacet: consent-off is only PUSHED to
        // mirror-chain tier caches by a following pokeMyTier() —
        // without it, mirrors can keep applying discounts the user
        // just opted out of. Best-effort: the opt-out itself already
        // succeeded, and any later balance mutation also pushes.
        try {
          await write(flow, 'pokeMyTier', []);
        } catch {
          setError(copy.vpfi.optOutSyncFailed);
        }
      }
      // Deliberately NO immediate invalidate here: it would refetch
      // through the (possibly lagging) RPC and could overwrite the
      // patched consent with pre-tx state. The 30s interval and the
      // per-block live sync reconcile shortly, when the RPC is caught
      // up. (Vault deposits/withdrawals keep the immediate refresh —
      // their figures come with a done-banner, so a briefly-stale
      // balance doesn't read as "the click did nothing".)
    } catch (err) {
      setError(captureTxError(err));
    } finally {
      setPhase(null);
    }
  }

  const education = (
    <section className="card">
      <h3>{copy.vpfi.educationTitle}</h3>
      <p>{copy.vpfi.educationBody}</p>
      {tierTable.state === 'live' ? (
        <>
          <dl className="receipt" style={{ margin: 0 }}>
            {tierTable.rows.map((t) => (
              <div key={t.held} className="receipt-row">
                <dt>{t.held}</dt>
                <dd>{t.discount} {copy.vpfi.offFeesSuffix}</dd>
              </div>
            ))}
          </dl>
          {/* UX-035 — the below-first-threshold band was unaddressed; state
              it so a small holder isn't left guessing. */}
          <p className="field-hint" style={{ marginTop: 6 }}>
            {copy.vpfi.belowMinNote(tierTable.floorLabel)}
          </p>
        </>
      ) : (
        <p className="field-hint" role="status" style={{ margin: 0 }}>
          {tierTable.state === 'loading' ? copy.chrome.loading : copy.vpfi.tierTableUnknown}
        </p>
      )}
      <p className="muted" style={{ marginTop: 12 }}>
        {copy.vpfi.noGasDiscount} {copy.vpfi.withdrawWarning} {copy.vpfi.noSellNote}
      </p>
    </section>
  );

  // RE-SCROLL WHEN THE TARGET FINALLY EXISTS (review round 3 P2).
  //
  // A cold `/vpfi#deposit` load renders the availability-loading branch
  // below FIRST, and that branch has no `deposit` element. The browser
  // resolves a fragment once, at load, against a document that does not
  // yet contain it — and React Router does not replay fragment scrolling
  // when a matching element appears later. So the newly repointed
  // marketing CTA could still drop visitors at the top of a long
  // educational page, which is the exact regression the anchor was added
  // to prevent: the id existing is necessary and not sufficient.
  //
  // Runs after the async read settles, when whichever branch owns the id
  // has mounted. `getElementById`, not `querySelector`, because the
  // fragment is user-controlled and an invalid selector would throw
  // during mount — the same reasoning as `/help`, whose effect this
  // mirrors.
  useEffect(() => {
    if (vpfi.isLoading) return;
    const hash = routeHash;
    if (!hash) return;
    let id = hash.slice(1);
    try {
      id = decodeURIComponent(id);
    } catch {
      /* malformed escape — fall back to the raw fragment */
    }
    // One frame, so the branch that owns the id is painted before the
    // scroll is asked for.
    const raf = requestAnimationFrame(() => {
      document.getElementById(id)?.scrollIntoView();
    });
    return () => cancelAnimationFrame(raf);
  }, [vpfi.isLoading, isConnected, routeHash]);

  // ---- Page states -------------------------------------------------
  // #3824 — the chain's own "not installed" declaration, written by the
  // deploy from the launch list and proved on the chain then (the daily
  // launch check compares it again). It is a positive statement, so it may
  // say "not installed" without waiting for the live read, and a failed read
  // does not turn it into "couldn't check". A chain that shows the token
  // anyway (a registered snapshot) still gets the full page: the chain wins.
  const declaredNotInstalled = isNotInstalled(getDeployment(readChain.chainId), PLATFORM_TOKEN_AND_TRANSPORT);

  if (vpfi.isLoading && !declaredNotInstalled) {
    return (
      <div>
        <h1 className="page-title">{copy.vpfi.title}</h1>
        <p className="page-lede">{copy.vpfi.optional}</p>
        <p className="muted">
          <LoaderCircle className="spin" aria-hidden size={16} />{' '}
          {copy.vpfi.checkingAvailability(readChain.name)}
        </p>
      </div>
    );
  }

  if (!snapshot?.registered) {
    // Honesty rule: "not installed" only when the chain POSITIVELY said
    // so (its live read, or its proved declaration); a failed read with no
    // declaration gets a couldn't-check state.
    if (vpfi.isError && !declaredNotInstalled) {
      return (
        <div className="stack">
          <div>
            <h1 className="page-title">{copy.vpfi.title}</h1>
            <p className="page-lede">{copy.vpfi.optional}</p>
          </div>
          <div className="banner banner-info">
            <Coins aria-hidden />
            <div className="banner-body">{copy.vpfi.availabilityCheckFailed(readChain.name)}</div>
          </div>
        </div>
      );
    }
    // The platform token arrives with the rewards phase, installed on
    // every network together (owner decision 2026-11-20). Until then no
    // network has it, the fee path gives no hold discount to any wallet,
    // and every fee is charged at its full rate. The page says exactly
    // that and shows no tier, no discount explainer and no switch to
    // another network: no other network has a discount to offer either.
    return (
      <div className="stack">
        <div>
          <h1 className="page-title">{copy.vpfi.title}</h1>
        </div>
        <div className="banner banner-info">
          <Coins aria-hidden />
          <div className="banner-body">{copy.vpfi.notInstalled(readChain.name)}</div>
        </div>
      </div>
    );
  }

  return (
    <div className="stack">
      <div>
        <h1 className="page-title">{copy.vpfi.title}</h1>
        <p className="page-lede">{copy.vpfi.optional}</p>
      </div>

      {!isConnected ? (
        // THE SAME DEEP-LINK TARGET, in the disconnected state.
        //
        // The marketing CTA links to `/vpfi#deposit`, and most arrivals
        // from it have no wallet — so if this id existed only on the
        // deposit card below, the fragment would resolve to nothing for
        // the majority of the people it was built for, silently leaving
        // them at the top of an educational page. That is precisely the
        // regression the cutover note warned about, reintroduced by
        // anchoring only the connected branch.
        //
        // The two branches are mutually exclusive, so exactly one
        // element carries the id at a time and the document stays valid.
        // For a disconnected visitor the connect prompt IS the first
        // actionable step toward depositing, so it is the honest target.
        <div className="card" id="deposit" style={{ textAlign: 'center' }}>
          <p className="muted">{copy.wallet.connectFirst}</p>
          <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}>
            {copy.wallet.connect}
          </button>
        </div>
      ) : (
        <>
          <section className="card">
            <div className="card-title">
              <Coins aria-hidden />
              <h2 style={{ margin: 0 }}>{copy.vpfi.statusTitle}</h2>
            </div>
            <dl className="receipt" style={{ margin: 0 }}>
              <div className="receipt-row">
                <dt>{copy.vpfi.inYourVault}</dt>
                <dd>{formatTokenAmount(snapshot.vaultBalance, VPFI_DECIMALS)} VPFI</dd>
              </div>
              {/* UX-029 — surface the WALLET balance too: the fine print
                  elsewhere showed VPFI in the wallet while this card read
                  "0 / no discount", which looks contradictory. Only a
                  VAULTED balance earns a discount, so nudge a wallet-only
                  holder to deposit. */}
              <div className="receipt-row">
                <dt>{copy.vpfi.inYourWallet}</dt>
                <dd>
                  {formatTokenAmount(snapshot.walletBalance, VPFI_DECIMALS)} VPFI
                  {snapshot.walletBalance > 0n && snapshot.vaultBalance === 0n
                    ? copy.vpfi.depositToActivate
                    : ''}
                </dd>
              </div>
              <div className="receipt-row">
                <dt>{copy.vpfi.activeDiscount}</dt>
                <dd>
                  {snapshot.consent && snapshot.effectiveBps > 0
                    ? `${formatBpsAsPercent(snapshot.effectiveBps)} ${copy.vpfi.offFeesSuffix}`
                    : copy.vpfi.noneRightNow}
                </dd>
              </div>
              {tierReason ? (
                <div className="receipt-row" data-testid="vpfi-tier-reason">
                  <dt>{copy.vpfi.tierWhy}</dt>
                  <dd>{tierReason}</dd>
                </div>
              ) : null}
              {snapshot.explain?.canonical && snapshot.explain.counted !== snapshot.vaultBalance ? (
                <div className="receipt-row">
                  <dt>{copy.vpfi.countedForDiscount}</dt>
                  <dd>{formatTokenAmount(snapshot.explain.counted, VPFI_DECIMALS)} VPFI</dd>
                </div>
              ) : null}
              <div className="receipt-row">
                <dt>{copy.vpfi.withdrawableNow}</dt>
                <dd>
                  {vpfi.isError || snapshot.withdrawable === null
                    ? copy.vpfi.notRead
                    : `${formatTokenAmount(snapshot.withdrawable, VPFI_DECIMALS)} VPFI`}
                </dd>
              </div>
            </dl>
            {/* wallet_watchAsset — offered only once the user actually
                HOLDS VPFI somewhere (wallet or vault); before that the
                button would just add a zero-balance line to MetaMask.
                Rejecting the wallet prompt is not an error. */}
            {snapshot.token &&
            walletClient &&
            (snapshot.walletBalance > 0n || snapshot.vaultBalance > 0n) ? (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                style={{ marginTop: 12 }}
                onClick={() => {
                  // ORDERED (#2044 round 1 P2). Same stale-answer shape as
                  // the faucet's watch button: two presses leave two prompts
                  // outstanding, and an older approval landing after a newer
                  // refusal reports success for the one that was refused.
                  //
                  // ORDERING IS ONLY HALF OF IT (round 2 P2). It ranks presses
                  // against each other and cannot see that the SUBJECT moved —
                  // a token, chain or account change while a prompt is open
                  // leaves the older attempt legitimately current. That half is
                  // handled by `watchedKey` above, which makes the answer say
                  // what it is about.
                  //
                  // This site was MISSED by the sweep that produced #2044 —
                  // that sweep covered the files #2043 touched, and this one
                  // was not among them. Recorded because the PR then
                  // generalised to "the last instance in the app", which was
                  // a claim the sweep could not support.
                  //
                  // The silent catch stays, for the reason given at the
                  // faucet's copy: the common rejection is the user declining
                  // the prompt, and this call cannot tell that from a real
                  // failure.
                  const attempt = watchAttempt.begin();
                  // Captured, not read at settlement: this is the identity the
                  // prompt is ABOUT, and the render compares it against the
                  // one on screen (#2044 round 2 P2).
                  const forKey = watchKey;
                  void walletClient
                    .watchAsset({
                      type: 'ERC20',
                      options: {
                        address: snapshot.token!,
                        symbol: 'VPFI',
                        decimals: VPFI_DECIMALS,
                      },
                    })
                    .then((added) => {
                      // `watchAsset` RESOLVES WITH A BOOLEAN (#2044 round 3
                      // P2) — viem types it `Promise<WatchAssetReturnType>`
                      // where that is `boolean`, "indicating if the token was
                      // successfully added". Not every wallet signals a
                      // decline by rejecting; some resolve `false`. Treating
                      // the resolution alone as success reported "Added to
                      // your wallet" over a wallet that had declined — a
                      // false success, which is the one outcome this whole
                      // line of work exists to remove.
                      if (added && attempt.isCurrent()) setWatchedKey(forKey);
                    })
                    .catch(() => {});
                }}
              >
                {watched ? copy.vpfi.addedToWallet : copy.vpfi.addToWallet}
              </button>
            ) : null}
            {/* UX-029 — the one switch that matters is a full-width
                toggle row, not an 18px checkbox lost below a button. */}
            <label className="toggle-row" style={{ marginTop: 16 }}>
              <span className="toggle-row-main">
                <span className="toggle-row-title">
                  {copy.vpfi.consentToggle}
                </span>
                <span className="toggle-row-sub">
                  {copy.vpfi.consentToggleSub}
                </span>
              </span>
              <input
                type="checkbox"
                className="toggle-input"
                checked={snapshot.consent}
                disabled={busy || !onSupportedChain || !sanctionsClear}
                onChange={() => void toggleConsent()}
                aria-label={copy.vpfi.consentToggle}
              />
            </label>
            {!onSupportedChain ? (
              <p className="field-hint" style={{ color: 'var(--warn)', marginTop: 6 }}>
                {copy.vpfi.switchToChange}
              </p>
            ) : null}
          </section>

          {/*
            THE DEEP-LINK TARGET (#1854 cutover step 7).

            The marketing site's VPFI CTA promises a landing position, not
            just a page: on the retired app it linked to
            `/vpfi-vault#step-2`, where `step-2` was the id on the first
            ACTIONABLE deposit card. The name is a legacy artifact — that
            card rendered as "Step 1" in the UI — so this uses `deposit`,
            which says what it is.

            Load-bearing: `appUrl`'s `vpfiVault` destination carries this
            fragment, so removing the id silently drops CTA arrivals at
            the top of an educational page instead of the control they
            came for. That regression is invisible to a route test, which
            is why it is called out here rather than left to a reviewer.
          */}
          <section className="card" id="deposit">
            <div className="segmented" role="radiogroup" aria-label={copy.vpfi.vaultActionLabel}>
              {(['deposit', 'withdraw'] as const).map((a) => (
                <button
                  key={a}
                  type="button"
                  role="radio"
                  aria-checked={action === a}
                  className={action === a ? 'active' : ''}
                  onClick={() => {
                    setAction(a);
                    setReviewing(false);
                    setError(null);
                    setDone(null);
                  }}
                >
                  {a === 'deposit' ? copy.vpfi.deposit : copy.vpfi.withdraw}
                </button>
              ))}
            </div>

            <div className="field" style={{ marginTop: 16 }}>
              <label htmlFor="vpfi-amount">
                {action === 'deposit'
                  ? copy.vpfi.amountLabelDeposit
                  : copy.vpfi.amountLabelWithdraw}
              </label>
              <div className="cluster">
                <input
                  id="vpfi-amount"
                  className={`input ${overMax ? 'input-invalid' : ''}`}
                  style={{ flex: 1 }}
                  inputMode="decimal"
                  placeholder="0.0"
                  value={amount}
                  onChange={(e) => {
                    setAmount(e.target.value.trim());
                    setReviewing(false);
                  }}
                />
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={maxWei === null}
                  onClick={() => {
                    if (maxWei === null) return;
                    setAmount(exactAmountString(maxWei, VPFI_DECIMALS));
                    setReviewing(false);
                  }}
                >
                  {copy.vpfi.max}
                </button>
              </div>
              <span className="field-hint">
                {action === 'deposit'
                  ? copy.vpfi.walletBalanceHint(
                      formatTokenAmount(snapshot.walletBalance, VPFI_DECIMALS),
                    )
                  : withdrawRefusal
                    ? // "Now" is said only while the withdrawal itself can go ahead.
                      ''
                    : maxWei === null
                      ? copy.vpfi.withdrawableUnread
                      : copy.vpfi.withdrawableHint(
                          formatTokenAmount(maxWei, VPFI_DECIMALS),
                        formatTokenAmount(snapshot.vaultBalance, VPFI_DECIMALS),
                      )}
                {overMax ? copy.vpfi.overMaxHint : ''}
              </span>
              <AmountPrecisionHint
                value={amount}
                decimals={VPFI_DECIMALS}
                symbol="VPFI"
              />
            </div>

            {action === 'withdraw' && withdrawRefusal ? (
              <p className="muted" role="status">{withdrawRefusal}</p>
            ) : null}
            {action === 'deposit' && depositRefusal ? (
              <p className="muted" role="status">{depositRefusal}</p>
            ) : null}

            {reviewing && receipt ? (
              <div style={{ marginTop: 8 }}>
                <ReviewReceipt data={receipt} />
                <SimulationPreview tx={simTx} />
              </div>
            ) : null}

            {action === 'deposit' && flowDisabled('vpfi-deposit') ? (
              <div className="banner banner-warn" role="alert" style={{ marginTop: 16 }}>
                <span className="banner-body">{copy.killSwitch.disabled}</span>
              </div>
            ) : null}

            {done ? (
              <div className="banner banner-info" role="status" style={{ marginTop: 16 }}>
                <CircleCheck aria-hidden />
                <span className="banner-body">{done}</span>
              </div>
            ) : null}
            {error ? (
              <div className="banner banner-danger" role="alert" style={{ marginTop: 16 }}>
                <span className="banner-body">{error}</span>
              </div>
            ) : null}

            {!reviewing ? (
              <button
                type="button"
                className="btn btn-primary btn-block"
                style={{ marginTop: 8 }}
                disabled={!amountWei || overMax || maxUnread || (action === 'withdraw' && !withdrawReady) ||
                  (action === 'deposit' && !depositReady)}
                onClick={() => {
                  setDone(null);
                  setReviewing(true);
                }}
              >
                {action === 'deposit' ? copy.vpfi.reviewDeposit : copy.vpfi.reviewWithdraw}
              </button>
            ) : (
              <>
              {depositNotice !== null ? (
                <p className="muted" role="status">
                  {depositNotice}
                </p>
              ) : null}
              <button
                type="button"
                className="btn btn-primary btn-block"
                style={{ marginTop: 16 }}
                disabled={
                  busy ||
                  !onSupportedChain ||
                  !(action === 'deposit' ? sanctions.openingReady && sanctions.opening === 'clean' : sanctionsClear) ||
                  (action === 'deposit' && flowDisabled('vpfi-deposit')) ||
                  // clients hydrate async after connect — without this
                  // the click lands in runVaultAction's early return
                  // and silently does nothing.
                  !walletClient ||
                  !publicClient ||
                  !amountWei ||
                  overMax ||
                  (action === 'withdraw' && !withdrawReady) ||
                  (action === 'deposit' && !depositReady)
                }
                onClick={() => void runVaultAction()}
              >
                {busy ? <LoaderCircle className="spin" aria-hidden size={18} /> : null}
                {phase !== null
                  ? phase === 'approving'
                    ? copy.vpfi.phaseApproving
                    : phase === 'permitting'
                      ? copy.vpfi.phasePermitting
                      : phase === 'submitting'
                        ? copy.vpfi.phaseSubmitting
                        : copy.vpfi.phaseWaiting
                  : action === 'deposit'
                    ? copy.vpfi.depositCta
                    : copy.vpfi.withdrawCta}
              </button>
              </>
            )}
          </section>
        </>
      )}

      {education}
    </div>
  );
}
