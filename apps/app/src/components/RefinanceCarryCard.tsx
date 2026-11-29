/**
 * #4068 — the card on a loan a refinance opened: the standing settings of the
 * borrowing the earlier loan counted in, and the one step that makes them act
 * on this loan, `gather(borrowingId, loanId)`.
 *
 * Before the holder confirms, it lists every setting that will act on the
 * loan, says that adding the loan moves no funds, and, when the owner's
 * protected mode governs and the borrowing carries an exit instruction, that
 * the change waits the protection delay and needs a second step. While the
 * loan is in no borrowing it says plainly that the loan has no standing
 * settings. A waiting change shows when it can complete and offers the
 * completion once due; a lock cancels it, and the card then offers the step
 * again. Every refusal is the contract's own, read by simulating the call
 * first and shown as it comes.
 *
 * Holds no state of its own beyond the action in flight: everything shown is
 * read from the chain (and the indexer for the history), and re-read after
 * each write.
 */
import { useState, type ReactNode } from 'react';
import { usePublicClient } from 'wagmi';
import { useQueryClient } from '@tanstack/react-query';
import { decodeEventLog, type Address, type Hex } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { copy } from '../content/copy';
import { useActiveChain } from '../chain/useActiveChain';
import { useDiamondWrite } from '../contracts/diamond';
import { captureTxError } from '../lib/errors';
import { formatBpsAsPercent, formatDate, formatDateTime, formatExactSpan } from '../lib/format';
import { useProtectedAccount } from '../data/protectedAccount';
import { carryQueryKey, useRefinanceCarry, type CarriedSetting } from '../data/refinanceCarry';

/** A 1e18-scaled health factor as two decimals. */
export function hfText(hf: bigint): string {
  const hundredths = hf / 10n ** 16n;
  return `${hundredths / 100n}.${(hundredths % 100n).toString().padStart(2, '0')}`;
}

/** One setting as a line of copy. */
export function settingLine(s: CarriedSetting): string {
  const c = copy.refinanceCarry;
  switch (s.kind) {
    case 'exit':
      return c.exit;
    case 'topUp':
      return c.topUp(hfText(s.triggerHf), hfText(s.targetHf));
    case 'payInterest':
      return c.payInterest;
    case 'repayAtDue':
      return s.leadSeconds > 0 ? c.repayAtDue(formatExactSpan(s.leadSeconds)) : c.repayOnDue;
    case 'extend': {
      const min = formatBpsAsPercent(s.minRateBps);
      const max = formatBpsAsPercent(s.maxRateBps);
      return s.latestExpiry > 0n ? c.extendBy(min, max, formatDate(Number(s.latestExpiry))) : c.extend(min, max);
    }
  }
}

/** Whether a gather into this borrowing waits a delay, from the owner's
 *  protected record: null while unread. Mirrors `BorrowingFacet.gather`:
 *  protected mode governs (on, or retired by a replacement), a delay is set,
 *  and the borrowing carries an exit instruction. */
export function gatherWaits(
  record: { enabled: boolean; retired: boolean; delaySeconds: number; locked: boolean } | null,
  exit: boolean,
): { waits: boolean; delaySeconds: number; locked: boolean } | null {
  if (record === null) return null;
  const waits = exit && (record.enabled || record.retired) && record.delaySeconds !== 0;
  return { waits, delaySeconds: record.delaySeconds, locked: waits && record.locked };
}

export function RefinanceCarryCard({
  loanId,
  lendingAsset,
  collateralAsset,
  busy,
  setBusy,
}: {
  loanId: number;
  lendingAsset: Address;
  collateralAsset: Address;
  busy: boolean;
  setBusy: (b: boolean) => void;
}) {
  const c = copy.refinanceCarry;
  const { readChain, walletChain, onSupportedChain, address } = useActiveChain();
  const sameChain = onSupportedChain && walletChain?.chainId === readChain.chainId;
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const { write } = useDiamondWrite();
  const queryClient = useQueryClient();
  const carry = useRefinanceCarry(loanId, lendingAsset, collateralAsset, true);
  const state = carry.data;
  const owner = state?.kind === 'ready' ? state.owner : undefined;
  const protection = useProtectedAccount(owner);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  if (!state || state.kind === 'none' || state.kind === 'joined') {
    return done ? (
      <section className="card" data-testid="refi-carry">
        <h3>{c.title}</h3>
        <p role="status">{done}</p>
      </section>
    ) : null;
  }

  async function send(functionName: 'gather' | 'completeGather' | 'cancelGather', args: readonly bigint[]) {
    if (!publicClient || !address || !walletChain) return;
    setBusy(true);
    setError(null);
    try {
      // The contract's own refusal, before the wallet is asked: a setting
      // that cannot act on this loan, a lock, a pause, a full queue.
      await publicClient.simulateContract({
        address: walletChain.diamondAddress,
        abi: DIAMOND_ABI_VIEM,
        functionName,
        args: args as unknown as never,
        account: address,
      });
      const { receipt } = await write(functionName, args);
      if (functionName === 'cancelGather') setDone(c.cancelledNow);
      else setDone(queuedIn(receipt.logs, walletChain.diamondAddress) ? null : c.joinedNow);
    } catch (err) {
      setError(captureTxError(err));
    } finally {
      setBusy(false);
      void queryClient.invalidateQueries({ queryKey: carryQueryKey(readChain.chainId, loanId) });
      void queryClient.invalidateQueries({ queryKey: ['extendReserve'] });
    }
  }

  const actionsOff = busy || !sameChain || !address;

  let body: ReactNode;
  if (state.kind === 'unknown') {
    body = <p className="muted">{c.unknown}</p>;
  } else if (state.kind === 'pairDiffers') {
    body = <p className="muted">{c.pairDiffers(state.oldLoanId.toString(), state.borrowingId.toString())}</p>;
  } else if (state.kind === 'notOwner') {
    body = <p className="muted">{c.notOwner(state.oldLoanId.toString(), state.borrowingId.toString())}</p>;
  } else {
    const list = (
      <>
        <p>{c.listHead}</p>
        <ul data-testid="refi-carry-settings">
          {state.settings.map((s) => (
            <li key={s.kind}>{settingLine(s)}</li>
          ))}
        </ul>
        {state.settings.map((s) =>
          s.kind === 'exit' && s.changeWaitingFrom !== null ? (
            <p key="exitChange" className="field-hint">
              {c.exitChange(formatDateTime(Number(s.changeWaitingFrom)))}
            </p>
          ) : null,
        )}
        <p className="field-hint">{c.reserves}</p>
      </>
    );
    if (state.kind === 'waiting') {
      const due = state.due;
      body = (
        <>
          <p data-testid="refi-carry-waiting">
            {c.waiting(state.borrowingId.toString(), formatDateTime(Number(state.effectiveAt)))}
          </p>
          {list}
          <div className="banner banner-warn" role="note">
            <span className="banner-body">{c.gap}</span>
          </div>
          {!state.tokenUnmoved ? <p className="field-hint">{c.moved}</p> : null}
          <div className="cluster" style={{ marginTop: 12 }}>
            {state.tokenUnmoved ? (
              <button
                type="button"
                className="btn btn-primary"
                data-testid="refi-carry-complete"
                disabled={actionsOff || !due}
                onClick={() => void send('completeGather', [BigInt(loanId)])}
              >
                {busy ? c.completing : due ? c.complete : c.notDue}
              </button>
            ) : null}
            <button
              type="button"
              className="btn btn-secondary"
              data-testid="refi-carry-cancel"
              disabled={actionsOff}
              onClick={() => void send('cancelGather', [BigInt(loanId)])}
            >
              {busy ? c.cancelling : c.cancel}
            </button>
          </div>
        </>
      );
    } else {
      const wait = gatherWaits(protection.data?.record ?? null, state.exit);
      const protectionUnread = state.exit && (protection.isError || protection.data?.recordFailed === true);
      body = (
        <>
          <p>{c.lead(state.oldLoanId.toString(), state.borrowingId.toString())}</p>
          {list}
          {state.countsIn !== 0n ? (
            <p className="field-hint">{c.leaves(state.countsIn.toString())}</p>
          ) : (
            <div className="banner banner-warn" role="note">
              <span className="banner-body" data-testid="refi-carry-gap">
                {c.gap}
              </span>
            </div>
          )}
          {wait?.waits ? (
            <p className="field-hint" data-testid="refi-carry-wait">
              {wait.locked ? c.locked : c.willWait(formatExactSpan(wait.delaySeconds))}
            </p>
          ) : protectionUnread ? (
            <p className="field-hint">{c.protectionUnread}</p>
          ) : null}
          <div className="cluster" style={{ marginTop: 12 }}>
            <button
              type="button"
              className="btn btn-primary"
              data-testid="refi-carry-set"
              disabled={actionsOff || wait?.locked === true || (state.exit && wait === null && !protectionUnread)}
              onClick={() => void send('gather', [state.borrowingId, BigInt(loanId)])}
            >
              {busy ? c.setting : c.setAgain}
            </button>
          </div>
        </>
      );
    }
  }

  return (
    <section className="card" data-testid="refi-carry" data-carry-state={state.kind}>
      <h3>{c.title}</h3>
      {body}
      {done ? (
        <p role="status" style={{ marginTop: 8 }}>
          {done}
        </p>
      ) : null}
      {error ? (
        <div className="banner banner-danger" role="alert" style={{ marginTop: 12 }}>
          <span className="banner-body">{error}</span>
        </div>
      ) : null}
    </section>
  );
}

/** Whether a gather's receipt says it is waiting rather than done. */
function queuedIn(logs: readonly { address: string; topics: readonly Hex[]; data: Hex }[], diamond: string): boolean {
  return logs.some((log) => {
    if (log.address.toLowerCase() !== diamond.toLowerCase()) return false;
    try {
      const ev = decodeEventLog({ abi: DIAMOND_ABI_VIEM, topics: log.topics as [Hex, ...Hex[]], data: log.data });
      return ev.eventName === 'BorrowingGatherQueued';
    } catch {
      return false;
    }
  });
}
