/**
 * #4534 — the shared top-up on a loan's page.
 *
 * Every viewer of an active ERC-20 loan, the lender first, is told from
 * `sharedTopUpCoverOf(loanId)` whether the loan's collateral may move to the
 * borrower's other loans and the lowest health factor it may fall to that way
 * (a waiting change counts, so the level stated is the lowest the loan may
 * reach). The network's switch is stated when it is off; a network whose
 * contracts lack the step says so, and a failed read says it failed, never
 * "off".
 *
 * The borrowing's owner also gets the setting: as stored, in force, waiting
 * their protection delay or ended by a lock, with the keep level they may set
 * (never below the contract's floor) and whether setting it waits the delay.
 * Every refusal is the contract's own, read by simulating the call before the
 * wallet is asked. Turning it off is always offered while something is set,
 * whatever the switch, as the contract allows.
 *
 * `SharedTopUpCoverNote` is the lender statement alone, for the sale screens.
 */
import { useState, type ReactNode } from 'react';
import { usePublicClient } from 'wagmi';
import { useQueryClient } from '@tanstack/react-query';
import { decodeEventLog, type Hex } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { copy } from '../content/copy';
import { useActiveChain } from '../chain/useActiveChain';
import { beginFlow } from '../chainOnly/walletReads';
import { useDiamondWrite } from '../contracts/diamond';
import { captureTxError } from '../lib/errors';
import { formatDateTime, formatExactSpan } from '../lib/format';
import { useProtectedAccount } from '../data/protectedAccount';
import {
  floorInput,
  ownerStatus,
  parseHf,
  setWaits,
  sharedTopUpQueryKey,
  useSharedTopUp,
  type SharedTopUpState,
} from '../data/sharedTopUp';
import { hfText, isLockRefusal } from './RefinanceCarryCard';

/** The lender statement as lines of copy, from one read. */
export function coverLines(state: SharedTopUpState | undefined): string[] {
  const c = copy.sharedTopUp;
  if (!state || state.kind === 'unknown') return [c.coverUnknown];
  if (state.kind === 'unsupported') return [c.unsupported];
  if (state.kind === 'basket') return [];
  if (!state.cover.on) return [c.coverOff];
  const lines = [c.coverOn(state.cover.borrowingId.toString(), hfText(state.cover.keepHf)), c.noTokensMove];
  if (!state.enabled) lines.push(c.coverSwitchOff);
  return lines;
}

/** The lender statement alone, for a sale screen. */
export function SharedTopUpCoverNote({ loanId }: { loanId: number }) {
  const q = useSharedTopUp(loanId, true);
  if ((q.data === undefined && !q.isError) || q.data?.kind === 'basket') return null;
  return (
    <div className="field-hint" data-testid="shared-topup-cover-note">
      {coverLines(q.data).map((l) => (
        <p key={l}>{l}</p>
      ))}
    </div>
  );
}

export function SharedTopUpCard({
  loanId,
  active,
  erc20Pair,
  busy,
  setBusy,
}: {
  loanId: number;
  active: boolean;
  erc20Pair: boolean;
  busy: boolean;
  setBusy: (b: boolean) => void;
}) {
  const c = copy.sharedTopUp;
  const { readChain, walletChain, onSupportedChain, address } = useActiveChain();
  const sameChain = onSupportedChain && walletChain?.chainId === readChain.chainId;
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const { write } = useDiamondWrite();
  const queryClient = useQueryClient();
  const q = useSharedTopUp(loanId, active && erc20Pair);
  const state = q.data;
  const owner = state?.kind === 'ready' ? state.view.owner : undefined;
  const manager = state?.kind === 'ready' ? state.manager : undefined;
  const isOwner = Boolean(address && manager && address.toLowerCase() === manager.toLowerCase());
  const protection = useProtectedAccount(isOwner ? owner : undefined);
  const [keepInput, setKeepInput] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  if (!active || !erc20Pair) return null;
  // The shared top-up is refused on a basket loan's borrowing: nothing to show.
  if ((state === undefined && !q.isError) || state?.kind === 'basket') return null;

  async function send(functionName: 'setSharedTopUp' | 'clearSharedTopUp', args: readonly bigint[]) {
    if (!publicClient || !address || !walletChain) return;
    const flow = beginFlow();
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await publicClient.simulateContract({
        address: walletChain.diamondAddress,
        abi: DIAMOND_ABI_VIEM,
        functionName,
        args: args as unknown as never,
        account: address,
      });
      const { receipt } = await write(flow, functionName, args);
      if (functionName === 'clearSharedTopUp') setDone(c.doneOff);
      else setDone(eventIn(receipt.logs, walletChain.diamondAddress, 'SharedTopUpChangeQueued') ? c.doneQueued : c.doneOn);
      setKeepInput(null);
    } catch (err) {
      setError(isLockRefusal(err) ? captureTxError(err, { message: c.locked, revertName: 'ProtectedVaultLocked' }) : captureTxError(err));
    } finally {
      setBusy(false);
      void queryClient.invalidateQueries({ queryKey: sharedTopUpQueryKey(readChain.chainId, loanId) });
    }
  }

  const statement = (
    <div data-testid="shared-topup-cover">
      {coverLines(state).map((l) => (
        <p key={l}>{l}</p>
      ))}
    </div>
  );

  let ownerBody: ReactNode = null;
  if (state?.kind === 'noBorrowing' && address) {
    ownerBody = <p className="muted">{c.noBorrowing}</p>;
  } else if (state?.kind === 'ready' && !isOwner && address) {
    ownerBody = <p className="muted">{c.notOwner(state.borrowingId.toString())}</p>;
  } else if (state?.kind === 'ready' && isOwner) {
    const status = ownerStatus(state.view, state.nowSec);
    const floor = state.view.keepFloorHf;
    const typed = keepInput ?? floorInput(status.kind === 'on' && status.keepHf > floor ? status.keepHf : floor);
    const keep = parseHf(typed);
    const tooLow = keep !== null && keep < floor;
    const unsupported = protection.data?.supported === false;
    const wait = unsupported
      ? { waits: false, delaySeconds: 0, locked: false }
      : keep === null
        ? null
        : setWaits(protection.data?.record ?? null, state.view.inForce, keep);
    const protectionUnread = !unsupported && (protection.isError || protection.data?.recordFailed === true);
    const needsTopUp = state.topUpTriggerHf === 0n;
    const somethingSet = state.view.live.on || state.view.pendingAt !== 0n;
    const actionsOff = busy || !sameChain || !address;
    const statusLine =
      status.kind === 'off'
        ? c.statusOff
        : status.kind === 'lapsed'
          ? c.statusLapsed
          : status.kind === 'on'
            ? c.statusOn(hfText(status.keepHf))
            : status.current.on
              ? c.statusOn(hfText(status.current.keepHf))
              : c.statusOff;
    ownerBody = (
      <>
        <p>{c.ownerLead(state.borrowingId.toString(), String(state.countedLoans.length))}</p>
        <p data-testid="shared-topup-status">{statusLine}</p>
        {status.kind === 'waiting' ? (
          <p className="field-hint" data-testid="shared-topup-waiting">
            {c.statusWaiting(hfText(status.next), formatDateTime(Number(status.at)))}
          </p>
        ) : null}
        {needsTopUp ? (
          <p className="field-hint">{c.needsTopUp}</p>
        ) : (
          <p className="field-hint">{c.topUpLine(hfText(state.topUpTriggerHf), hfText(state.topUpTargetHf))}</p>
        )}
        {!state.enabled ? (
          <div className="banner banner-warn" role="note">
            <span className="banner-body" data-testid="shared-topup-switch-off">
              {c.switchOff}
            </span>
          </div>
        ) : null}
        {state.enabled && !needsTopUp ? (
          <>
            <label className="field">
              <span className="field-label">{c.keepLabel}</span>
              <input
                className="input"
                inputMode="decimal"
                data-testid="shared-topup-keep"
                value={typed}
                onChange={(e) => setKeepInput(e.target.value)}
              />
            </label>
            <p className="field-hint">
              {keep === null ? c.keepInvalid : tooLow ? c.keepTooLow(hfText(floor)) : c.keepHint(hfText(floor))}
            </p>
            {wait?.locked ? (
              <p className="field-hint">{c.locked}</p>
            ) : wait?.waits ? (
              <p className="field-hint" data-testid="shared-topup-wait">
                {c.willWait(formatExactSpan(wait.delaySeconds))}
              </p>
            ) : protectionUnread ? (
              <p className="field-hint">{c.protectionUnread}</p>
            ) : null}
          </>
        ) : null}
        <div className="cluster" style={{ marginTop: 12 }}>
          {state.enabled && !needsTopUp ? (
            <button
              type="button"
              className="btn btn-primary"
              data-testid="shared-topup-set"
              disabled={actionsOff || keep === null || tooLow || wait?.locked === true}
              onClick={() => keep !== null && void send('setSharedTopUp', [state.borrowingId, keep])}
            >
              {busy ? c.saving : status.kind === 'on' ? c.saveKeep : c.turnOn}
            </button>
          ) : null}
          {somethingSet ? (
            <button
              type="button"
              className="btn btn-secondary"
              data-testid="shared-topup-clear"
              disabled={actionsOff}
              onClick={() => void send('clearSharedTopUp', [state.borrowingId])}
            >
              {busy ? c.turningOff : c.turnOff}
            </button>
          ) : null}
        </div>
        {somethingSet ? <p className="field-hint">{c.turnOffHint}</p> : null}
      </>
    );
  }

  return (
    <section className="card" data-testid="shared-topup" data-shared-state={state?.kind ?? 'unknown'}>
      <h3>{c.title}</h3>
      {statement}
      {ownerBody}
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

/** Whether a receipt carries the named Diamond event. */
function eventIn(
  logs: readonly { address: string; topics: readonly string[]; data: string }[],
  diamond: string,
  name: string,
): boolean {
  return logs.some((log) => {
    if (log.address.toLowerCase() !== diamond.toLowerCase()) return false;
    try {
      const ev = decodeEventLog({ abi: DIAMOND_ABI_VIEM, topics: log.topics as [Hex, ...Hex[]], data: log.data as Hex });
      return ev.eventName === name;
    } catch {
      return false;
    }
  });
}
