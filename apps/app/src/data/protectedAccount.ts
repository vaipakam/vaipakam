/**
 * Protected account mode — the app's read of one account's protection state,
 * plus the pure classification the screens render from.
 *
 * Reads target the WALLET's chain (writes settle there) and are pinned to one
 * block, so the settings, the queue and the escape flag describe the same
 * moment and the block time is the clock every "due" comparison uses.
 *
 * Trust rules:
 *   - a Diamond that predates the protected-account facets reads as
 *     `supported: false` (missing-selector probe), never as "protection off";
 *   - a failed read of the account record marks the snapshot untrustworthy:
 *     the screens must not render controls over it, since "off" drawn over a
 *     failed read would invite enabling twice or hide a lock;
 *   - a failed read of the queue or a row is reported as unknown, never as
 *     an empty queue, because an empty list would hide a payout an attacker
 *     queued.
 */
import {
  protectedAccountFromVault,
  VAULT_PROTECTION_VIEWS_ABI,
  VAULT_REPLACEMENT_READS_ABI,
  type DiamondProtection,
  type VaultChangeDates,
  type VaultProtectionPending,
  type VaultProtectionState,
  type VaultReplacementTally,
  type VaultProtectionRecovery,
} from '@vaipakam/lib/protectedAccountView';
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import { BaseError, ContractFunctionRevertedError } from 'viem';
import { VAULT_CHANGE } from '@vaipakam/lib/vaultProtectionAuth';
import { formatRequestCode } from '@vaipakam/lib/requestCode';
import { DIAMOND_ABI_VIEM } from '../contracts/diamond';
import { VaipakamVaultImplementationABI } from '@vaipakam/contracts/abis';
import { useActiveChain } from '../chain/useActiveChain';
import { isMissingSelectorError } from '../contracts/preflights';
import { POSITION_NFT_ABI } from '../contracts/positionNft';

/** Row states as the contract numbers them. */
export const ROW_STATE = { Queued: 1, Released: 2, Cancelled: 3 } as const;

/** `LibVaipakam.AssetType` ordinals. */
export const ASSET_KIND = { ERC20: 0, ERC721: 1, ERC1155: 2 } as const;
export type AssetKind = (typeof ASSET_KIND)[keyof typeof ASSET_KIND];

/**
 * #3379 B2 — the record lives in the account's vault and is rebuilt here from
 * the vault's views (`protectionState`, `vaultOwner`, `protectionPending`)
 * and the Diamond's `getProtection` (`protectedAccountFromVault`).
 */
export interface ProtectedAccountRecord {
  enabled: boolean;
  locked: boolean;
  requireCosign: boolean;
  retired: boolean;
  delaySeconds: number;
  pendingDelay: number;
  pendingDelayAt: bigint;
  pendingDisableAt: bigint;
  pendingUnlockAt: bigint;
  pendingCosignOffAt: bigint;
  cooldownUntil: bigint;
  lockedAt: bigint;
  lockedBy: `0x${string}`;
  controller: `0x${string}`;
  /** #3204 — retired; a pending pin change is held by the VaultBeacon. */
  retiredPendingUnpinAt: bigint;
}

export interface PendingPayoutRow {
  id: bigint;
  /** Six-character code from the contract's 30 bits, or null if unread. */
  code: string | null;
  kind: number;
  state: number;
  cosigned: boolean;
  releaseAt: bigint;
  asset: `0x${string}`;
  recipient: `0x${string}`;
  tokenId: bigint;
  amount: bigint;
  /** The least of `amount` that has to arrive: a release that would bring
   *  less is refused. */
  leastArrives: bigint;
  /** Whether the release needs a co-signature, by the release's own rule
   *  (`payoutNeedsCosign`, Codex #3489 r2): the account's co-sign setting
   *  while it has a signer, or an unverified allowlisted destination (#3415).
   *  Null when that read failed. */
  needsCosign: boolean | null;
  /** Whether a release now would close the row without paying it
   *  (`payoutReleaseCancels`, the release's own rule). Null when unread. */
  endsUnpaid: boolean | null;
}

/** A change that waits: from when its owner may apply it, and the last moment
 *  it may be applied. Once that has passed it is gone and is asked again; the
 *  contracts then read it as none (0 and 0). */
export interface WaitingChange {
  readyAt: bigint;
  lapsesAt: bigint;
  /** The wait this change sets, for one that sets a wait. */
  seconds?: number;
}

/** The settings whose change waits at the account's vault, by the name of
 *  its `VAULT_CHANGE` kind. */
export type WaitingSetting = 'delay' | 'disable' | 'unlock' | 'replaceDelay' | 'claim' | 'positionUnlock';
export const WAITING_SETTINGS: readonly WaitingSetting[] = [
  'delay',
  'disable',
  'unlock',
  'replaceDelay',
  'claim',
  'positionUnlock',
];

/** The PositionNFT holder lock on an account's own tokens (#3205). `unlock`
 *  and `lower` are the wallet's own changes waiting at the token contract;
 *  an account whose vault decides (`vaultDecides`) asks there instead. */
export interface HolderLockState {
  locked: boolean;
  delay: bigint;
  unlock: WaitingChange | null;
  lowerDelay: bigint;
  lower: WaitingChange | null;
  /** The account's own vault holds the tokens now: the account is locked, or
   *  was replaced or recovered. */
  vaultHolds: boolean;
  /** The vault doesn't answer the token contract, so the tokens stay. */
  vaultUnread: boolean;
  /** The unlock is asked and applied at the vault. Null when unread. */
  vaultDecides: boolean | null;
}

export interface SignerEntry {
  signer: `0x${string}`;
  /** The signer's removal, while one waits. */
  removal: WaitingChange | null;
}

/** A waiting payout address or signer. One that has lapsed, or that a lock
 *  has ended, is not listed. */
export interface PendingAddition extends WaitingChange {
  address: `0x${string}`;
  /** Signer additions only: the nominee accepted from its own key. */
  accepted?: boolean;
}

export interface ReplacementState {
  nominee: `0x${string}`;
  proposedBy: `0x${string}`;
  /** From when the nominee may complete the move (0 = not yet approved), and
   *  the last moment it may. */
  readyAt: bigint;
  lapsesAt: bigint;
  round: number;
  /** Approvals by the signers active now (`vault.replacementTally()`). */
  approvals: number;
  threshold: number;
}

export interface RecoveryState {
  inForce: `0x${string}` | null;
  pending: `0x${string}` | null;
  pendingAt: bigint;
  recovered: boolean;
}

export interface ProtectedAccountSnapshot {
  supported: boolean;
  /** #3379 B2 — the account's vault, where its protected record lives and
   *  every protected-mode write is sent; null when it has none yet. */
  vault: `0x${string}` | null;
  /** The account record could not be read: render no controls. */
  recordFailed: boolean;
  record: ProtectedAccountRecord | null;
  signers: SignerEntry[] | null;
  allowlist: `0x${string}`[] | null;
  /** Null when unread: a waiting addition may then be missing. */
  pendingAllowlist: PendingAddition[] | null;
  pendingSigners: PendingAddition[] | null;
  payouts: PendingPayoutRow[] | null;
  /** Every setting change waiting at the vault; null when unread, so that a
   *  change nobody asked for is never left out in silence. */
  waiting: Partial<Record<WaitingSetting, WaitingChange>> | null;
  /** The account's PositionNFT holder lock (#3205); null when unread. */
  holderLock: HolderLockState | null;
  replacement: ReplacementState | null;
  escapeOpen: boolean | null;
  /** The vault is locked and the platform has not applied that lock yet: the
   *  vault's own hold stands, what waits on the platform is not cancelled
   *  there until `applyProtection` runs. False when nothing waits; null when
   *  unread. */
  platformWaits: boolean | null;
  /** Whether the protocol is paused; null when unread. */
  paused: boolean | null;
  /** When the emergency exit opens under this pause: 0 when none is coming (no
   *  manual pause), null when unread. */
  escapeOpensAt: bigint | null;
  delayBounds: { min: number; max: number } | null;
  /** #3246 part 2 — the recovery address (where a clawback pays): the one in
   *  force (null = none), a pending one and when it comes into force (0 =
   *  none), and whether the account was clawed back. Null when unread or the
   *  account has no vault yet. */
  recovery: RecoveryState | null;
  /** Block time of the pinned read. */
  chainNowSec: bigint;
  fetchedAtMs: number;
}

const ZERO = '0x0000000000000000000000000000000000000000';

/** The vault's `replacementProposal()`, positional. */
type ReplacementProposal = readonly [
  nominee: `0x${string}`,
  proposedBy: `0x${string}`,
  readyAt: bigint,
  round: number,
  lapsesAt: bigint,
];

/** A contract's pair of dates as a waiting change; 0 is none. */
const waitingChange = (readyAt: bigint, lapsesAt: bigint): WaitingChange | null =>
  BigInt(readyAt) === 0n ? null : { readyAt: BigInt(readyAt), lapsesAt: BigInt(lapsesAt) };

/** Chain time now, from the snapshot's block time plus elapsed wall time. */
export function chainNowOf(s: Pick<ProtectedAccountSnapshot, 'chainNowSec' | 'fetchedAtMs'>, nowSec: number): bigint {
  const elapsed = Math.max(0, nowSec - Math.floor(s.fetchedAtMs / 1000));
  return s.chainNowSec + BigInt(elapsed);
}

export type PayoutStatus = 'waiting' | 'due' | 'needsCosign' | 'cosignUnknown' | 'locked';

/** What a queued payout is waiting on, in the order the contract checks:
 *  the lock first, then the time, then the co-signature. Whether one is
 *  needed is the row's own answer alone: the account's setting is not a
 *  stand-in for it, because the contract may ask for one with the setting
 *  off (a destination that never verified itself). Unread, it is stated as
 *  unknown and the row is never called due. */
export function payoutStatus(
  row: Pick<PendingPayoutRow, 'releaseAt' | 'cosigned' | 'needsCosign'>,
  record: Pick<ProtectedAccountRecord, 'locked'>,
  chainNow: bigint,
): PayoutStatus {
  if (record.locked) return 'locked';
  if (chainNow < row.releaseAt) return 'waiting';
  // A co-signature that counts is in, so the answer makes no difference.
  if (row.cosigned) return 'due';
  if (row.needsCosign === null) return 'cosignUnknown';
  return row.needsCosign ? 'needsCosign' : 'due';
}

/**
 * Whether the platform still has something of the vault's posture to apply:
 * the step itself is tried. It runs only when there is something to do, and
 * says so by name when there is not; any other failure is no answer.
 */
export async function platformSideWaits(tryApply: () => Promise<unknown>): Promise<boolean | null> {
  try {
    await tryApply();
    return true;
  } catch (e) {
    const reverted =
      e instanceof BaseError
        ? (e.walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null)
        : null;
    return reverted?.data?.errorName === 'ChangeNotRequested' ? false : null;
  }
}

/**
 * What the connected signer may do about a payout's co-signature. The
 * contract keeps each signer's own signature, so one that is already in does
 * not close the row to another signer: it still matters if the first signer
 * leaves. `none` for a wallet that isn't a signer, a payout to that wallet
 * itself (the contract refuses it) or a row that needs no co-signature.
 */
export type CosignOffer = 'none' | 'unknown' | 'first' | 'another';

export function cosignOffer(
  row: Pick<PendingPayoutRow, 'cosigned' | 'needsCosign' | 'recipient'>,
  isSigner: boolean,
  wallet: string | undefined,
): CosignOffer {
  if (!isSigner || !wallet || sameAddress(row.recipient, wallet)) return 'none';
  if (row.needsCosign === null) return 'unknown';
  if (!row.needsCosign) return 'none';
  return row.cosigned ? 'another' : 'first';
}

/** Where a waiting change stands: still waiting, ready for its owner to
 *  apply, or lapsed (its last moment has passed; the contract refuses it). */
export function changeStatus(c: WaitingChange, chainNow: bigint): 'waiting' | 'ready' | 'lapsed' {
  if (chainNow < c.readyAt) return 'waiting';
  return chainNow > c.lapsesAt ? 'lapsed' : 'ready';
}

/** Whether `who` is the account's manager: the account itself, or its
 *  controller once a replacement retired it. */
export function isManager(account: string, record: ProtectedAccountRecord, who: string | undefined): boolean {
  if (!who) return false;
  const w = who.toLowerCase();
  if (record.retired) return record.controller.toLowerCase() === w;
  return account.toLowerCase() === w;
}

/** Whether `who` is one of the account's secondary signers, as read. */
export function isSignerOf(snap: Pick<ProtectedAccountSnapshot, 'signers'>, who: string | undefined): boolean {
  return Boolean(who && snap.signers?.some((s) => s.signer.toLowerCase() === who.toLowerCase()));
}

/**
 * Whether `who` may lock `account` now, by the vault's rule: its owner or a
 * signer while it is unlocked, and a signer again (`over`) while the lock is
 * the owner's own, since only a signer's lock stops the owner's wallet from
 * cancelling or redirecting a replacement.
 */
export function lockOffer(
  account: string,
  snap: Pick<ProtectedAccountSnapshot, 'record' | 'signers'>,
  who: string | undefined,
): 'lock' | 'over' | null {
  const record = snap.record;
  if (!record || !record.enabled) return null;
  const signer = isSignerOf(snap, who);
  if (!record.locked) return signer || isManager(account, record, who) ? 'lock' : null;
  return signer && !isSignerOf(snap, record.lockedBy) ? 'over' : null;
}

/**
 * Whether the connected wallet may put funds into its OWN account, the one
 * rule every funding surface reads (the depository card, the VPFI deposit):
 * the contract refuses each funding entry point from a wallet whose account
 * a replacement retired, so such a deposit is never offered, nor an approval
 * for one. `unread` until the account record is read; a Diamond without
 * protected account mode retires nothing, so it is `open`.
 */
export type OwnFundingVerdict =
  | { kind: 'unread' }
  | { kind: 'open' }
  | { kind: 'retired'; controller: `0x${string}` };

export function ownFundingVerdict(
  snap: Pick<ProtectedAccountSnapshot, 'supported' | 'recordFailed' | 'record'> | undefined,
  readFailed: boolean,
): OwnFundingVerdict {
  if (!snap || readFailed) return { kind: 'unread' };
  if (!snap.supported) return { kind: 'open' };
  if (snap.recordFailed || snap.record === null) return { kind: 'unread' };
  return snap.record.retired ? { kind: 'retired', controller: snap.record.controller } : { kind: 'open' };
}

/** #3934 (K3) — whether automated steps skip `snap`'s account: it is locked
 *  or replaced (`AutoLifecycleFacet._accountHeld`). `unknown` when the
 *  record could not be read. */
export function accountHold(
  snap: Pick<ProtectedAccountSnapshot, 'supported' | 'recordFailed' | 'record'> | undefined,
  readFailed: boolean,
): 'open' | 'held' | 'unknown' {
  if (!snap || readFailed) return 'unknown';
  if (!snap.supported) return 'open';
  if (snap.recordFailed || snap.record === null) return 'unknown';
  return snap.record.locked || snap.record.retired ? 'held' : 'open';
}

/** The contract's cap on an account's open payout rows; a full queue
 *  refuses a new withdrawal. */
export const MAX_OPEN_ROWS = 16;

type RouteSnap = Pick<ProtectedAccountSnapshot, 'supported' | 'recordFailed' | 'record' | 'payouts'>;

/** One account as the vault-manager rule reads it: its address and its
 *  snapshot. */
export interface RouteAccount {
  address?: string;
  snap: RouteSnap | undefined;
  readFailed: boolean;
}

/** The controller of a retired account, when it is not `wallet`: the one
 *  who manages (and alone withdraws from) that account's vault. */
function managerOther(r: { retired: boolean; controller: string }, wallet: string | undefined): string | null {
  return r.retired && !sameAddress(r.controller, wallet) ? r.controller : null;
}

const sameAddress = (a?: string, b?: string) => Boolean(a && b && a.toLowerCase() === b.toLowerCase());

/** Who manages each read account's vault, for `wallet`'s outcome text: the
 *  controller of a retired account when it is not `wallet`, else null. */
export function vaultManagerLookup(accounts: readonly RouteAccount[], wallet: string | undefined) {
  return (account: string): string | null => {
    const a = accounts.find((x) => sameAddress(x.address, account));
    const r = a?.snap?.record;
    return r ? managerOther(r, wallet) : null;
  };
}

export function hasReplacement(r: ReplacementState | null): boolean {
  return Boolean(r && r.nominee.toLowerCase() !== ZERO);
}

/** The fewest active secondary signers a signer-led replacement needs
 *  (`LibProtectedAccount.MIN_RECOVERY_SIGNERS`). */
export const MIN_RECOVERY_SIGNERS = 3;

/**
 * Where an open replacement proposal stands, by the rule the vault's
 * `completeReplacement` applies:
 * - `collecting`: a signer-led proposal still gathering its majority;
 * - `quorumLost`: it reached its majority once, but the signers active NOW
 *   no longer give it one (too few signers, or too few of the current
 *   signers approve), so completion would be refused;
 * - `nomineeIsSigner`: the nominee has since become a signer, which the
 *   contract refuses at completion;
 * - `scheduled`: it will be completable from `readyAt`;
 * - `due`: completable now, by the new wallet itself, until `lapsesAt`;
 * - `lapsed`: its last moment has passed.
 * A proposal by the account's manager needs no signer approval.
 * `null` when the signer list could not be read: the stage is unknown.
 */
export type ReplacementStage = 'collecting' | 'quorumLost' | 'nomineeIsSigner' | 'scheduled' | 'due' | 'lapsed';

export function replacementStage(
  repl: ReplacementState,
  record: ProtectedAccountRecord,
  account: string,
  signers: SignerEntry[] | null,
  chainNow: bigint,
): ReplacementStage | null {
  if (signers === null) return null;
  const nominee = repl.nominee.toLowerCase();
  if (signers.some((x) => x.signer.toLowerCase() === nominee)) return 'nomineeIsSigner';
  const manager = (record.retired ? record.controller : account).toLowerCase();
  const bySigner = repl.proposedBy.toLowerCase() !== manager;
  if (bySigner && (signers.length < MIN_RECOVERY_SIGNERS || repl.approvals < repl.threshold)) {
    return repl.readyAt > 0n ? 'quorumLost' : 'collecting';
  }
  if (repl.readyAt === 0n) return 'collecting';
  const at = changeStatus(repl, chainNow);
  return at === 'waiting' ? 'scheduled' : at === 'ready' ? 'due' : 'lapsed';
}

/**
 * Reads `account`'s protection state (default: the connected wallet).
 * Pass another account to act on it as one of its secondary signers.
 */
export function useProtectedAccount(account?: `0x${string}`) {
  const { address } = useActiveChain();
  const options = useProtectedAccountQueryOptions();
  return useQuery(options(account ?? address ?? undefined));
}

function useProtectedAccountQueryOptions() {
  const { walletChain, onSupportedChain } = useActiveChain();
  const chainId = walletChain?.chainId;
  const publicClient = usePublicClient({ chainId });
  return (target: `0x${string}` | undefined) => ({
    queryKey: ['protectedAccount', chainId, target?.toLowerCase()],
    enabled: Boolean(publicClient) && Boolean(target) && onSupportedChain && Boolean(walletChain?.diamondAddress),
    refetchInterval: 30_000,
    queryFn: async (): Promise<ProtectedAccountSnapshot> => {
      const diamond = walletChain!.diamondAddress;
      const surface = walletChain!.positionNft;
      const block = await publicClient!.getBlock();
      const fetchedAtMs = Date.now();
      const read = <T,>(functionName: string, args: readonly unknown[] = []) =>
        publicClient!.readContract({
          address: diamond,
          abi: DIAMOND_ABI_VIEM,
          functionName,
          args: args as unknown[],
          blockNumber: block.number,
        }) as Promise<T>;
      const soft = async <T,>(p: Promise<T>): Promise<T | null> => {
        try {
          return await p;
        } catch {
          return null;
        }
      };

      const base: ProtectedAccountSnapshot = {
        supported: true,
        vault: null,
        recordFailed: false,
        record: null,
        signers: null,
        allowlist: null,
        pendingAllowlist: null,
        pendingSigners: null,
        payouts: null,
        waiting: null,
        holderLock: null,
        replacement: null,
        escapeOpen: null,
        platformWaits: null,
        paused: null,
        escapeOpensAt: null,
        delayBounds: null,
        recovery: null,
        chainNowSec: block.timestamp,
        fetchedAtMs,
      };

      // #3379 B2: the record is the vault's; the Diamond names the vault and
      // holds the co-sign setting.
      const readVault = <T,>(vault: `0x${string}`, functionName: string, args: readonly unknown[] = []) =>
        publicClient!.readContract({
          address: vault,
          abi: VaipakamVaultImplementationABI,
          functionName,
          args: args as unknown[],
          blockNumber: block.number,
        }) as Promise<T>;
      // What waits there, the signers and payout addresses one by one, and the
      // replacement: the vault answers these too, from its own reads.
      const readVaultViews = <T,>(vault: `0x${string}`, functionName: string, args: readonly unknown[] = []) =>
        publicClient!.readContract({
          address: vault,
          abi: VAULT_PROTECTION_VIEWS_ABI,
          functionName,
          args: args as unknown[],
          blockNumber: block.number,
        }) as Promise<T>;
      /** `kind`'s waiting change, null when none waits, undefined unread. */
      const waitingAt = async (vault: `0x${string}`, kind: number, who: `0x${string}` = ZERO) => {
        const d = await soft(readVaultViews<VaultChangeDates>(vault, 'changeDates', [kind, who]));
        if (!d) return undefined;
        return waitingChange(d[0], d[1]);
      };
      let protection: DiamondProtection;
      try {
        protection = await read<DiamondProtection>('getProtection', [target]);
      } catch (e) {
        if (isMissingSelectorError(e)) return { ...base, supported: false, paused: await soft(read<boolean>('paused')) };
        return { ...base, recordFailed: true };
      }
      const vault = protection[0].toLowerCase() === ZERO ? null : protection[0];
      let state: VaultProtectionState | null = null;
      let owner: `0x${string}` | null = null;
      let pendingSettings: VaultProtectionPending | null = null;
      if (vault !== null) {
        try {
          [state, owner, pendingSettings] = await Promise.all([
            readVault<VaultProtectionState>(vault, 'protectionState'),
            readVault<`0x${string}`>(vault, 'vaultOwner'),
            readVaultViews<VaultProtectionPending>(vault, 'protectionPending'),
          ]);
        } catch {
          return { ...base, vault, recordFailed: true };
        }
      }
      const record: ProtectedAccountRecord = protectedAccountFromVault(target!, protection, state, owner, pendingSettings);
      const signerAddrs: `0x${string}`[] | null = state ? [...state[5]] : vault === null ? [] : null;
      const allowlist: `0x${string}`[] | null = state ? [...state[6]] : vault === null ? [] : null;

      const none = <T,>(v: T) => Promise.resolve(v);
      const readNft = <T,>(functionName: string) =>
        soft(
          publicClient!.readContract({
            address: surface.nft,
            abi: POSITION_NFT_ABI,
            functionName,
            args: [target!],
            blockNumber: block.number,
          }) as Promise<T>,
        );
      const [
        payoutIds,
        lockRaw,
        hold,
        vaultDecides,
        repl,
        escapeOpen,
        paused,
        opensAt,
        bounds,
        pending,
        tally,
        recoveryRaw,
        settingsRaw,
        replaceDelay,
        claim,
        platformWaits,
      ] = await Promise.all([
        soft(read<bigint[]>('getPendingPayoutIds', [target])),
        readNft<readonly [boolean, bigint, bigint, bigint, bigint, bigint, bigint]>('lockOf'),
        readNft<readonly [held: boolean, ownLock: boolean, vaultHolds: boolean, vaultUnread: boolean]>('holdOf'),
        readNft<boolean>('vaultDecides'),
        vault === null
          ? none([ZERO, ZERO, 0n, 0, 0n] as ReplacementProposal)
          : soft(readVaultViews<ReplacementProposal>(vault, 'replacementProposal')),
        soft(read<boolean>('isEscapeOpen')),
        soft(read<boolean>('paused')),
        soft(read<bigint>('escapeOpensAt')),
        soft(read<readonly [bigint, bigint]>('getProtectedDelayBounds')),
        vault === null
          ? none([[], []] as unknown as readonly [readonly `0x${string}`[], readonly `0x${string}`[]])
          : soft(readVaultViews<readonly [readonly `0x${string}`[], readonly `0x${string}`[]]>(vault, 'pendingAdditions')),
        vault === null ? none([0n, 0n] as VaultReplacementTally) : soft(readVaultViews<VaultReplacementTally>(vault, 'replacementTally')),
        vault === null ? none(null) : soft(readVault<VaultProtectionRecovery>(vault, 'protectionRecovery')),
        vault === null
          ? none([] as (WaitingChange | null | undefined)[])
          : Promise.all(WAITING_SETTINGS.map((k) => waitingAt(vault, VAULT_CHANGE[k]))),
        vault === null
          ? none(null)
          : soft(
              publicClient!.readContract({
                address: vault,
                abi: VAULT_REPLACEMENT_READS_ABI,
                functionName: 'replacementDelayState',
                blockNumber: block.number,
              }) as Promise<readonly [inForce: number, wait: bigint, pending: number, pendingAt: bigint]>,
            ),
        vault === null
          ? none(null)
          : soft(readVaultViews<readonly [allowed: boolean, wait: number, pendingWait: number]>(vault, 'protectionRecoveryClaim')),
        record.locked
          ? platformSideWaits(() =>
              publicClient!.simulateContract({
                address: diamond,
                abi: DIAMOND_ABI_VIEM,
                functionName: 'applyProtection',
                args: [target!],
                account: target!,
                blockNumber: block.number,
              }),
            )
          : none(false),
      ]);

      // A list is known only if EVERY entry under it read: a partial queue
      // would hide the one row that matters.
      const all = async <T,>(ps: Promise<T | null>[]): Promise<T[] | null> => {
        const out = await Promise.all(ps);
        return out.some((x) => x === null) ? null : (out as T[]);
      };

      const signers = signerAddrs
        ? await all(
            signerAddrs.map(async (signer) => {
              const c = await soft(
                readVaultViews<{ removeAt: bigint; lapsesAt: bigint }>(vault!, 'signerEntry', [signer]),
              );
              return c ? { signer, removal: waitingChange(c.removeAt, c.lapsesAt) } : null;
            }),
          )
        : null;

      // Each pending addition's timing is in its vault entry.
      const pendAllow = pending
        ? await all(
            pending[0].map(async (address) => {
              const e = await soft(
                readVaultViews<{ readyAt: bigint; lapsesAt: bigint }>(vault!, 'allowEntry', [address]),
              );
              return e ? { address, readyAt: BigInt(e.readyAt), lapsesAt: BigInt(e.lapsesAt) } : null;
            }),
          )
        : null;
      const pendSign = pending
        ? await all(
            pending[1].map(async (address) => {
              const e = await soft(
                readVaultViews<{ addAt: bigint; lapsesAt: bigint; accepted: boolean }>(vault!, 'signerEntry', [address]),
              );
              return e
                ? { address, readyAt: BigInt(e.addAt), lapsesAt: BigInt(e.lapsesAt), accepted: e.accepted }
                : null;
            }),
          )
        : null;

      const code = async (id: bigint) => {
        const c = await soft(read<number>('requestCode', [id]));
        return c === null ? null : formatRequestCode(c);
      };

      const payouts = payoutIds
        ? await all(
            payoutIds.map(async (id) => {
              const r = await soft(
                read<Omit<PendingPayoutRow, 'id' | 'code'> & { user: string; delivered: bigint }>('getPendingPayout', [
                  id,
                ]),
              );
              if (!r) return null;
              const [needs, endsUnpaid] = await Promise.all([
                soft(read<boolean>('payoutNeedsCosign', [id])),
                soft(read<boolean>('payoutReleaseCancels', [id])),
              ]);
              return {
                id,
                needsCosign: needs,
                endsUnpaid,
                code: await code(id),
                kind: Number(r.kind),
                state: Number(r.state),
                cosigned: r.cosigned,
                releaseAt: BigInt(r.releaseAt),
                asset: r.asset,
                recipient: r.recipient,
                tokenId: r.tokenId,
                amount: r.amount,
                leastArrives: r.leastArrives,
              };
            }),
          )
        : null;

      return {
        ...base,
        vault,
        record: {
          ...record,
          delaySeconds: Number(record.delaySeconds),
          pendingDelay: Number(record.pendingDelay),
        },
        signers,
        allowlist,
        pendingAllowlist: pendAllow,
        pendingSigners: pendSign,
        payouts: payouts?.sort((a, b) => (a.releaseAt < b.releaseAt ? -1 : 1)) ?? null,
        waiting: settingsRaw.some((w) => w === undefined)
          ? null
          : Object.fromEntries(
              WAITING_SETTINGS.flatMap((k, i) => {
                const change = settingsRaw[i];
                if (!change) return [];
                const seconds =
                  k === 'delay' ? record.pendingDelay : k === 'replaceDelay' ? replaceDelay?.[2] : k === 'claim' ? claim?.[2] : undefined;
                return [[k, seconds === undefined ? change : { ...change, seconds: Number(seconds) }] as const];
              }),
            ),
        holderLock: lockRaw && hold
          ? {
              locked: lockRaw[0],
              delay: BigInt(lockRaw[1]),
              unlock: waitingChange(lockRaw[2], lockRaw[5]),
              lowerDelay: BigInt(lockRaw[3]),
              lower: waitingChange(lockRaw[4], lockRaw[6]),
              vaultHolds: hold[2],
              vaultUnread: hold[3],
              vaultDecides,
            }
          : null,
        replacement: repl && tally
          ? {
              nominee: repl[0],
              proposedBy: repl[1],
              readyAt: BigInt(repl[2]),
              round: Number(repl[3]),
              lapsesAt: BigInt(repl[4]),
              approvals: Number(tally[0]),
              threshold: Number(tally[1]),
            }
          : null,
        escapeOpen,
        platformWaits,
        paused,
        escapeOpensAt: opensAt === null ? null : BigInt(opensAt),
        delayBounds: bounds ? { min: Number(bounds[0]), max: Number(bounds[1]) } : null,
        recovery: recoveryRaw
          ? {
              inForce: recoveryRaw[0].toLowerCase() === ZERO ? null : recoveryRaw[0],
              pending: recoveryRaw[1].toLowerCase() === ZERO ? null : recoveryRaw[1],
              pendingAt: BigInt(recoveryRaw[2]),
              recovered: recoveryRaw[3],
            }
          : null,
      };
    },
  });
}

/**
 * Every retired account the connected wallet now manages (it became each
 * one's controller through a replacement; a wallet may manage several), or
 * an empty list. Undefined while unread; a failed read is an error state,
 * never "none". Read again on a timer: another wallet's step can add an
 * account, and nothing in this app tells of it.
 */
export function useRetiredAccountsOf() {
  const { address, walletChain, onSupportedChain } = useActiveChain();
  const chainId = walletChain?.chainId;
  const publicClient = usePublicClient({ chainId });
  return useQuery({
    queryKey: ['protectedAccount', 'retiredAccountsOf', chainId, address?.toLowerCase()],
    enabled: Boolean(publicClient) && Boolean(address) && onSupportedChain && Boolean(walletChain?.diamondAddress),
    refetchInterval: 60_000,
    queryFn: async (): Promise<readonly `0x${string}`[]> => {
      try {
        return (await publicClient!.readContract({
          address: walletChain!.diamondAddress,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'getRetiredAccountsOf',
          args: [address],
        })) as readonly `0x${string}`[];
      } catch (e) {
        if (isMissingSelectorError(e)) return [];
        throw e;
      }
    },
  });
}
