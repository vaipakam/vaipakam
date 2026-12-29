/**
 * Vault protection — protected account mode (/vault/protection).
 *
 * The owner turns protection on, watches and acts on the payout queue,
 * manages payout addresses and recovery signers, and can lock the vault at
 * once. A recovery signer opens the same view for the account they guard
 * (the "act as a signer" card) and gets the signer's actions only.
 *
 * Trust rules (see `data/protectedAccount.ts`):
 *   - no controls over a failed read of the account record;
 *   - an unread queue is said to be unread, never drawn as empty;
 *   - every row shows the contract's request code, so an alert can be
 *     matched to it, and the page says what to do with a code you do not
 *     recognise;
 *   - after a write, the controls stay busy until a fresh read lands, so a
 *     second click cannot resubmit against the old state.
 */
import { useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { ShieldCheck, LoaderCircle, Lock } from 'lucide-react';
import { isAddress, recoverTypedDataAddress, type Abi } from 'viem';
import { usePublicClient, useWalletClient } from 'wagmi';
import { wouldArriveShort } from '../data/leastArrives';
import { VaipakamVaultImplementationABI } from '@vaipakam/contracts/abis';
import {
  directAuth,
  protectionCall,
  recoveryCall,
  replacementArgs,
  VAULT_CHANGE,
  VAULT_PROTECT_ERRORS_ABI,
  VAULT_SETTING,
  VAULT_SIGNER,
} from '@vaipakam/lib/protectedAccountView';
import {
  parseRecoveryProof,
  parseRecoveryRequest,
  RECOVERY_CHANGE_WAIT_SECONDS,
  RECOVERY_LINK_PARAMS,
  RECOVERY_PROOF_LIFETIME_SECONDS,
  recoveryProofAuth,
  recoveryProofParams,
  recoveryProofTypedData,
  recoveryRequestParams,
  VAULT_PURPOSE_RECOVERY_PROOF,
} from '@vaipakam/lib/vaultProtectionAuth';
import { copy } from '../content/copy';
import { useActiveChain } from '../chain/useActiveChain';
import { DIAMOND_ABI_VIEM, useDiamondWrite } from '../contracts/diamond';
import { POSITION_NFT_ABI } from '../contracts/positionNft';
import { DepositoryCard } from '../components/DepositoryCard';
import { useTokenMeta } from '../contracts/erc20';
import { captureTxError } from '../lib/errors';
import { formatDateTime, formatExactSpan, formatTokenAmount, shortAddress } from '../lib/format';
import { SECOND_READ_DELAY_MS } from '../chain/receiptSync';
import { useLatestAttempt } from '../lib/useLatestAttempt';
import { useNowSec } from '../hooks/useNowSec';
import { EmptyState, UnavailableState } from '../components/EmptyState';
import { appAbsoluteHref } from '../lib/appHref';
import {
  ASSET_KIND,
  changeStatus,
  chainNowOf,
  hasReplacement,
  isManager,
  payoutStatus,
  cosignOffer,
  replacementStage,
  useProtectedAccount,
  useRetiredAccountsOf,
  type PendingAddition,
  type PendingPayoutRow,
  type ProtectedAccountSnapshot,
  type WaitingChange,
} from '../data/protectedAccount';
import { assertFiguresReadThroughWallet, beginFlow, type ReadGeneration } from '../chainOnly/walletReads';

const DAY = 86_400;
const ZERO = '0x0000000000000000000000000000000000000000';

/** The vault's write ABI plus every error its protected-mode contracts raise,
 *  so a refused step names its reason. */
const VAULT_WRITE_ABI = [...(VaipakamVaultImplementationABI as Abi), ...VAULT_PROTECT_ERRORS_ABI] as Abi;

/**
 * #3379 B2 — protected mode's writes. The record lives in the account's vault:
 * each write is the vault's `protect(bytes)` carrying one protection call,
 * authorized directly by the connected wallet (`directAuth`), and sent to the
 * ACCOUNT's vault whoever sends it (the owner, a signer, a nominee). Every
 * write that changes the posture (a switch-on, a raised delay, a lock, an
 * unlock, a switch-off, a completed move) applies its platform side in the
 * same transaction (Codex #3489 r9, r10, r12, r16), so the app never sends
 * the Diamond's `applyProtection` itself.
 */
function useProtectionWrites(vault: `0x${string}` | null) {
  const { address } = useActiveChain();
  const { write } = useDiamondWrite();
  /** `fn` with `args` and the connected wallet's own authorization. */
  const protect = (flow: ReadGeneration, fn: string, args: readonly unknown[] = []) => {
    if (!vault || !address) throw new Error(copy.protection.unavailable);
    return write(flow, 'protect', [protectionCall(fn, [...args, directAuth(address)])], {
      target: { address: vault, abi: VAULT_WRITE_ABI },
    });
  };
  return { protect, write };
}

/** `ProtectedAccountFacet.CHANGE_COSIGN_OFF`, as `cancelSettingChange` takes it. */
const CHANGE_COSIGN_OFF = 4;

const when = (at: bigint): string => (at > 0n ? formatDateTime(Number(at)) : copy.protection.unknownWhen);
// The configured delay exactly (the contract accepts any second count in
// its bounds), never rounded to whole days.
const days = (seconds: number): string => formatExactSpan(seconds);

/** Shared write runner: busy through the second read, error on failure. */
function useRunner() {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  async function run(fn: (flow: ReadGeneration) => Promise<unknown>) {
    // The step starts on the click that calls this (#4431): its sends carry
    // this generation unless the caller captured its own earlier.
    const flow = beginFlow();
    setBusy(true);
    setError(null);
    setDone(false);
    let wrote = false;
    try {
      await fn(flow);
      wrote = true;
      setDone(true);
      await queryClient.invalidateQueries({ queryKey: ['protectedAccount'] });
      await new Promise((r) => setTimeout(r, SECOND_READ_DELAY_MS));
      await queryClient.invalidateQueries({ queryKey: ['protectedAccount'] });
    } catch (err) {
      if (!wrote) setError(captureTxError(err));
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, done, run };
}

function Feedback({ error, done }: { error: string | null; done: boolean }) {
  if (error) {
    return (
      <div className="banner banner-danger" role="alert">
        <span className="banner-body">{error}</span>
      </div>
    );
  }
  if (done) {
    return (
      <p className="muted" role="status">
        {copy.protection.done}
      </p>
    );
  }
  return null;
}

/** One queued payout's amount, in the asset's own units. */
function PayoutAmount({ row, amount = row.amount }: { row: PendingPayoutRow; amount?: bigint }) {
  const meta = useTokenMeta(row.kind === ASSET_KIND.ERC20 ? row.asset : undefined);
  if (row.kind === ASSET_KIND.ERC20) {
    return meta.data ? (
      <>
        {formatTokenAmount(amount, meta.data.decimals)} {meta.data.symbol}
      </>
    ) : (
      // The token's symbol or decimals could not be read (or are still
      // loading): the figure is in raw base units, and the label says so.
      <>{copy.protection.payoutRawUnits(amount.toString(), shortAddress(row.asset))}</>
    );
  }
  return (
    <>
      {row.kind === ASSET_KIND.ERC1155 ? `${row.amount.toString()} × ` : ''}
      {shortAddress(row.asset)} #{row.tokenId.toString()}
    </>
  );
}

/** A single-address input with its own validation. */
function AddressAction({
  placeholder,
  label,
  disabled,
  onSubmit,
}: {
  placeholder: string;
  label: string;
  disabled: boolean;
  onSubmit: (a: `0x${string}`) => void;
}) {
  const [value, setValue] = useState('');
  const valid = isAddress(value.trim());
  return (
    <form
      className="cluster"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) onSubmit(value.trim() as `0x${string}`);
      }}
    >
      <input
        className="input"
        value={value}
        placeholder={placeholder}
        aria-label={placeholder}
        onChange={(e) => setValue(e.target.value)}
        aria-invalid={value !== '' && !valid}
      />
      <button type="submit" className="btn btn-secondary" disabled={disabled || !valid}>
        {label}
      </button>
      {value !== '' && !valid ? <span className="muted">{copy.protection.invalidAddress}</span> : null}
    </form>
  );
}

/**
 * The account view. `asSigner` renders the signer's actions only; the owner
 * (or the controller of a retired account) gets the manager's.
 */
/** When a waiting change may be applied, in words: from when, or by when. */
function changeWords(c: WaitingChange, now: bigint): string {
  const p = copy.protection;
  const status = changeStatus(c, now);
  return status === 'waiting'
    ? p.changeAt(when(c.readyAt), when(c.lapsesAt))
    : status === 'ready'
      ? p.changeDue(when(c.lapsesAt))
      : p.changeLapsed(when(c.lapsesAt));
}

/** Every waiting payout address or signer, with its dates and the actions the
 *  vault allows on it: cancel, and apply (the account's manager only, between
 *  the two dates; a signer only once it accepted). */
function PendingAdditions({
  rows,
  now,
  busy,
  canCancel,
  onCancel,
  onApply,
}: {
  rows: PendingAddition[] | null;
  now: bigint;
  busy: boolean;
  canCancel: (address: `0x${string}`) => boolean;
  onCancel: (address: `0x${string}`) => void;
  /** Absent for a wallet that may not apply the change. */
  onApply?: (address: `0x${string}`) => void;
}) {
  const p = copy.protection;
  if (rows === null) return <p className="banner banner-warn">{p.pendingUnknown}</p>;
  return (
    <>
      {rows.map((r) => {
        const waitingOnSigner = r.accepted === false;
        return (
          <div key={r.address} className="item-row" data-testid="pending-addition">
            <span className="row-main">
              <span className="row-title">{shortAddress(r.address)}</span>
              <br />
              <span className="row-sub">
                {changeWords(r, now)}
                {waitingOnSigner ? ` ${p.signerNotAccepted}` : ''}
              </span>
            </span>
            {canCancel(r.address) ? (
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => onCancel(r.address)}>
                {p.cancel}
              </button>
            ) : null}
            {onApply && changeStatus(r, now) === 'ready' && !waitingOnSigner ? (
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => onApply(r.address)}>
                {p.applyChange}
              </button>
            ) : null}
          </div>
        );
      })}
    </>
  );
}

/**
 * The setting changes waiting on an account, protection on or off: what each
 * does, between which two dates it may be applied, and the steps. Nothing
 * applies by itself: the account's manager applies each one, and one left
 * past its last date is gone and has to be asked again. While the account is
 * locked or cooling down only an unlock can be applied.
 */
function WaitingChanges({
  account,
  snap,
  runner: { busy, run },
}: {
  account: `0x${string}`;
  snap: ProtectedAccountSnapshot;
  runner: Pick<ReturnType<typeof useRunner>, 'busy' | 'run'>;
}) {
  const { address } = useActiveChain();
  const { protect, write } = useProtectionWrites(snap.vault);
  const nowSec = useNowSec();
  const p = copy.protection;
  const record = snap.record!;
  const now = chainNowOf(snap, nowSec);
  const manager = isManager(account, record, address);
  const canGuard = manager || isSignerOf(snap, address);
  const blocked = record.locked || now < record.cooldownUntil;
  // Switching protection off completes only once no payout is open, so a due
  // switch-off is offered only when the queue is read and empty; otherwise
  // its row says what it waits for.
  const openRows = snap.payouts === null ? null : snap.payouts.length;
  const w = snap.waiting;
  type Row = {
    key: string;
    label: string;
    change: WaitingChange;
    apply: (flow: ReadGeneration) => Promise<unknown>;
    cancel: (flow: ReadGeneration) => Promise<unknown>;
  };
  const setting = (key: keyof NonNullable<typeof w>, label: (c: WaitingChange) => string): Row[] => {
    const change = w?.[key];
    if (!change) return [];
    return [
      {
        key,
        label: label(change),
        change,
        apply: (flow) => protect(flow, 'applyChange', [VAULT_CHANGE[key], ZERO]),
        cancel: (flow) =>
          key === 'claim'
            ? protect(flow, 'cancelRecoveryClaimSetting')
            : protect(flow, 'cancelSetting', [VAULT_SETTING[key]]),
      },
    ];
  };
  const wait = (c: WaitingChange) => (c.seconds === undefined ? p.unknownWait : days(c.seconds));
  const rows: Row[] = [
    ...setting('delay', (c) => p.changeDelay(wait(c))),
    ...setting('disable', () => p.changeDisable),
    ...setting('unlock', () => p.changeUnlock),
    ...setting('positionUnlock', () => p.changePositionUnlock),
    ...setting('replaceDelay', (c) => p.changeReplaceDelay(wait(c))),
    ...setting('claim', (c) => p.changeClaim(wait(c))),
    ...(record.pendingCosignOffAt > 0n
      ? [
          {
            // The one setting the platform holds: it lapses one delay after
            // its wait ended, like the vault's own.
            key: 'cosign',
            label: p.changeCosignOff,
            change: {
              readyAt: record.pendingCosignOffAt,
              lapsesAt: record.pendingCosignOffAt + BigInt(record.delaySeconds),
            },
            apply: (flow: ReadGeneration) => write(flow, 'finalizeSettingChanges', [account]),
            cancel: (flow: ReadGeneration) => write(flow, 'cancelSettingChange', [account, CHANGE_COSIGN_OFF]),
          },
        ]
      : []),
  ];
  if (w !== null && rows.length === 0) return null;
  return (
    <section className="card" data-testid="waiting-changes">
      <h2 className="card-title">{p.changesTitle}</h2>
      {w === null ? <p className="banner banner-warn">{p.changesUnknown}</p> : null}
      {rows.map((c) => {
        const ready = changeStatus(c.change, now) === 'ready';
        const rowsOpen = c.key === 'disable' && ready && openRows !== 0;
        const held = ready && blocked && c.key !== 'unlock';
        return (
          <div key={c.key} className="item-row">
            <span className="row-main">
              <span className="row-title">{c.label}</span>
              <br />
              <span className="row-sub">
                {changeWords(c.change, now)}
                {rowsOpen
                  ? ` ${openRows === null ? p.changeDisableRowsUnknown : p.changeDisableWaitsForRows(String(openRows))}`
                  : held
                    ? ` ${p.changeHeld}`
                    : ''}
              </span>
            </span>
            <span className="cluster">
              {manager && ready && !rowsOpen && !held ? (
                <button type="button" className="btn btn-primary" disabled={busy} onClick={() => run(c.apply)}>
                  {p.applyChange}
                </button>
              ) : null}
              {canGuard ? (
                <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => run(c.cancel)}>
                  {p.cancel}
                </button>
              ) : null}
            </span>
          </div>
        );
      })}
      <p className="muted">{p.changesNote}</p>
    </section>
  );
}

/**
 * The payouts waiting to leave `account`'s vault, with what the connected
 * wallet may do about each: anyone releases a due one, the account's manager
 * or a signer cancels, a signer co-signs. The one list for an account with
 * protection on and for one with it off, whose withdrawal waits here when the
 * platform's withdrawal limit asks for it.
 */
function PayoutQueue({
  account,
  snap,
  runner: { busy, run },
}: {
  account: `0x${string}`;
  snap: ProtectedAccountSnapshot;
  runner: Pick<ReturnType<typeof useRunner>, 'busy' | 'run'>;
}) {
  const { address, readChain, walletChain } = useActiveChain();
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const { write } = useDiamondWrite();
  const nowSec = useNowSec();
  const p = copy.protection;
  const record = snap.record!;
  const now = chainNowOf(snap, nowSec);
  const signer = isSignerOf(snap, address);
  const canGuard = signer || isManager(account, record, address);
  const act = (fn: 'releasePayout' | 'cancelPayout', id: bigint) =>
    run(async (flow) => {
      // A release that would bring less than the payout names is refused, and
      // sending it again changes nothing: the row is cancelled and asked again.
      if (fn === 'releasePayout' && publicClient && walletChain && address) {
        const short = await wouldArriveShort(
          publicClient,
          { diamond: walletChain.diamondAddress, account: address },
          { functionName: fn, args: [id] },
        );
        if (short !== null) throw new Error(p.releaseShort);
      }
      return write(flow, fn, [id]);
    });
  // The chain has no read of WHO co-signed, so this visit remembers its own:
  // signing twice changes nothing, and the button would only invite it. A
  // payout's number is its own deployment's, so the network and the contract
  // are part of what was signed: the page can change network while it is open.
  const [signedHere, setSignedHere] = useState<ReadonlySet<string>>(new Set());
  const signedKey = (id: bigint) => `${readChain.chainId}:${readChain.diamondAddress}:${address?.toLowerCase()}:${id}`;
  const cosign = (id: bigint) =>
    run(async (flow) => {
      const key = signedKey(id);
      await write(flow, 'cosignPayout', [id]);
      setSignedHere((prev) => new Set(prev).add(key));
    });
  return (
    <section className="card">
      <h2 className="card-title">{p.payoutsTitle}</h2>
      {snap.payouts === null ? (
        <p className="banner banner-warn">{p.payoutsUnknown}</p>
      ) : snap.payouts.length === 0 ? (
        <p className="muted">{p.payoutsEmpty}</p>
      ) : (
        snap.payouts.map((row) => {
          const status = payoutStatus(row, record, now);
          const offer = signedHere.has(signedKey(row.id)) ? 'none' : cosignOffer(row, signer, address);
          return (
            <div key={row.id.toString()} className="item-row">
              <span className="row-main">
                <span className="row-title">
                  <PayoutAmount row={row} /> → {shortAddress(row.recipient)}
                </span>
                <br />
                <span className="row-sub">
                  <strong>{row.code ? p.requestCode(row.code) : p.requestCodeUnknown}</strong> ·{' '}
                  {status === 'waiting'
                    ? p.statusWaiting(when(row.releaseAt))
                    : status === 'due'
                      ? row.endsUnpaid === true
                        ? p.statusEndsUnpaid
                        : row.endsUnpaid === null
                          ? p.statusDueUnread
                          : p.statusDue
                      : status === 'needsCosign'
                        ? p.statusNeedsCosign
                        : status === 'cosignUnknown'
                          ? p.statusCosignUnknown
                          : p.statusLockedRow}
                  {row.kind === ASSET_KIND.ERC20 ? (
                    <>
                      {' '}
                      {p.payoutLeast} <PayoutAmount row={row} amount={row.leastArrives} />.
                    </>
                  ) : null}
                </span>
                {offer === 'another' || (offer === 'unknown' && status !== 'cosignUnknown') ? (
                  <>
                    <br />
                    <span className="row-sub">{offer === 'another' ? p.cosignAnother : p.statusCosignUnknown}</span>
                  </>
                ) : null}
              </span>
              <span className="cluster">
                {status === 'due' ? (
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={busy}
                    onClick={() => act('releasePayout', row.id)}
                  >
                    {row.endsUnpaid === true ? p.closeUnpaid : p.release}
                  </button>
                ) : null}
                {offer === 'first' || offer === 'another' ? (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={busy}
                    onClick={() => cosign(row.id)}
                  >
                    {p.cosign}
                  </button>
                ) : null}
                {canGuard ? (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={busy}
                    onClick={() => act('cancelPayout', row.id)}
                  >
                    {p.cancel}
                  </button>
                ) : null}
              </span>
            </div>
          );
        })
      )}
      <p className="muted">{record.enabled ? p.codeHint : p.payoutsLimitNote}</p>
    </section>
  );
}

/** The same list while protection is off. Nothing is drawn for a queue read
 *  as empty; one that can't be read is said to be unread. */
function PayoutQueueWhileOff({ account, snap }: { account: `0x${string}`; snap: ProtectedAccountSnapshot }) {
  const runner = useRunner();
  const empty = snap.payouts !== null && snap.payouts.length === 0;
  return (
    <>
      <Feedback error={runner.error} done={runner.done} />
      {empty ? null : <PayoutQueue account={account} snap={snap} runner={runner} />}
    </>
  );
}

/** Whether `who` is one of the account's secondary signers, as read. */
function isSignerOf(snap: ProtectedAccountSnapshot, who: string | undefined): boolean {
  return Boolean(who && snap.signers?.some((s) => s.signer.toLowerCase() === who.toLowerCase()));
}

function AccountView({
  account,
  snap,
  asSigner,
}: {
  account: `0x${string}`;
  snap: ProtectedAccountSnapshot;
  asSigner: boolean;
}) {
  const { address } = useActiveChain();
  const { protect, write } = useProtectionWrites(snap.vault);
  const runner = useRunner();
  const { busy, error, done, run } = runner;
  const nowSec = useNowSec();
  const p = copy.protection;
  const record = snap.record!;
  const now = chainNowOf(snap, nowSec);
  const manager = isManager(account, record, address);
  // A new primary's cool-down: no loosening change (an unlock included) can
  // be requested until it ends, so none is offered.
  const cooling = now < record.cooldownUntil;
  // The contract refuses every loosening request while the account is in
  // that cool-down OR locked (an unlock request aside, which is how a lock
  // ends), so neither state offers one.
  const loosenBlocked = cooling || record.locked;
  // Applying a change that has waited is the manager's own step, and is held
  // by the same two states.
  const mayApply = manager && !loosenBlocked;
  const signer = isSignerOf(snap, address);
  const canGuard = manager || signer;
  // A lock a signer holds bars the owner's wallet from cancelling or
  // redirecting a replacement; a lock by the owner's wallet (or its keeper)
  // does not, so a signer may lock over it.
  const lockedBySigner = Boolean(
    snap.signers?.some((s) => s.signer.toLowerCase() === record.lockedBy.toLowerCase()),
  );
  const signerMayLockOver = signer && record.locked && !lockedBySigner;
  // The one rule for stopping or redirecting a replacement (the contract's
  // cancelReplacement and proposeReplacement): a recovery signer always may;
  // the manager may unless a signer holds a lock on the account.
  const managerHeldBySignerLock = manager && !signer && record.locked && lockedBySigner;
  const mayStopOrRedirectMove = signer || (manager && !managerHeldBySignerLock);
  const [delayChoice, setDelayChoice] = useState(Math.round(record.delaySeconds / DAY) || 3);
  const bounds = snap.delayBounds ?? { min: 2 * DAY, max: 5 * DAY };
  const dayOptions: number[] = [];
  for (let d = Math.ceil(bounds.min / DAY); d <= Math.floor(bounds.max / DAY); d++) dayOptions.push(d);

  const tx = (fn: string, args: readonly unknown[]) => run((flow) => write(flow, fn, args));
  /** A vault protected-mode write (its platform side lands with it). */
  const ptx = (fn: string, args: readonly unknown[] = []) => run((flow) => protect(flow, fn, args));
  /** The owner's further step: apply a change that has waited. */
  const applyChange = (kind: number, who: `0x${string}`) => ptx('applyChange', [kind, who]);
  const repl = snap.replacement;
  // One verdict for where the move stands, by the contract's completion rule.
  const replStage = repl && hasReplacement(repl) ? replacementStage(repl, record, account, snap.signers, now) : null;

  return (
    <div className="stack">
      <Feedback error={error} done={done} />

      <section className="card">
        <h2 className="card-title">
          {record.locked ? <Lock size={18} aria-hidden /> : <ShieldCheck size={18} aria-hidden />}{' '}
          {record.locked ? p.statusLocked : p.statusOn}
        </h2>
        <p>
          {p.summaryDelay(days(record.delaySeconds))}{' '}
          {snap.holderLock === null
            ? p.nftLockUnknown
            : snap.holderLock.locked
              ? p.summaryNftLockOn
              : p.summaryNftLockOff}{' '}
          {record.requireCosign ? p.summaryCosignOn : ''}
        </p>
        {record.retired ? <p className="muted">{p.retiredNote(shortAddress(record.controller))}</p> : null}
        {record.locked ? <LockedNote account={account} snap={snap} runner={runner} /> : null}
        <p className="muted">{p.watchNote}</p>
      </section>

      {snap.escapeOpen ? (
        <div className="banner banner-warn" role="status">
          <span className="banner-body">
            <strong>{p.escapeTitle}.</strong> {p.escapeBody}
          </span>
        </div>
      ) : null}

      {/* #3204 — a vault version pin is no longer a protection setting;
          it waits at the VaultBeacon and moves to the vault page (#3281). */}
      <p className="row-sub">{p.pinMovedNote}</p>

      <WaitingChanges account={account} snap={snap} runner={{ busy, run }} />

      {manager && cooling ? (
        <p className="banner banner-warn" role="status">{p.cooldownNote(when(record.cooldownUntil))}</p>
      ) : null}
      {manager && record.locked && !cooling ? (
        <p className="muted" role="status">{p.lockedLoosenNote}</p>
      ) : null}
      {(canGuard && !record.locked) || signerMayLockOver ? (
        <section className="card">
          <h2 className="card-title">{p.lockTitle}</h2>
          <p>{signerMayLockOver ? p.lockOverBody : p.lockBody}</p>
          <button type="button" className="btn btn-danger" disabled={busy} onClick={() => ptx('lock', [])}>
            {asSigner ? p.lockAccount : p.lockNow}
          </button>
        </section>
      ) : null}
      {manager && record.locked && snap.waiting && !snap.waiting.unlock ? (
        <section className="card">
          <button
            type="button"
            className="btn btn-secondary"
            disabled={busy || cooling}
            onClick={() => ptx('requestUnlock')}
          >
            {p.requestUnlock}
          </button>
        </section>
      ) : null}

      <PayoutQueue account={account} snap={snap} runner={{ busy, run }} />

      {manager ? (
        <section className="card">
          <h2 className="card-title">{p.settingsTitle}</h2>
          <div className="cluster">
            <label htmlFor="protect-delay">{p.delayLabel}</label>
            <select
              id="protect-delay"
              className="input"
              value={delayChoice}
              onChange={(e) => setDelayChoice(Number(e.target.value))}
            >
              {dayOptions.map((d) => (
                <option key={d} value={d}>
                  {copy.protection.delayDays(d)}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy || delayChoice * DAY === record.delaySeconds || (loosenBlocked && delayChoice * DAY < record.delaySeconds)}
              onClick={() =>
                // A raise applies at once, its platform side with it; a
                // lowering waits the delay at the vault.
                ptx('setDelay', [delayChoice * DAY])
              }
            >
              {p.setDelay}
            </button>
          </div>
          <div className="cluster">
            {record.retired || snap.holderLock?.locked ? null : (
              // Protection can only switch the holder lock ON; unlocking is
              // the holder's own, at the PositionNFT.
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() => tx('lockPositionNfts', [account])}
              >
                {p.nftLockNow}
              </button>
            )}
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy || (!record.requireCosign && (snap.signers?.length ?? 0) === 0) || (loosenBlocked && record.requireCosign)}
              onClick={() => tx('setRequireCosign', [account, !record.requireCosign])}
            >
              {record.requireCosign ? p.cosignOff : p.cosignOn}
            </button>
            {snap.waiting && !snap.waiting.disable && !record.retired ? (
              // The switch-off acts on the caller's own account, and a
              // replaced account cannot be switched off, so a controller
              // viewing it is never offered one.
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy || loosenBlocked}
                onClick={() => ptx('requestDisable')}
              >
                {p.disable}
              </button>
            ) : null}
          </div>
          <p className="muted">{p.tightenNote}</p>
        </section>
      ) : null}

      <section className="card">
        <h2 className="card-title">{p.allowlistTitle}</h2>
        <p>{record.retired ? p.allowlistRetired : p.allowlistBody}</p>
        {snap.allowlist === null ? (
          <p className="banner banner-warn">{p.allowlistUnknown}</p>
        ) : snap.allowlist.length === 0 ? (
          <p className="muted">{p.allowlistEmpty}</p>
        ) : (
          snap.allowlist.map((a) => (
            <div key={a} className="item-row">
              <span className="row-main">{shortAddress(a)}</span>
              {canGuard ? (
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={busy}
                  onClick={() => ptx('removeAllowlisted', [a])}
                >
                  {p.remove}
                </button>
              ) : null}
            </div>
          ))
        )}
        <PendingAdditions
          rows={snap.pendingAllowlist}
          now={now}
          busy={busy}
          canCancel={() => canGuard}
          onCancel={(a) => ptx('cancelAllowlisted', [a])}
          onApply={mayApply ? (a) => applyChange(VAULT_CHANGE.destinationAdd, a) : undefined}
        />
        {manager && !record.retired ? (
          // A replaced account's payouts go only to its controller: the
          // contract refuses every allowlist addition for it.
          <AddressAction
            placeholder={p.addressPlaceholder}
            label={p.addAddress}
            disabled={busy || loosenBlocked}
            onSubmit={(a) => ptx('addAllowlisted', [a])}
          />
        ) : null}
      </section>

      <section className="card">
        <h2 className="card-title">{p.signersTitle}</h2>
        <p>{p.signersBody}</p>
        {snap.signers === null ? (
          <p className="banner banner-warn">{p.signersUnknown}</p>
        ) : snap.signers.length === 0 ? (
          <p className="muted">{p.signersEmpty}</p>
        ) : (
          snap.signers.map((s) => (
            <div key={s.signer} className="item-row">
              <span className="row-main">
                <span className="row-title">{shortAddress(s.signer)}</span>
                {s.removal ? (
                  <>
                    <br />
                    <span className="row-sub">{p.signerRemoval(changeWords(s.removal, now))}</span>
                  </>
                ) : null}
              </span>
              {manager && !s.removal ? (
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={busy || loosenBlocked}
                  onClick={() => ptx('signerChange', [VAULT_SIGNER.remove, s.signer])}
                >
                  {p.removeSigner}
                </button>
              ) : null}
              {s.removal && canGuard && address?.toLowerCase() !== s.signer.toLowerCase() ? (
                // The contract refuses a signer cancelling its own removal,
                // so the button is offered to the manager and the OTHER
                // signers only.
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={busy}
                  onClick={() => ptx('signerChange', [VAULT_SIGNER.cancel, s.signer])}
                >
                  {p.cancel}
                </button>
              ) : null}
              {s.removal && mayApply && changeStatus(s.removal, now) === 'ready' ? (
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={busy}
                  onClick={() => applyChange(VAULT_CHANGE.signerRemove, s.signer)}
                >
                  {p.applyChange}
                </button>
              ) : null}
            </div>
          ))
        )}
        <PendingAdditions
          rows={snap.pendingSigners}
          now={now}
          busy={busy}
          // The nominee may withdraw its own nomination too.
          canCancel={(a) => canGuard || address?.toLowerCase() === a.toLowerCase()}
          onCancel={(a) => ptx('signerChange', [VAULT_SIGNER.cancel, a])}
          onApply={mayApply ? (a) => applyChange(VAULT_CHANGE.signerAdd, a) : undefined}
        />
        {manager ? (
          <>
            <AddressAction
              placeholder={p.addressPlaceholder}
              label={p.inviteSigner}
              disabled={busy || loosenBlocked}
              onSubmit={(a) => ptx('signerChange', [VAULT_SIGNER.add, a])}
            />
            <p className="muted">{p.signersMinNote}</p>
          </>
        ) : null}
      </section>

      <section className="card">
        <h2 className="card-title">{p.replacementTitle}</h2>
        {repl === null ? (
          // The account record read but the proposal did not: a live
          // takeover proposal may exist, so this is stated as unknown,
          // never as "no move proposed".
          <p className="banner banner-warn">{p.replacementUnknown}</p>
        ) : !hasReplacement(repl) ? (
          <p className="muted">{p.replacementNone}</p>
        ) : (
          <>
            <p>{p.replacementLine(shortAddress(repl!.nominee), repl!.approvals, repl!.threshold)}</p>
            {replStage === 'scheduled' || replStage === 'due' ? <p>{p.replacementReady(when(repl!.readyAt), when(repl!.lapsesAt))}</p> : null}
            {replStage === 'lapsed' ? <p className="banner banner-warn">{p.replacementLapsed}</p> : null}
            {replStage === 'quorumLost' ? <p className="banner banner-warn">{p.replacementQuorumLost}</p> : null}
            {replStage === 'nomineeIsSigner' ? <p className="banner banner-warn">{p.replacementNomineeIsSigner}</p> : null}
            {replStage === null ? <p className="banner banner-warn">{p.replacementStageUnknown}</p> : null}
            {signer ? (
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() => ptx('replacement', replacementArgs('approve', repl!.nominee))}
              >
                {p.approveReplacement}
              </button>
            ) : null}
            {managerHeldBySignerLock ? (
              <p className="muted" role="status">{p.signerLockHoldsMove}</p>
            ) : null}
            {mayStopOrRedirectMove ? (
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() => ptx('replacement', replacementArgs('cancel', repl!.nominee))}
              >
                {p.cancel}
              </button>
            ) : null}
          </>
        )}
        {/* A secondary signer proposes (approved by a signer majority); the
            manager may also propose its own move, which waits the delay, but
            not while a signer holds a lock on the account. */}
        {mayStopOrRedirectMove && repl !== null && !hasReplacement(repl) ? (
          <AddressAction
            placeholder={p.nomineePlaceholder}
            label={p.proposeReplacement}
            disabled={busy}
            onSubmit={(a) => ptx('replacement', replacementArgs('propose', a))}
          />
        ) : null}
      </section>
    </div>
  );
}

/**
 * #3205 — the PositionNFT holder lock on the connected wallet's own tokens.
 * Rendered at the page root, not inside the protected-account view: the lock
 * outlives protected mode (switching protection off cannot unlock the
 * holder), so its state and unlock controls must show whether or not
 * protected mode is on (#3318 Codex r3).
 *
 * Who unlocks depends on the account: while protection is on (or the vault is
 * locked) the token contract leaves it to the account's vault, where the
 * unlock is asked, waits, and is applied among the other waiting changes.
 * Otherwise the wallet asks at the token contract, and the unlock, once its
 * wait is over, can be applied for a limited time by anyone.
 */
function OwnHolderLock({ snap, holder }: { snap: ProtectedAccountSnapshot; holder: `0x${string}` }) {
  const nowSec = useNowSec();
  const now = chainNowOf(snap, nowSec);
  const { protect, write } = useProtectionWrites(snap.vault);
  const { walletChain } = useActiveChain();
  const { busy, error, done, run } = useRunner();
  const p = copy.protection;
  const lock = snap.holderLock;
  const record = snap.record!;
  const nft = (fn: string, args: readonly unknown[]) =>
    run((flow) => write(flow, fn, args, { target: { address: walletChain!.positionNft.nft, abi: POSITION_NFT_ABI } }));
  const button = (label: string, onClick: () => void, style = 'btn-secondary') => (
    <button type="button" className={`btn ${style}`} disabled={busy} onClick={onClick}>
      {label}
    </button>
  );

  /** The unlock step open to this wallet now, or why there is none. */
  function unlockStep(l: NonNullable<typeof lock>) {
    if (l.vaultDecides === null || l.vaultUnread) return <p className="muted">{p.nftUnlockUnknown}</p>;
    if (l.vaultDecides) {
      if (record.retired) return <p className="muted">{p.nftUnlockRetired}</p>;
      if (record.locked) return <p className="muted">{p.nftUnlockVaultFirst}</p>;
      if (!record.enabled) return <p className="muted">{p.nftUnlockUnknown}</p>;
      if (now < record.cooldownUntil) return <p className="muted">{p.nftUnlockCooling(when(record.cooldownUntil))}</p>;
      if (snap.waiting === null) return <p className="muted">{p.changesUnknown}</p>;
      if (snap.waiting.positionUnlock) return <p role="status">{p.nftUnlockAtVault}</p>;
      return button(p.requestUnlock, () => run((flow) => protect(flow, 'requestPositionUnlock')));
    }
    const status = l.unlock ? changeStatus(l.unlock, now) : 'lapsed';
    if (status === 'lapsed') return button(p.requestUnlock, () => nft('requestUnlock', []));
    return (
      <>
        {status === 'ready' ? button(p.nftExecuteUnlock, () => nft('executeUnlock', [holder]), 'btn-primary') : null}
        {button(p.nftCancelUnlock, () => nft('cancelUnlock', []))}
      </>
    );
  }

  return (
    <section className="card" data-testid="holder-lock">
      <h2 className="card-title">{p.nftLockTitle}</h2>
      {lock === null ? (
        <p className="banner banner-warn">{p.nftLockUnknown}</p>
      ) : (
        <>
          <p>{lock.locked ? p.nftLockOn : lock.vaultHolds || lock.vaultUnread ? p.nftOwnLockOff : p.nftLockOff}</p>
          {lock.vaultHolds ? <p role="status">{p.nftHeldByVault}</p> : null}
          {lock.vaultUnread ? <p className="banner banner-warn">{p.nftVaultUnread}</p> : null}
          {lock.vaultDecides === true ? (
            record.enabled ? <p className="muted">{p.nftLockDelay(days(record.delaySeconds))}</p> : null
          ) : (
            <p className="muted">{lock.delay > 0n ? p.nftLockDelay(days(Number(lock.delay))) : p.nftLockNoDelay}</p>
          )}
          {lock.unlock && lock.vaultDecides === false ? (
            <p role="status">
              {changeStatus(lock.unlock, now) === 'waiting'
                ? p.nftUnlockPending(when(lock.unlock.readyAt), when(lock.unlock.lapsesAt))
                : changeStatus(lock.unlock, now) === 'ready'
                  ? p.nftUnlockDue(when(lock.unlock.lapsesAt))
                  : p.changeLapsed(when(lock.unlock.lapsesAt))}
            </p>
          ) : null}
          {lock.lower && lock.vaultDecides === false ? (
            <p className="muted">
              {p.nftLowerPending(days(Number(lock.lowerDelay)), when(lock.lower.readyAt), when(lock.lower.lapsesAt))}
            </p>
          ) : null}
          <div className="cluster">
            {lock.locked ? unlockStep(lock) : button(p.nftLockNow, () => nft('lock', []), 'btn-danger')}
          </div>
        </>
      )}
      <p className="muted">{p.nftLockNote}</p>
      <Feedback error={error} done={done} />
    </section>
  );
}

/**
 * What a lock has done: the vault's side always, and the platform's side as
 * done, still waiting (which anyone may finish) or unread.
 */
function LockedNote({
  account,
  snap,
  runner,
}: {
  account: `0x${string}`;
  snap: ProtectedAccountSnapshot;
  runner: ReturnType<typeof useRunner>;
}) {
  const { write } = useDiamondWrite();
  const p = copy.protection;
  const since = when(snap.record!.lockedAt);
  return (
    <>
      <p>{snap.platformWaits === true ? p.lockedWaitingNote(since) : p.lockedNote(since)}</p>
      {snap.platformWaits === true ? (
        <button
          type="button"
          className="btn btn-primary"
          disabled={runner.busy}
          onClick={() => runner.run((flow) => write(flow, 'applyProtection', [account]))}
        >
          {p.finishLock}
        </button>
      ) : null}
      {snap.platformWaits === null ? <p className="muted">{p.lockSideUnread}</p> : null}
    </>
  );
}

/**
 * The emergency lock of a vault with protection off. The lock works there
 * too; leaving it is asked for, waits, and is then applied by the owner, like
 * any other waiting change.
 */
function LockWhileOff({ account, snap }: { account: `0x${string}`; snap: ProtectedAccountSnapshot }) {
  const { protect } = useProtectionWrites(snap.vault);
  const runner = useRunner();
  const { busy, error, done, run } = runner;
  const p = copy.protection;
  const record = snap.record!;
  if (!snap.vault) return null;
  return (
    <>
      <Feedback error={error} done={done} />
      <WaitingChanges account={account} snap={snap} runner={runner} />
      <section className="card">
        <h2 className="card-title">{record.locked ? p.statusLocked : p.lockTitle}</h2>
        {record.locked ? <LockedNote account={account} snap={snap} runner={runner} /> : <p>{p.lockBody}</p>}
        {!record.locked ? (
          <button type="button" className="btn btn-danger" disabled={busy} onClick={() => run((flow) => protect(flow, 'lock'))}>
            {p.lockNow}
          </button>
        ) : snap.waiting && !snap.waiting.unlock ? (
          <button
            type="button"
            className="btn btn-secondary"
            disabled={busy}
            onClick={() => run((flow) => protect(flow, 'requestUnlock'))}
          >
            {p.requestUnlock}
          </button>
        ) : null}
      </section>
    </>
  );
}

// ─── #3246 part 2 — the recovery address ────────────────────────────────────
//
// The one place a clawback pays, and what protection needs before it can be
// turned on. The owner names it and the address proves control by signing a
// `RecoveryProof` (no transaction, so no gas on a cold wallet). The proof
// travels as two links built in `@vaipakam/lib/vaultProtectionAuth`, shared
// with alpha05: the owner's request link (`rr_*`) and the recovery wallet's
// proof link (`rp_*`). Opening the proof link, the owner sends the request.

/** A link to this page carrying `params`. */
function protectionLink(params: Record<string, string>): string {
  return appAbsoluteHref(`/vault/protection?${new URLSearchParams(params).toString()}`);
}

/** A read-only link with a copy button. */
function LinkBox({ label, link, testId }: { label: string; link: string; testId: string }) {
  const p = copy.protection;
  // The confirmation names the link it is about (#2044): a late copy of an
  // older link, settling after the link changed, confirms nothing on screen.
  const [copiedFor, setCopiedFor] = useState<string | null>(null);
  const copied = copiedFor === link;
  const copyAttempt = useLatestAttempt();
  return (
    <div className="stack">
      <label className="muted" htmlFor={testId}>
        {label}
      </label>
      <input id={testId} data-testid={testId} className="input" readOnly value={link} onFocus={(e) => e.target.select()} />
      <div className="cluster">
        <button
          type="button"
          className="btn btn-secondary"
          onClick={async () => {
            // Only the latest click reports. The clipboard can be refused (an
            // insecure origin, a denied permission): the link stays selectable
            // in the box above and the button just doesn't confirm.
            const attempt = copyAttempt.begin();
            setCopiedFor(null);
            try {
              await navigator.clipboard.writeText(link);
              if (!attempt.isCurrent()) return;
              setCopiedFor(link);
            } catch {
              /* refused: no confirmation */
            }
          }}
        >
          {copied ? p.recoveryLinkCopied : p.recoveryCopyLink}
        </button>
      </div>
    </div>
  );
}

/** Why `candidate` cannot be this account's recovery address, as far as the
 *  page can tell before sending (the vault checks every rule again). */
function recoveryRefusal(
  snap: ProtectedAccountSnapshot,
  owner: `0x${string}`,
  diamond: `0x${string}`,
  candidate: `0x${string}`,
): string | null {
  const p = copy.protection;
  const c = candidate.toLowerCase();
  if (c === owner.toLowerCase()) return p.recoverySelf;
  if (c === snap.vault?.toLowerCase() || c === diamond.toLowerCase()) return p.recoveryNotContract;
  if (c === snap.recovery?.inForce?.toLowerCase()) return p.recoveryAlreadyInForce;
  const roles = [
    ...(snap.signers ?? []).map((s) => s.signer),
    ...(snap.pendingSigners ?? []).map((s) => s.address),
    ...(snap.allowlist ?? []),
    ...(snap.pendingAllowlist ?? []).map((s) => s.address),
  ];
  if (roles.some((a) => a.toLowerCase() === c)) return p.recoveryHasRole;
  return null;
}

/** The owner's recovery-address step. */
function RecoveryAddressCard({ snap }: { snap: ProtectedAccountSnapshot }) {
  const p = copy.protection;
  const { address, walletChain } = useActiveChain();
  const { write } = useDiamondWrite();
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const [searchParams, setSearchParams] = useSearchParams();
  const proof = useMemo(() => parseRecoveryProof(searchParams), [searchParams]);
  const { busy, error, done, run } = useRunner();
  const nowSec = useNowSec();
  const [named, setNamed] = useState<`0x${string}` | null>(null);
  const [check, setCheck] = useState<string | null>(null);
  if (!address || !walletChain || !snap.record) return null;
  const record = snap.record;
  const rec = snap.recovery;
  const chainNow = chainNowOf(snap, nowSec);
  const vault = snap.vault;

  const dropLinkParams = () => {
    const next = new URLSearchParams(searchParams);
    for (const k of RECOVERY_LINK_PARAMS) next.delete(k);
    setSearchParams(next, { replace: true });
  };

  // What a request asks the vault for, worded before the owner signs.
  const firstWait = record.enabled
    ? days(2 * record.delaySeconds)
    : snap.delayBounds
      ? days(2 * snap.delayBounds.min)
      : null;
  const waitNote = rec?.inForce
    ? p.recoveryWaitChange(days(RECOVERY_CHANGE_WAIT_SECONDS))
    : firstWait
      ? p.recoveryWaitFirst(firstWait)
      : p.recoveryWaitFirstUnknown;

  async function createVault(flow: ReadGeneration) {
    await write(flow, 'getOrCreateUserVault', [address]);
  }

  /** Check the proof link against this owner and vault, then ask. */
  async function submitProof() {
    const flow = beginFlow();
    if (!proof || !vault || !publicClient || !walletChain || !address) return;
    setCheck(null);
    const sameChainAndAccount =
      proof.chainId === walletChain.chainId &&
      proof.vault.toLowerCase() === vault.toLowerCase() &&
      proof.account.toLowerCase() === address.toLowerCase() &&
      proof.diamond.toLowerCase() === walletChain.diamondAddress.toLowerCase();
    if (!sameChainAndAccount) return setCheck(p.recoveryProofWrongAccount);
    const refusal = recoveryRefusal(snap, address, walletChain.diamondAddress, proof.recovery);
    if (refusal) return setCheck(refusal);
    if (proof.expiry <= chainNow) return setCheck(p.recoveryProofExpired);
    let signer: string;
    try {
      signer = await recoverTypedDataAddress({ ...recoveryProofTypedData(proof), signature: proof.sig });
    } catch {
      return setCheck(p.recoveryProofBadSig);
    }
    if (signer.toLowerCase() !== proof.recovery.toLowerCase()) return setCheck(p.recoveryProofBadSig);
    const nonce = (await publicClient.readContract({
      address: vault,
      abi: VaipakamVaultImplementationABI as Abi,
      functionName: 'protectionNonce',
      args: [proof.recovery, VAULT_PURPOSE_RECOVERY_PROOF],
    })) as bigint;
    if (nonce !== proof.nonce) return setCheck(p.recoveryProofUsed);
    await run(async () => {
      await write(
        flow, 'protect',
        [recoveryCall('requestRecoveryAddress', [proof.recovery, directAuth(address), recoveryProofAuth(proof)])],
        { target: { address: vault, abi: VAULT_WRITE_ABI } },
      );
      dropLinkParams();
    });
  }

  const cancel = () =>
    run((flow) =>
      write(flow, 'protect', [recoveryCall('cancelRecoveryAddress', [directAuth(address)])], {
        target: { address: vault!, abi: VAULT_WRITE_ABI },
      }),
    );

  const requestLink = named
    ? protectionLink(recoveryRequestParams({ chainId: walletChain.chainId, account: address, recovery: named }))
    : null;
  const namedRefusal = named ? recoveryRefusal(snap, address, walletChain.diamondAddress, named) : null;
  // The vault refuses a request while the account is locked, except on a
  // recovered account, whose lock never lifts.
  const frozen = !rec?.recovered && record.locked;

  return (
    <section className="card" data-testid="recovery-address">
      <h2 className="card-title">{p.recoveryTitle}</h2>
      <p>{p.recoveryBody}</p>
      <p className="muted">{p.recoveryClawbackNotInApp}</p>
      {!vault ? (
        <div className="stack">
          <p>{p.recoveryNoVault}</p>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => run(createVault)}>
            {busy ? p.working : p.recoveryCreateVault}
          </button>
        </div>
      ) : !rec ? (
        <UnavailableState body={p.recoveryUnread} />
      ) : (
        <div className="stack">
          {rec.recovered ? <p className="banner banner-danger">{p.recoveryRecovered(rec.inForce ?? '—')}</p> : null}
          <p data-testid="recovery-in-force">
            {rec.inForce ? p.recoveryInForce(rec.inForce) : p.recoveryNone}
          </p>
          {rec.pending ? (
            <div className="item-row stack" data-testid="recovery-pending">
              <p>{p.recoveryPending(rec.pending, when(rec.pendingAt))}</p>
              {rec.inForce ? <p className="muted">{p.recoveryPendingKeepsCurrent}</p> : null}
              <div className="cluster">
                <button type="button" className="btn btn-secondary" disabled={busy} onClick={cancel}>
                  {p.recoveryCancel}
                </button>
              </div>
            </div>
          ) : null}
          {proof ? (
            <div className="stack" data-testid="recovery-proof-received">
              <h3>{p.recoveryProofReceivedTitle}</h3>
              <p>{p.recoveryProofReceived(proof.recovery)}</p>
              <p className="muted">{waitNote}</p>
              {rec.pending ? <p className="muted">{p.recoveryReplacesPending}</p> : null}
              {check ? (
                <div className="banner banner-danger" role="alert">
                  <span className="banner-body">{check}</span>
                </div>
              ) : null}
              <div className="cluster">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy || frozen}
                  onClick={() => void submitProof()}
                >
                  {busy ? p.working : p.recoverySubmit}
                </button>
                <button type="button" className="btn btn-secondary" disabled={busy} onClick={dropLinkParams}>
                  {p.recoveryDiscardProof}
                </button>
              </div>
            </div>
          ) : (
            <div className="stack">
              <h3>{rec.inForce || rec.pending ? p.recoveryChangeTitle : p.recoveryStepName}</h3>
              <AddressAction
                placeholder={p.recoveryAddressPlaceholder}
                label={p.recoveryMakeLink}
                disabled={busy || frozen}
                onSubmit={setNamed}
              />
              {namedRefusal ? (
                <p className="banner banner-danger" role="alert">
                  {namedRefusal}
                </p>
              ) : requestLink ? (
                <>
                  <p>{p.recoveryRequestLinkBody}</p>
                  <LinkBox label={p.recoveryRequestLinkLabel} link={requestLink} testId="recovery-request-link" />
                  <p className="muted">{waitNote}</p>
                </>
              ) : null}
            </div>
          )}
          {frozen ? <p className="muted">{p.recoveryFrozen}</p> : null}
        </div>
      )}
      <Feedback error={error} done={done} />
    </section>
  );
}

/** The recovery wallet's step: sign the proof for an account and hand back
 *  the link. */
function RecoveryProofCard() {
  const p = copy.protection;
  const { address, walletChain } = useActiveChain();
  const { data: walletClient } = useWalletClient({ chainId: walletChain?.chainId });
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const [searchParams] = useSearchParams();
  const request = useMemo(() => parseRecoveryRequest(searchParams), [searchParams]);
  const [typed, setTyped] = useState<`0x${string}` | undefined>();
  const account = request?.account ?? typed;
  const snap = useProtectedAccount(account);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [proofLink, setProofLink] = useState<{ link: string; expiry: bigint } | null>(null);
  if (!address || !walletChain) return null;
  const vault = snap.data?.vault ?? null;
  const wrongChain = request !== null && request.chainId !== walletChain.chainId;
  const wrongWallet = request !== null && request.recovery.toLowerCase() !== address.toLowerCase();
  const isSelf = account?.toLowerCase() === address.toLowerCase();

  async function sign() {
    const flow = beginFlow();
    if (!vault || !walletClient || !publicClient || !walletChain || !address) return;
    setBusy(true);
    setError(null);
    try {
      const [creationOwner, diamond, nonce, block] = await Promise.all([
        publicClient.readContract({ address: vault, abi: VaipakamVaultImplementationABI as Abi, functionName: 'vaultCreationOwner' }) as Promise<`0x${string}`>,
        publicClient.readContract({ address: vault, abi: VaipakamVaultImplementationABI as Abi, functionName: 'vaultDiamond' }) as Promise<`0x${string}`>,
        publicClient.readContract({
          address: vault,
          abi: VaipakamVaultImplementationABI as Abi,
          functionName: 'protectionNonce',
          args: [address, VAULT_PURPOSE_RECOVERY_PROOF],
        }) as Promise<bigint>,
        publicClient.getBlock(),
      ]);
      const expiry = block.timestamp + BigInt(RECOVERY_PROOF_LIFETIME_SECONDS);
      const req = { chainId: walletChain.chainId, vault, account: creationOwner, diamond, nonce, expiry };
      assertFiguresReadThroughWallet(walletClient, flow);
      const sig = await walletClient.signTypedData({ account: address, ...recoveryProofTypedData(req) });
      setProofLink({ link: protectionLink(recoveryProofParams({ ...req, recovery: address, sig })), expiry });
    } catch (err) {
      setError(captureTxError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card" data-testid="recovery-proof">
      <h2 className="card-title">{p.proofTitle}</h2>
      <p>{p.proofBody}</p>
      {request ? (
        <p>{p.proofRequested(request.account)}</p>
      ) : (
        <AddressAction placeholder={p.accountPlaceholder} label={p.loadAccount} disabled={busy} onSubmit={setTyped} />
      )}
      {!account ? null : wrongChain ? (
        <p className="banner banner-danger">{p.proofWrongChain}</p>
      ) : wrongWallet ? (
        <p className="banner banner-danger">{p.proofWrongWallet(request!.recovery)}</p>
      ) : isSelf ? (
        <p className="banner banner-danger">{p.recoverySelf}</p>
      ) : snap.isLoading ? (
        <p className="muted">{p.loading}</p>
      ) : snap.isError || !snap.data || snap.data.recordFailed ? (
        <UnavailableState body={p.unavailable} />
      ) : !vault ? (
        <p className="muted">{p.proofNoVault}</p>
      ) : proofLink ? (
        <div className="stack">
          <p>{p.proofLinkBody}</p>
          <LinkBox label={p.proofLinkLabel} link={proofLink.link} testId="recovery-proof-link" />
          <p className="muted">{p.proofExpires(formatDateTime(Number(proofLink.expiry)))}</p>
        </div>
      ) : (
        <button type="button" className="btn btn-primary" disabled={busy || !walletClient} onClick={() => void sign()}>
          {busy ? p.working : p.proofSign}
        </button>
      )}
      {error ? (
        <div className="banner banner-danger" role="alert">
          <span className="banner-body">{error}</span>
        </div>
      ) : null}
    </section>
  );
}

/** Enable form for an account with protection off. */
function EnableForm({ snap }: { snap: ProtectedAccountSnapshot }) {
  const { address, walletChain } = useActiveChain();
  const { write } = useDiamondWrite();
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const { busy, error, done, run } = useRunner();
  /** #3379 B2: the switch-on is the vault's. Like the retired Diamond entry,
   *  it first makes sure the wallet has a vault; then turns protection on at
   *  the vault, holds the position NFTs when asked, and applies the platform
   *  side. */
  async function enable(flow: ReadGeneration, delaySeconds: number, nfts: boolean) {
    if (!address || !walletChain || !publicClient) throw new Error(copy.errors.walletConnectFirst);
    let vault = snap.vault;
    if (!vault) {
      await write(flow, 'getOrCreateUserVault', [address]);
      vault = (await publicClient.readContract({
        address: walletChain.diamondAddress,
        abi: DIAMOND_ABI_VIEM,
        functionName: 'getUserVaultAddress',
        args: [address],
      })) as `0x${string}`;
    }
    await write(flow, 'protect', [protectionCall('enable', [delaySeconds, directAuth(address)])], {
      target: { address: vault, abi: VAULT_WRITE_ABI },
    });
    // The vault's switch-on applies its platform side in the same
    // transaction (Codex #3489 r16).
    if (nfts) await write(flow, 'lockPositionNfts', [address]);
  }
  const p = copy.protection;
  const bounds = snap.delayBounds ?? { min: 2 * DAY, max: 5 * DAY };
  const dayOptions: number[] = [];
  for (let d = Math.ceil(bounds.min / DAY); d <= Math.floor(bounds.max / DAY); d++) dayOptions.push(d);
  const [delay, setDelay] = useState(dayOptions.includes(3) ? 3 : dayOptions[0]);
  const [nfts, setNfts] = useState(true);
  // The vault refuses the switch-on until a recovery address is set, in
  // force or still waiting (#3246 part 2).
  const recoverySet = snap.recovery ? Boolean(snap.recovery.inForce || snap.recovery.pending) : null;
  return (
    <section className="card">
      <h2 className="card-title">{p.statusOff}</h2>
      <p>{p.offExplainer}</p>
      <p data-testid="protection-positions-note">{p.positionsNote}</p>
      <p className="muted">{p.watchNote}</p>
      <div className="cluster">
        <label htmlFor="enable-delay">{p.delayLabel}</label>
        <select id="enable-delay" className="input" value={delay} onChange={(e) => setDelay(Number(e.target.value))}>
          {dayOptions.map((d) => (
            <option key={d} value={d}>
              {p.delayDays(d)}
            </option>
          ))}
        </select>
      </div>
      <label className="cluster">
        <input type="checkbox" checked={nfts} onChange={(e) => setNfts(e.target.checked)} />{' '}
        {p.protectNftsLockLabel}
      </label>
      <button
        type="button"
        className="btn btn-primary"
        disabled={busy || recoverySet !== true}
        onClick={() => run((flow) => enable(flow, delay * DAY, nfts))}
      >
        {busy ? p.working : p.enable}
      </button>
      {recoverySet === null && snap.vault ? (
        <p className="muted">{p.enableRecoveryUnknown}</p>
      ) : recoverySet !== true ? (
        <p className="muted">{p.enableNeedsRecovery}</p>
      ) : null}
      <Feedback error={error} done={done} />
    </section>
  );
}

/** The wallet an account is proposed to move to: where the move stands and,
 *  once it may, its completion. Only that wallet completes it, which shows
 *  that its key works. */
function NomineeMove({
  account,
  snap,
  busy,
  onComplete,
}: {
  account: `0x${string}`;
  snap: ProtectedAccountSnapshot;
  busy: boolean;
  onComplete: () => void;
}) {
  const p = copy.protection;
  const nowSec = useNowSec();
  const move = snap.replacement!;
  const stage = replacementStage(move, snap.record!, account, snap.signers, chainNowOf(snap, nowSec));
  return (
    <div className="stack">
      <p>{p.moveNomineeBody}</p>
      <p role="status">
        {stage === 'scheduled' || stage === 'due'
          ? p.replacementReady(when(move.readyAt), when(move.lapsesAt))
          : stage === 'collecting'
            ? p.replacementLine(shortAddress(move.nominee), move.approvals, move.threshold)
            : stage === 'lapsed'
              ? p.replacementLapsed
              : stage === 'quorumLost'
                ? p.replacementQuorumLost
                : stage === 'nomineeIsSigner'
                  ? p.replacementNomineeIsSigner
                  : p.replacementStageUnknown}
      </p>
      {stage === 'due' ? (
        <>
          <p className="muted">{p.replacementAfterNote(days(snap.record!.delaySeconds))}</p>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={onComplete}>
            {p.finalizeReplacement}
          </button>
        </>
      ) : null}
    </div>
  );
}

/** The signer's entry: open another account's view. */
function SignerEntryCard() {
  const p = copy.protection;
  const [account, setAccount] = useState<`0x${string}` | undefined>();
  const snap = useProtectedAccount(account);
  const { address, walletChain } = useActiveChain();
  const { protect } = useProtectionWrites(snap.data?.vault ?? null);
  const { busy, error, done, run } = useRunner();
  const data = snap.data;
  const nowSec = useNowSec();
  const isSigner = Boolean(
    address && data?.signers?.some((s) => s.signer.toLowerCase() === address.toLowerCase()),
  );
  const nomination = address
    ? data?.pendingSigners?.find((r) => r.address.toLowerCase() === address.toLowerCase())
    : undefined;
  return (
    <section className="card">
      <h2 className="card-title">{p.signerViewTitle}</h2>
      <p>{p.signerViewBody}</p>
      <AddressAction placeholder={p.accountPlaceholder} label={p.loadAccount} disabled={false} onSubmit={setAccount} />
      {account && walletChain ? (
        <>
          <Feedback error={error} done={done} />
          {snap.isLoading ? (
            <p className="muted">{p.loading}</p>
          ) : snap.isError || !data || data.recordFailed ? (
            <UnavailableState body={p.unavailable} />
          ) : !data.supported ? (
            <UnavailableState body={p.unsupported} />
          ) : data.signers === null ? (
            <UnavailableState body={p.signerRoleUnknown} />
          ) : isSigner ? (
            data.record?.enabled ? (
              <AccountView account={account} snap={data} asSigner />
            ) : (
              <>
                <p className="muted">{p.statusOff}</p>
                {data.record ? <PayoutQueueWhileOff account={account} snap={data} /> : null}
              </>
            )
          ) : data.pendingSigners === null ? (
            <UnavailableState body={p.signerRoleUnknown} />
          ) : nomination && data.record ? (
            // An invited wallet that is not yet a signer: its own nomination,
            // with acceptance (only while not yet given) and withdrawal. The
            // account's owner applies the invitation once it has waited.
            <div className="stack">
              <p>{p.nomineeBody}</p>
              <PendingAdditions
                rows={[nomination]}
                now={chainNowOf(data, nowSec)}
                busy={busy}
                canCancel={() => true}
                onCancel={(a) => run((flow) => protect(flow, 'signerChange', [VAULT_SIGNER.cancel, a]))}
              />
              {nomination.accepted === false ? (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={() => run((flow) => protect(flow, 'signerChange', [VAULT_SIGNER.accept, address]))}
                >
                  {p.acceptRole}
                </button>
              ) : null}
            </div>
          ) : data.replacement === null ? (
            <UnavailableState body={p.replacementUnknown} />
          ) : address && data.record && data.replacement.nominee.toLowerCase() === address.toLowerCase() ? (
            <NomineeMove
              account={account}
              snap={data}
              busy={busy}
              onComplete={() => run((flow) => protect(flow, 'completeReplacement'))}
            />
          ) : (
            <p className="muted">{p.notSigner}</p>
          )}
        </>
      ) : null}
    </section>
  );
}

/** The account a controller manages after a replacement moved it. */
function RetiredAccountCard({ account }: { account: `0x${string}` }) {
  const p = copy.protection;
  const snap = useProtectedAccount(account);
  const data = snap.data;
  if (snap.isLoading) return <p className="muted">{p.loading}</p>;
  if (!data || snap.isError || data.recordFailed || !data.record) return <UnavailableState body={p.unavailable} />;
  return (
    <section className="card">
      <h2 className="card-title">{p.managedAccountTitle(shortAddress(account))}</h2>
      <AccountView account={account} snap={data} asSigner={false} />
      {/* The controller withdraws the retired account's assets here: the
          wallet's own depository card would act on the controller's vault. */}
      <DepositoryCard account={account} />
    </section>
  );
}

export function Protection() {
  const { isConnected, address } = useActiveChain();
  const snap = useProtectedAccount();
  const retired = useRetiredAccountsOf();
  const p = copy.protection;
  const data = snap.data;
  // A recovery wallet opening an owner's request link sees its signing step
  // first.
  const [searchParams] = useSearchParams();
  const hasRecoveryRequest = parseRecoveryRequest(searchParams) !== null;
  return (
    <div>
      <p>
        <Link to="/vault">← {copy.vault.title}</Link>
      </p>
      <h1 className="page-title">{p.title}</h1>
      <p className="page-lede">{p.lede}</p>
      {!isConnected || !address ? (
        <EmptyState icon={ShieldCheck} title={copy.wallet.connectFirst} />
      ) : snap.isLoading ? (
        <EmptyState icon={LoaderCircle} title={p.loading} />
      ) : !data || snap.isError ? (
        <UnavailableState body={p.unavailable} />
      ) : !data.supported ? (
        <UnavailableState body={p.unsupported} />
      ) : data.recordFailed || !data.record ? (
        <UnavailableState body={p.unavailable} />
      ) : (
        <div className="stack">
          {hasRecoveryRequest ? <RecoveryProofCard /> : null}
          <RecoveryAddressCard snap={data} />
          {data.record.enabled ? (
            <AccountView account={address} snap={data} asSigner={false} />
          ) : (
            <>
              <PayoutQueueWhileOff account={address} snap={data} />
              <LockWhileOff account={address} snap={data} />
              <EnableForm snap={data} />
            </>
          )}
          <OwnHolderLock snap={data} holder={address} />
          {(retired.data ?? []).map((account) => (
            <RetiredAccountCard key={account.toLowerCase()} account={account} />
          ))}
          {retired.isError ? <UnavailableState body={p.managedAccountUnknown} /> : null}
          <SignerEntryCard />
          {hasRecoveryRequest ? null : <RecoveryProofCard />}
        </div>
      )}
    </div>
  );
}
