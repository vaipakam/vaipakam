/**
 * Recover an account (/vault/recover-account): for an account whose key
 * someone else may have, or whose key is lost.
 *
 * One task, one step at a time, and every step reads where it stands from the
 * chain, so the page can be left and opened again, by another of the
 * account's wallets too:
 *   1. lock the account (nothing leaves, and it can be undone);
 *   2. send its balance to its recovery address (final);
 *   3. bring back what was set aside, and send that on too;
 *   4. send on whatever arrives later.
 * Where the signers can name a new wallet, that choice comes before the final
 * one, and an account so moved shows the steps for its positions
 * (`MoveAccount.tsx`).
 *
 * A link carries the account only: never a destination, an amount, or a step
 * that starts by itself. Each step says which wallet signs, where the money
 * goes and what is final before its button, and its receipt says what moved
 * from the platform's own record of it.
 */
import { useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { LoaderCircle, ShieldCheck } from 'lucide-react';
import { isAddress, type Log } from 'viem';
import { usePublicClient } from 'wagmi';
import { VAULT_SETTING } from '@vaipakam/lib/protectedAccountView';
import { copy } from '../content/copy';
import { useActiveChain } from '../chain/useActiveChain';
import { AddressAction, Feedback, LockCard } from '../components/AccountSteps';
import { MoveAccountCard, MovedAccountCard } from '../components/MoveAccount';
import { EmptyState, UnavailableState } from '../components/EmptyState';
import { useTokenMeta } from '../contracts/erc20';
import { formatDateTime, formatTokenAmount, shortAddress } from '../lib/format';
import { useNowSec } from '../hooks/useNowSec';
import { chainNowOf, hasReplacement, lockOffer, useProtectedAccount, type ProtectedAccountSnapshot } from '../data/protectedAccount';
import { useProtectionWrites, useRunner } from '../data/protectionWrites';
import { COLLATERAL_RESERVE, type ReserveRow } from '../data/autoExtend';
import {
  accountRole,
  assetKey,
  earliestUnlock,
  mayGuard,
  movedIn,
  nextBatch,
  openUnlock,
  ownerInForce,
  recoveryStage,
  resolveNamedAsset,
  sendable,
  sendBlock,
  signersCanMove,
  useRecoverableAssets,
  useRecoveryClaimOpen,
  useRecoveryGates,
  useSetAside,
  type AccountRole,
  type ClawbackAsset,
  type Moved,
  type RecoverableAsset,
  type SendBlock,
} from '../data/accountRecovery';

type Address = `0x${string}`;
const ACCOUNT_PARAM = 'account';
const when = (at: bigint) => formatDateTime(Number(at));

const roleText = (role: AccountRole): string => copy.recoverAccount.role[role];

function blockText(b: SendBlock): string {
  const c = copy.recoverAccount;
  switch (b.kind) {
    case 'paused':
      return b.opensAt > 0n ? c.blockPausedUntil(when(b.opensAt)) : c.blockPaused;
    case 'recoveryFlagged':
      return c.blockRecoveryFlagged;
    case 'ownerFlagged':
      return c.blockOwnerFlagged;
    case 'callerFlagged':
      return c.blockCallerFlagged;
    case 'screenUnread':
      return c.blockScreenUnread;
    case 'unread':
      return c.blockUnread;
  }
}

function amountText(a: ClawbackAsset, amount: bigint, meta: { symbol: string | null; decimals: number | null } | undefined) {
  if (a.kind === 0) {
    return meta?.symbol && meta.decimals !== null
      ? `${formatTokenAmount(amount, meta.decimals)} ${meta.symbol}`
      : copy.protection.payoutRawUnits(amount.toString(), shortAddress(a.asset));
  }
  const name = `${meta?.symbol ?? shortAddress(a.asset)} #${a.tokenId.toString()}`;
  return a.kind === 2 ? `${amount.toString()} × ${name}` : name;
}

/** An ERC-20 amount whose token the page has not read yet. */
function TokenAmount({ asset, amount }: { asset: Address; amount: bigint }) {
  const meta = useTokenMeta(asset).data;
  return <>{amountText({ kind: 0, asset, tokenId: 0n }, amount, meta)}</>;
}

/** What a step is, who signs it and where the money goes. */
function StepFacts({ signs, money }: { signs: string; money: string }) {
  const c = copy.recoverAccount;
  return (
    <dl className="receipt" style={{ margin: 0 }}>
      <div className="receipt-row">
        <dt>{c.signsLabel}</dt>
        <dd>{signs}</dd>
      </div>
      <div className="receipt-row">
        <dt>{c.moneyLabel}</dt>
        <dd>{money}</dd>
      </div>
    </dl>
  );
}

function Tick({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return (
    <label className="cluster">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} /> {children}
    </label>
  );
}

/** The assets of the account, with what a send moves and what stays. */
function AssetList({ rows, cancelsPayouts }: { rows: readonly RecoverableAsset[]; cancelsPayouts: boolean }) {
  const c = copy.recoverAccount;
  if (rows.length === 0) return <p className="muted">{c.assetsNone}</p>;
  return (
    <>
      {rows.map((r) => {
        const goes = sendable(r, cancelsPayouts);
        const stays = r.held > goes ? r.held - goes : 0n;
        return (
          <div key={assetKey(r)} className="item-row" data-testid="recoverable-asset">
            <span className="row-main">
              <span className="row-title">
                {r.movable === null
                  ? c.assetUnread(amountText(r, r.held, r))
                  : goes > 0n
                    ? c.assetGoes(amountText(r, goes, r))
                    : c.assetNothing(amountText(r, r.held, r))}
              </span>
              {cancelsPayouts && r.queued > 0n && r.movable !== null ? (
                <>
                  <br />
                  <span className="row-sub">{c.assetQueued(amountText(r, r.queued, r))}</span>
                </>
              ) : null}
              {cancelsPayouts && r.ready > 0n && r.movable !== null ? (
                <>
                  <br />
                  <span className="row-sub">{c.assetReady(amountText(r, r.ready, r))}</span>
                </>
              ) : null}
              {goes > 0n && stays > 0n ? (
                <>
                  <br />
                  <span className="row-sub">{c.assetStays(amountText(r, stays, r))}</span>
                </>
              ) : null}
            </span>
          </div>
        );
      })}
    </>
  );
}

/** Name an asset the list doesn't show: an NFT by its number, or a token. */
function NameAsset({ onAdd }: { onAdd: (a: ClawbackAsset) => void }) {
  const c = copy.recoverAccount;
  const { walletChain } = useActiveChain();
  const client = usePublicClient({ chainId: walletChain?.chainId });
  const [asset, setAsset] = useState('');
  const [tokenId, setTokenId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const valid = isAddress(asset.trim()) && /^\d*$/.test(tokenId.trim());
  async function add() {
    if (!client || !valid) return;
    setError(null);
    const id = tokenId.trim() === '' ? null : BigInt(tokenId.trim());
    const named = await resolveNamedAsset(client, asset.trim() as Address, id);
    if (named === 'needsTokenId') return setError(c.nameNeedsNumber);
    onAdd(named);
    setAsset('');
    setTokenId('');
  }
  return (
    <form
      className="cluster"
      onSubmit={(e) => {
        e.preventDefault();
        void add();
      }}
    >
      <input
        className="input"
        value={asset}
        placeholder={c.nameAsset}
        aria-label={c.nameAsset}
        onChange={(e) => setAsset(e.target.value)}
      />
      <input
        className="input"
        inputMode="numeric"
        value={tokenId}
        placeholder={c.nameNumber}
        aria-label={c.nameNumber}
        onChange={(e) => setTokenId(e.target.value)}
      />
      <button type="submit" className="btn btn-secondary" disabled={!valid}>
        {c.nameAdd}
      </button>
      {error ? <span className="muted">{error}</span> : null}
    </form>
  );
}

type Assets = ReturnType<typeof useRecoverableAssets>;

function AssetsSection({
  assets,
  cancelsPayouts,
  payoutsUnread,
  onName,
}: {
  assets: Assets;
  cancelsPayouts: boolean;
  payoutsUnread: boolean;
  onName: (a: ClawbackAsset) => void;
}) {
  const c = copy.recoverAccount;
  if (payoutsUnread || assets.isError) return <UnavailableState body={c.assetsUnread} />;
  if (!assets.data) return <p className="muted">{c.assetsLoading}</p>;
  const { collections, more } = assets.data;
  return (
    <div className="stack">
      <AssetList rows={assets.data.rows} cancelsPayouts={cancelsPayouts} />
      {more > 0 ? <p className="banner banner-warn">{c.assetsMore(String(more))}</p> : null}
      {collections.length > 0 ? (
        <p className="banner banner-warn">{c.assetsCollections(collections.map((x) => x.asset).join(', '))}</p>
      ) : null}
      <NameAsset onAdd={onName} />
      <p className="muted">{c.assetsNote}</p>
    </div>
  );
}

/** What the last send moved, from the platform's record in its receipt. */
function MovedNote({ moved, rows }: { moved: Moved | 'unknown'; rows: readonly RecoverableAsset[] }) {
  const c = copy.recoverAccount;
  if (moved === 'unknown') return <p className="banner banner-warn" role="status">{c.movedUnknown}</p>;
  if (moved.lines.length === 0) return <p role="status">{c.movedNothing}</p>;
  return (
    <div role="status" data-testid="recovery-moved">
      <p>{c.movedTo(moved.recovery)}</p>
      <ul>
        {moved.lines.map((l) => (
          <li key={assetKey(l.asset)}>
            {amountText(l.asset, l.amount, rows.find((r) => assetKey(r) === assetKey(l.asset)))}
          </li>
        ))}
      </ul>
    </div>
  );
}

function AccountRecovery({ account, snap }: { account: Address; snap: ProtectedAccountSnapshot }) {
  const c = copy.recoverAccount;
  const p = copy.protection;
  const { address, walletChain } = useActiveChain();
  const nowSec = useNowSec();
  const { protect, write } = useProtectionWrites(snap.vault);
  const runner = useRunner();
  const { busy, run } = runner;
  const stage = recoveryStage(snap);
  const role = accountRole(account, snap, address);
  const guard = mayGuard(role);
  const inForce = snap.recovery?.inForce ?? null;
  const gates = useRecoveryGates(ownerInForce(account, snap.record), inForce);
  const claimOpen = useRecoveryClaimOpen(snap.vault);
  const [named, setNamed] = useState<ClawbackAsset[]>([]);
  const assets = useRecoverableAssets(account, snap, named);
  const [atOnce, setAtOnce] = useState(false);
  // Kept with the asset names read before the send: a sent asset leaves the
  // list, and its receipt still has to name it.
  const [moved, setMoved] = useState<{ what: Moved | 'unknown'; rows: readonly RecoverableAsset[] } | null>(null);

  const record = snap.record;
  if (stage === 'unread' || !record) return <UnavailableState body={p.unavailable} />;

  const rows = assets.data?.rows ?? [];
  const now = chainNowOf(snap, nowSec);
  const unlock = openUnlock(snap, now);
  const name = (a: ClawbackAsset) => {
    setNamed((list) => (list.some((x) => assetKey(x) === assetKey(a)) ? list : [...list, a]));
  };
  /** Send, and keep what the receipt says moved. A clawback carries the
   *  recovery address that was on the screen: the vault refuses it if another
   *  one is in force by then. */
  const send = (how: 'clawback' | 'sweep', recovery: Address, batch: ClawbackAsset[]) => {
    setMoved(null);
    return run(async (flow) => {
      const { receipt } =
        how === 'clawback' ? await protect(flow, 'clawback', [recovery, batch]) : await write(flow, 'sweepRecovered', [account, batch]);
      setMoved({ what: movedIn(receipt.logs as readonly Log[], walletChain!.diamondAddress, account) ?? 'unknown', rows });
    });
  };

  const assetsSection = (cancelsPayouts: boolean) => (
    <AssetsSection assets={assets} cancelsPayouts={cancelsPayouts} payoutsUnread={snap.payouts === null} onName={name} />
  );
  const lock = lockOffer(account, snap, address);
  const lockCard = lock ? (
    <LockCard
      over={lock === 'over'}
      byOwner={role === 'owner'}
      busy={busy}
      onLock={() => run((flow) => protect(flow, 'lock'))}
    >
      <StepFacts signs={c.signsGuard} money={c.moneyNone} />
      {claimOpen.data === true ? <p className="banner banner-warn">{c.lockEndsClaim}</p> : null}
      {claimOpen.isError ? <p className="muted">{c.claimUnread}</p> : null}
    </LockCard>
  ) : null;
  // With protection off there are no signers, and the record states no delay.
  const signerNote =
    stage === 'off' ? null : snap.signers && snap.signers.length > 0 ? c.unlockSignerCancels : c.unlockNoSigner;
  const lockedCard = (
    <section className="card">
      <h2 className="card-title">{c.lockedTitle}</h2>
      {stage === 'off' ? <p>{c.offLocked}</p> : null}
      {unlock === undefined ? (
        <p>
          {p.changesUnknown} {signerNote}
        </p>
      ) : unlock ? (
        <p>
          {c.unlockAsked(when(unlock.readyAt))} {signerNote}
        </p>
      ) : stage === 'off' ? null : (
        <p>
          {c.unlockEarliest(when(earliestUnlock(record, unlock, now)))} {signerNote}
        </p>
      )}
      {unlock && guard ? (
        <button
          type="button"
          className="btn btn-secondary"
          disabled={busy}
          onClick={() => run((flow) => protect(flow, 'cancelSetting', [VAULT_SETTING.unlock]))}
        >
          {c.unlockCancel}
        </button>
      ) : null}
    </section>
  );
  // The ticks are given for the addresses on the screen: when a refresh brings
  // another one, the card starts again with none given.
  const sendCard = (
    <SendAllCard
      key={`${inForce}:${snap.recovery?.pending ?? null}`}
      snap={snap}
      guard={guard}
      busy={busy}
      ready={assets.data !== undefined && !assets.isError && snap.payouts !== null}
      block={sendBlock('clawback', gates.isError ? undefined : gates.data)}
      rows={rows}
      onSend={(recovery, batch) => send('clawback', recovery, batch)}
    >
      {assetsSection(true)}
    </SendAllCard>
  );
  // A proposal already made is shown whatever the signers can do now, and so is
  // a signer list that could not be read.
  const canMove = signersCanMove(snap);
  const moveShown = !record.retired && (canMove !== false || hasReplacement(snap.replacement));
  const moveCard =
    canMove || hasReplacement(snap.replacement) ? (
      <MoveAccountCard account={account} snap={snap} now={now} />
    ) : (
      <section className="card">
        <h2 className="card-title">{c.moveTitle}</h2>
        <p>{canMove === null ? c.moveUnread : c.moveTooFew}</p>
      </section>
    );

  return (
    <div className="stack">
      <section className="card" data-testid="recover-state">
        <h2 className="card-title">{c.accountTitle(shortAddress(account))}</h2>
        <p style={{ overflowWrap: 'anywhere' }}>{account}</p>
        <p>
          <strong>{roleText(role)}</strong>
        </p>
        <p>
          {stage === 'noVault'
            ? c.stateNoVault
            : stage === 'off'
              ? record.locked
                ? `${c.stateOff} ${c.stateLocked(when(record.lockedAt))}`
                : c.stateOff
              : stage === 'open'
                ? c.stateOpen
                : stage === 'locked'
                  ? c.stateLocked(when(record.lockedAt))
                  : c.stateRecovered}
        </p>
        {stage === 'noVault' ? null : (
          <p style={{ overflowWrap: 'anywhere' }}>{inForce ? p.recoveryInForce(inForce) : p.recoveryNone}</p>
        )}
        {snap.recovery?.pending ? (
          <p style={{ overflowWrap: 'anywhere' }}>{p.recoveryPending(snap.recovery.pending, when(snap.recovery.pendingAt))}</p>
        ) : null}
      </section>

      <Feedback error={runner.error} done={runner.done && moved === null} />
      {moved ? <MovedNote moved={moved.what} rows={moved.rows} /> : null}

      {record.retired && stage !== 'noVault' ? <MovedAccountCard account={account} snap={snap} now={now} /> : null}

      {stage === 'off' ? (
        <>
          <section className="card">
            <h2 className="card-title">{c.offTitle}</h2>
            <p>{c.offBody}</p>
            {lock ? <p>{c.offLock}</p> : null}
            {role === 'owner' ? (
              <p>
                {record.locked ? (
                  <Link to="/vault/protection">{c.offUnlock}</Link>
                ) : (
                  <Link to="/vault">{c.offWithdraw}</Link>
                )}
              </p>
            ) : null}
          </section>
          {record.locked ? lockedCard : lockCard}
        </>
      ) : null}

      {stage === 'open' ? (
        <>
          {/* After a move a lock only holds its positions back, so it is offered
              but not asked for. */}
          {record.retired ? null : <p>{c.lockFirst}</p>}
          {canMove && !record.retired ? <p>{c.lockOnlyIfShared}</p> : null}
          {lockCard}
          {moveShown ? moveCard : null}
          {!atOnce && guard ? (
            <p>
              <button type="button" className="btn btn-ghost" onClick={() => setAtOnce(true)}>
                {c.atOnce}
              </button>
            </p>
          ) : null}
          {atOnce ? sendCard : null}
        </>
      ) : null}

      {stage === 'locked' ? (
        <>
          {/* A moved account's own card says where its unlock stands. */}
          {record.retired ? null : lockedCard}
          {lockCard}
          {canMove ? moveCard : sendCard}
          {canMove ? sendCard : moveCard}
        </>
      ) : null}

      {stage === 'recovered' ? (
        <>
          <LaterCard
            busy={busy}
            guard={guard}
            ready={assets.data !== undefined && !assets.isError && snap.payouts !== null}
            block={sendBlock('sweep', gates.isError ? undefined : gates.data)}
            clawbackBlock={sendBlock('clawback', gates.isError ? undefined : gates.data)}
            recovery={inForce}
            rows={rows}
            onSend={send}
          >
            {assetsSection(false)}
          </LaterCard>
          <SetAsideCard account={account} recovery={inForce} paused={gates.data?.paused ?? null} />
        </>
      ) : null}
    </div>
  );
}

/** Step 2: everything free, to the recovery address in force. Final. */
function SendAllCard({
  snap,
  guard,
  busy,
  ready,
  block,
  rows,
  onSend,
  children,
}: {
  snap: ProtectedAccountSnapshot;
  guard: boolean;
  busy: boolean;
  ready: boolean;
  block: SendBlock | null;
  rows: readonly RecoverableAsset[];
  onSend: (recovery: Address, batch: ClawbackAsset[]) => void;
  children: ReactNode;
}) {
  const c = copy.recoverAccount;
  const [holds, setHolds] = useState(false);
  const [final, setFinal] = useState(false);
  const [replaced, setReplaced] = useState(false);
  const inForce = snap.recovery?.inForce ?? null;
  const pending = snap.recovery?.pending ?? null;
  const { batch, left } = nextBatch(rows, true);
  return (
    <section className="card" data-testid="send-everything">
      <h2 className="card-title">{c.sendTitle}</h2>
      {!inForce ? (
        <p className="banner banner-warn">
          {pending ? c.sendNoneYet(when(snap.recovery!.pendingAt)) : c.sendNone}
        </p>
      ) : (
        <div className="stack">
          <p>{c.sendBody}</p>
          <StepFacts signs={c.signsGuard} money={c.moneyRecovery(inForce)} />
          {children}
          {ready && batch.length === 0 ? <p>{c.sendNothingFree}</p> : null}
          {left > 0 ? <p>{c.sendMore(String(batch.length), String(left))}</p> : null}
          <p>{c.sendFinal}</p>
          <p>{c.sendLoans}</p>
          {block ? <p className="banner banner-warn" role="status">{blockText(block)}</p> : null}
          {!guard ? <p className="muted">{c.guardOnly}</p> : null}
          <Tick checked={holds} onChange={setHolds}>
            {c.tickHolds(inForce)}
          </Tick>
          {pending ? (
            <Tick checked={replaced} onChange={setReplaced}>
              {c.tickReplaced(inForce, pending)}
            </Tick>
          ) : null}
          <Tick checked={final} onChange={setFinal}>
            {c.tickFinal}
          </Tick>
          <button
            type="button"
            className="btn btn-danger"
            disabled={busy || !guard || !ready || block !== null || !holds || !final || (pending !== null && !replaced)}
            onClick={() => onSend(inForce, batch)}
          >
            {busy ? copy.protection.working : c.sendButton(shortAddress(inForce))}
          </button>
        </div>
      )}
    </section>
  );
}

/** Step 4: what arrived after the account was recovered. Anyone may send it
 *  on; while the screen can't be read only the account's own wallet or a
 *  signer can, by the clawback. */
function LaterCard({
  busy,
  guard,
  ready,
  block,
  clawbackBlock,
  recovery,
  rows,
  onSend,
  children,
}: {
  busy: boolean;
  guard: boolean;
  ready: boolean;
  block: SendBlock | null;
  clawbackBlock: SendBlock | null;
  recovery: Address | null;
  rows: readonly RecoverableAsset[];
  onSend: (how: 'clawback' | 'sweep', recovery: Address, batch: ClawbackAsset[]) => void;
  children: ReactNode;
}) {
  const c = copy.recoverAccount;
  const { batch, left } = nextBatch(rows, false);
  const byGuard = block?.kind === 'screenUnread' && guard && clawbackBlock === null;
  return (
    <section className="card" data-testid="send-later">
      <h2 className="card-title">{c.laterTitle}</h2>
      <div className="stack">
        <p>{c.laterBody}</p>
        <StepFacts signs={byGuard ? c.signsGuard : c.signsAnyone} money={recovery ? c.moneyRecovery(recovery) : c.sendNone} />
        {children}
        {left > 0 ? <p>{c.sendMore(String(batch.length), String(left))}</p> : null}
        {block && !byGuard ? <p className="banner banner-warn" role="status">{blockText(block)}</p> : null}
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || !ready || !recovery || batch.length === 0 || (block !== null && !byGuard)}
          onClick={() => onSend(byGuard ? 'clawback' : 'sweep', recovery!, batch)}
        >
          {busy ? copy.protection.working : c.laterButton}
        </button>
      </div>
    </section>
  );
}

/** Step 3: money set aside for lending or for a loan, and what backs open
 *  offers, back into the account's own vault; step 4 then sends it on. */
function SetAsideCard({ account, recovery, paused }: { account: Address; recovery: Address | null; paused: boolean | null }) {
  const c = copy.recoverAccount;
  const { write } = useProtectionWrites(null);
  const { busy, error, done, run } = useRunner();
  const aside = useSetAside(account);
  const data = aside.data;
  const reserveLine = (r: ReserveRow) =>
    (r.kind === COLLATERAL_RESERVE ? c.asideCollateral : c.asidePayment)(String(r.borrowingId));
  const empty =
    data && data.lending.length === 0 && data.reserves?.rows.length === 0 && !data.reserves.incomplete && data.offers?.length === 0;
  return (
    <section className="card" data-testid="set-aside">
      <h2 className="card-title">{c.asideTitle}</h2>
      <div className="stack">
        <p>{c.asideBody}</p>
        <StepFacts signs={c.signsAnyone} money={recovery ? c.moneyVault(recovery) : c.moneyVaultOnly} />
        {paused === true ? <p className="banner banner-warn">{c.asidePaused}</p> : null}
        {aside.isError ? (
          <UnavailableState body={c.asideUnread} />
        ) : !data ? (
          <p className="muted">{c.assetsLoading}</p>
        ) : (
          <>
            {empty ? <p className="muted">{c.asideNone}</p> : null}
            {data.lending.map((l) => (
              <div key={l.asset} className="item-row">
                <span className="row-main">
                  <span className="row-title">
                    <TokenAmount asset={l.asset} amount={l.amount} />
                  </span>
                  <br />
                  <span className="row-sub">{c.asideLending}</span>
                </span>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={busy}
                  onClick={() => run((flow) => 
                    // A recovered account's lending balance returns to its own
                    // vault, so the two payout terms are not read.
                    write(flow, 'withdrawLendingBalance', [account, l.asset, l.amount, account, 0n])
                  )}
                >
                  {c.asideReturn}
                </button>
              </div>
            ))}
            {data.reserves === null ? (
              <p className="banner banner-warn">{c.asideReservesUnread}</p>
            ) : (
              <>
                {data.reserves.incomplete ? <p className="banner banner-warn">{c.asideReservesPart}</p> : null}
                {data.reserves.rows.map((r) => (
                  <div key={`${r.borrowingId}:${r.kind}`} className="item-row">
                    <span className="row-main">
                      <span className="row-title">
                        <TokenAmount asset={r.asset} amount={r.reserved} />
                      </span>
                      <br />
                      <span className="row-sub">
                        {reserveLine(r)} {r.loans.length > 0 ? c.asideReserveKept : ''}
                      </span>
                    </span>
                    {r.loans.length === 0 ? (
                      <button
                        type="button"
                        className="btn btn-secondary"
                        disabled={busy || paused !== false}
                        onClick={() =>
                          run((flow) => write(flow, 'withdrawBorrowingReserve', [account, r.borrowingId, r.kind, r.reserved]))
                        }
                      >
                        {c.asideReturn}
                      </button>
                    ) : null}
                  </div>
                ))}
              </>
            )}
            {data.offers === null ? (
              <p className="banner banner-warn">{c.asideOffersUnread}</p>
            ) : (
              data.offers.map(({ id, expired }) => (
                <div key={id.toString()} className="item-row">
                  <span className="row-main">
                    <span className="row-title">{(expired ? c.asideOfferExpired : c.asideOffer)(id.toString())}</span>
                    <br />
                    <span className="row-sub">{expired ? c.asideOfferExpiredNote : c.asideOfferNote}</span>
                  </span>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={busy || paused !== false}
                    onClick={() => run((flow) => write(flow, 'cancelOffer', [id]))}
                  >
                    {c.asideCancelOffer}
                  </button>
                </div>
              ))
            )}
          </>
        )}
        <Feedback error={error} done={done} />
      </div>
    </section>
  );
}

function AccountLoader({ account }: { account: Address }) {
  const p = copy.protection;
  const snap = useProtectedAccount(account);
  if (snap.isLoading) return <EmptyState icon={LoaderCircle} title={p.loading} />;
  if (!snap.data || snap.isError) return <UnavailableState body={p.unavailable} />;
  if (!snap.data.supported) return <UnavailableState body={p.unsupported} />;
  return <AccountRecovery account={account} snap={snap.data} />;
}

export function RecoverAccount() {
  const c = copy.recoverAccount;
  const { isConnected, address, walletChain } = useActiveChain();
  const [params, setParams] = useSearchParams();
  const asked = params.get(ACCOUNT_PARAM);
  const account = asked && isAddress(asked, { strict: false }) ? (asked as Address) : null;
  // The link holds the account and nothing else, whatever it came with.
  const open = (a: Address) => setParams({ [ACCOUNT_PARAM]: a });
  return (
    <div>
      <p>
        <Link to="/vault/protection">← {copy.protection.title}</Link>
      </p>
      <h1 className="page-title">{c.title}</h1>
      <p className="page-lede">{c.lede}</p>
      {!isConnected || !address ? (
        <EmptyState icon={ShieldCheck} title={copy.wallet.connectFirst} />
      ) : (
        <div className="stack">
          <section className="card">
            <h2 className="card-title">{c.whichTitle}</h2>
            <p>{c.whichBody}</p>
            <div className="cluster">
              <button type="button" className="btn btn-secondary" onClick={() => open(address)}>
                {c.whichMine}
              </button>
            </div>
            <AddressAction
              placeholder={copy.protection.accountPlaceholder}
              label={copy.protection.loadAccount}
              disabled={false}
              onSubmit={open}
            />
            {asked && !account ? <p className="banner banner-warn">{copy.protection.invalidAddress}</p> : null}
            <p className="muted">{c.lostKey}</p>
          </section>
          {/* Every tick, receipt and running step belongs to one account, read on
              one network and signed for by one wallet. A change of any of the
              three starts again with none of them. */}
          {account ? (
            <AccountLoader key={`${walletChain?.chainId ?? 0}:${address.toLowerCase()}:${account.toLowerCase()}`} account={account} />
          ) : null}
        </div>
      )}
    </div>
  );
}
