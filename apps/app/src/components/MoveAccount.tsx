/**
 * Moving an account to a new wallet, on the page that recovers an account:
 * the dates before anybody signs, and after the move the steps that bring the
 * account's positions to the new wallet, one at a time.
 */
import { Link } from 'react-router-dom';
import { VAULT_CHANGE, VAULT_SETTING } from '@vaipakam/lib/protectedAccountView';
import { copy } from '../content/copy';
import { useActiveChain } from '../chain/useActiveChain';
import { POSITION_NFT_ABI } from '../contracts/positionNft';
import {
  MAX_POSITIONS_PER_MOVE,
  movePlan,
  positionStage,
  useAccountPositions,
  useMoveState,
  type MovablePosition,
} from '../data/accountMove';
import { isManager, isSignerOf, replacementStage, type ProtectedAccountSnapshot } from '../data/protectedAccount';
import { useProtectionWrites, useRunner } from '../data/protectionWrites';
import { formatDateTime, formatExactSpan, shortAddress } from '../lib/format';
import { Feedback, ReplacementCard } from './AccountSteps';
import { UnavailableState } from './EmptyState';

type Address = `0x${string}`;
const ZERO = '0x0000000000000000000000000000000000000000';
const when = (at: bigint) => formatDateTime(Number(at));

/** Before the move: who signs, the dates, and the proposal itself. */
export function MoveAccountCard({
  account,
  snap,
  now,
}: {
  account: Address;
  snap: ProtectedAccountSnapshot;
  now: bigint;
}) {
  const c = copy.recoverAccount;
  const { protect } = useProtectionWrites(snap.vault);
  const { busy, error, done, run } = useRunner();
  const move = useMoveState(snap.vault);
  const record = snap.record!;
  const waits = move.isError ? undefined : move.data;
  // A proposal that could not be read may have dates of its own.
  const repl = snap.replacement;
  const plan =
    waits && repl
      ? movePlan(now, waits.signersWait, record.delaySeconds, { repl, stage: replacementStage(repl, record, account, snap.signers, now) })
      : null;
  return (
    <ReplacementCard
      account={account}
      snap={snap}
      now={now}
      busy={busy}
      act={(fn, args = []) => run((flow) => protect(flow, fn, args))}
    >
      <p>{c.moveBody}</p>
      <dl className="receipt" style={{ margin: 0 }}>
        <div className="receipt-row">
          <dt>{c.signsLabel}</dt>
          <dd>{c.moveSigns}</dd>
        </div>
        <div className="receipt-row">
          <dt>{c.moneyLabel}</dt>
          <dd>{c.moneyNone}</dd>
        </div>
      </dl>
      {plan ? (
        <div data-testid="move-plan">
          <p>{c.planIntro}</p>
          <ul>
            <li>{c.planComplete(when(plan.complete))}</li>
            <li>{c.planSettled(when(plan.settled))}</li>
            <li>{c.planPositions(when(plan.positions))}</li>
            {record.locked ? <li>{c.planUnlock(when(plan.positionsAfterUnlock))}</li> : null}
          </ul>
          <p className="muted">{c.planLapse}</p>
        </div>
      ) : move.isError || repl === null ? (
        <p className="muted">{c.planUnread}</p>
      ) : null}
      <p>{c.moveLoansDue}</p>
      {waits?.paused ? <p className="banner banner-warn">{c.movePaused}</p> : null}
      <Feedback error={error} done={done} />
    </ReplacementCard>
  );
}

function positionName(r: MovablePosition): string {
  const c = copy.recoverAccount;
  if (r.loanId) return r.isLender ? c.positionLent(r.loanId) : c.positionBorrowed(r.loanId);
  return r.offerId ? c.positionOffer(r.offerId) : c.positionToken(r.tokenId);
}

/** After the move: the account's positions, one step at a time. */
export function MovedAccountCard({
  account,
  snap,
  now,
}: {
  account: Address;
  snap: ProtectedAccountSnapshot;
  now: bigint;
}) {
  const c = copy.recoverAccount;
  const { address, walletChain } = useActiveChain();
  const { protect, write } = useProtectionWrites(snap.vault);
  const { busy, error, done, run } = useRunner();
  const move = useMoveState(snap.vault);
  const record = snap.record!;
  const state = move.isError ? undefined : move.data;
  const stage = state && snap.recovery ? positionStage(record, snap.waiting, snap.recovery.recovered, state, now) : null;
  const positions = useAccountPositions(account, stage === 'open');
  const newWallet = isManager(account, record, address);
  const mayCancel = newWallet || isSignerOf(snap, address);
  const span = formatExactSpan(record.delaySeconds);
  const paused = state?.paused === true;
  const rows = positions.isError ? [] : (positions.data?.rows ?? []);
  const batch = rows.filter((r) => r.refused === null).slice(0, MAX_POSITIONS_PER_MOVE);

  const line = (): string => {
    switch (stage) {
      case 'stay':
        return c.posStay;
      case 'settling':
        return c.posSettling(when(record.cooldownUntil));
      case 'locked':
        return c.posLocked(span);
      case 'unlocking':
        return c.posUnlocking(when(snap.waiting!.unlock!.readyAt));
      case 'unlockDue':
        return c.posUnlockDue(when(snap.waiting!.unlock!.lapsesAt));
      case 'ask':
        return c.posAsk(span);
      case 'lapsed':
        return c.posLapsed(span);
      case 'waiting':
        return c.posWaiting(when(state!.readyAt));
      case 'open':
        return c.posOpen(record.controller, when(state!.readyAt + BigInt(record.delaySeconds)));
      case null:
        return c.posUnread;
    }
  };

  return (
    <section className="card" data-testid="moved-account">
      <h2 className="card-title">{c.movedTitle}</h2>
      <div className="stack">
        <p style={{ overflowWrap: 'anywhere' }}>{c.movedBody(record.controller)}</p>
        {newWallet ? (
          <p>
            <Link to="/vault/protection">{c.movedFree}</Link>
          </p>
        ) : null}
        {newWallet ? (
          <p>
            <Link to="/positions">{c.movedLoans}</Link>
          </p>
        ) : null}
        <h3>{c.posTitle}</h3>
        {move.isLoading ? <p className="muted">{copy.protection.loading}</p> : <p role="status">{line()}</p>}
        {stage === 'ask' || stage === 'lapsed' || stage === 'waiting' || stage === 'open' ? <p>{c.posLeave}</p> : null}
        {stage !== null && stage !== 'stay' ? <p>{c.moveLoansDue}</p> : null}
        {(stage === 'locked' || stage === 'unlockDue' || stage === 'ask' || stage === 'lapsed') && !newWallet ? (
          <p className="muted" style={{ overflowWrap: 'anywhere' }}>
            {c.posNewWalletOnly(record.controller)}
          </p>
        ) : null}
        {stage === 'locked' && newWallet ? (
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => run((flow) => protect(flow, 'requestUnlock'))}>
            {copy.protection.requestUnlock}
          </button>
        ) : null}
        {stage === 'unlockDue' && newWallet ? (
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => run((flow) => protect(flow, 'applyChange', [VAULT_CHANGE.unlock, ZERO]))}
          >
            {copy.protection.nftExecuteUnlock}
          </button>
        ) : null}
        {(stage === 'unlocking' || stage === 'unlockDue') && mayCancel ? (
          <button
            type="button"
            className="btn btn-secondary"
            disabled={busy}
            onClick={() => run((flow) => protect(flow, 'cancelSetting', [VAULT_SETTING.unlock]))}
          >
            {c.unlockCancel}
          </button>
        ) : null}
        {(stage === 'ask' || stage === 'lapsed') && newWallet ? (
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => run((flow) => protect(flow, 'requestPositionMove'))}>
            {c.posAskButton}
          </button>
        ) : null}
        {stage === 'open' ? (
          positions.isError ? (
            <UnavailableState body={c.posListUnread} />
          ) : !positions.data ? (
            <p className="muted">{c.posListLoading}</p>
          ) : (
            <>
              {positions.data.incomplete ? <p className="banner banner-warn">{c.posListPart}</p> : null}
              {rows.length === 0 && !positions.data.incomplete ? <p className="muted">{c.posListNone}</p> : null}
              {rows.map((r) => (
                <div key={r.tokenId} className="item-row" data-testid="movable-position">
                  <span className="row-main">
                    <span className="row-title">{positionName(r)}</span>
                    {r.refused !== null ? (
                      <>
                        <br />
                        <span className="row-sub">{c.posRefused(r.refused)}</span>
                      </>
                    ) : null}
                  </span>
                </div>
              ))}
              {paused ? <p className="banner banner-warn">{c.movePaused}</p> : null}
              {batch.length > 0 ? (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy || paused}
                  onClick={() =>
                    run((flow) =>
                      write(flow, 'recover', [batch.map((r) => BigInt(r.tokenId))], {
                        target: { address: walletChain!.positionNft.nft, abi: POSITION_NFT_ABI },
                      }),
                    )
                  }
                >
                  {c.posMove(String(batch.length), shortAddress(record.controller))}
                </button>
              ) : null}
            </>
          )
        ) : null}
        {(stage === 'waiting' || stage === 'open') && mayCancel ? (
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => run((flow) => protect(flow, 'cancelPositionMove'))}>
            {c.posCancel}
          </button>
        ) : null}
        <Feedback error={error} done={done} />
      </div>
    </section>
  );
}
