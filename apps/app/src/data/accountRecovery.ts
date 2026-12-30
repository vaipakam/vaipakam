/**
 * Recovering an account whose key someone else may have: what the page at
 * /vault/recover-account reads and decides.
 *
 * The rules are the contracts' own (`VaultRecovery.clawback`,
 * `RecoveryClawbackFacet`, `OfferCancelFacet`, `LendingBalanceFacet`,
 * `StandingInstructionFacet`):
 *   - a clawback is sent by the owner's wallet or a signer, pays only the
 *     recovery address in force, and is final;
 *   - after it, anyone may send on what arrives, and may bring back what was
 *     set aside, always into the account's own vault first;
 *   - no caller names a destination in any of these.
 *
 * Every read is of the wallet's own network, since the steps settle there. A
 * read that fails is reported as unknown and keeps its step off.
 */
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import { erc20Abi, parseEventLogs, type Log, type PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { VAULT_PROTECTION_VIEWS_ABI } from '@vaipakam/lib/protectedAccountView';
import { useActiveChain } from '../chain/useActiveChain';
import { signalAware } from '../chain/railHealth';
import {
  ASSET_KIND,
  changeStatus,
  isManager,
  isSignerOf,
  MIN_RECOVERY_SIGNERS,
  type AssetKind,
  type PendingPayoutRow,
  type ProtectedAccountRecord,
  type ProtectedAccountSnapshot,
  type WaitingChange,
} from './protectedAccount';
import { readReserveRows, reserveBorrowingIds, type ReserveRow } from './autoExtend';
import { nftKindOf } from './vault';
import { readOwnListing } from './recoverySource';

type Address = `0x${string}`;

/** Every read here shares this root with the account record, so one
 *  invalidation after a step refreshes them all (`useRunner`). */
const ROOT = 'protectedAccount';
const REFRESH_MS = 30_000;

/** `RecoveryClawbackFacet.MAX_ASSETS`: the most assets one signature moves. */
export const MAX_ASSETS_PER_SEND = 32;

const same = (a: string | null | undefined, b: string | null | undefined) =>
  Boolean(a && b && a.toLowerCase() === b.toLowerCase());

// ─── The connected wallet's role ─────────────────────────────────────────

/** What the connected wallet is to the account:
 *  - `owner`: the account's own wallet; `newWallet`: the wallet a completed
 *    move gave it to;
 *  - `formerOwner`: the account's own wallet after such a move;
 *  - `signer`: one of its secondary signers;
 *  - `recovery`: its recovery address, which receives and can't act;
 *  - `none`: no role; `unknown`: the signers could not be read. */
export type AccountRole = 'owner' | 'newWallet' | 'formerOwner' | 'signer' | 'recovery' | 'none' | 'unknown';

export function accountRole(
  account: string,
  snap: Pick<ProtectedAccountSnapshot, 'record' | 'signers' | 'recovery'>,
  who: string | undefined,
): AccountRole {
  if (!who || !snap.record) return 'unknown';
  if (isManager(account, snap.record, who)) return snap.record.retired ? 'newWallet' : 'owner';
  if (isSignerOf(snap, who)) return 'signer';
  if (snap.signers === null) return 'unknown';
  if (same(snap.recovery?.inForce, who)) return 'recovery';
  return same(account, who) ? 'formerOwner' : 'none';
}

/** The account's owner wallet in force: its own, or the wallet a completed
 *  move gave it to. */
export const ownerInForce = (account: Address, record: ProtectedAccountRecord | null): Address =>
  record?.retired ? record.controller : account;

/** Whether that role may lock the account or send its balance out. */
export const mayGuard = (role: AccountRole): boolean => role === 'owner' || role === 'newWallet' || role === 'signer';

// ─── Where the account stands ────────────────────────────────────────────

/** `off`: protection is off, so there is no clawback; the vault may be locked.
 *  `open`: on and unlocked. `locked`. `recovered`: clawed back, for good. */
export type RecoveryStage = 'noVault' | 'off' | 'open' | 'locked' | 'recovered' | 'unread';

export function recoveryStage(
  snap: Pick<ProtectedAccountSnapshot, 'record' | 'recovery' | 'vault' | 'recordFailed'>,
): RecoveryStage {
  if (snap.recordFailed || !snap.record) return 'unread';
  if (snap.vault === null) return 'noVault';
  if (snap.recovery === null) return 'unread';
  if (snap.recovery.recovered) return 'recovered';
  if (!snap.record.enabled) return 'off';
  return snap.record.locked ? 'locked' : 'open';
}

/** The unlock waiting on the account, its last date not yet past: null when
 *  none is, undefined when the waiting changes could not be read. */
export function openUnlock(snap: Pick<ProtectedAccountSnapshot, 'waiting'>, chainNow: bigint): WaitingChange | null | undefined {
  if (snap.waiting === null) return undefined;
  const unlock = snap.waiting.unlock;
  return unlock && changeStatus(unlock, chainNow) !== 'lapsed' ? unlock : null;
}

/** The earliest the owner's key could end the lock: when an unlock already
 *  asked for can be applied, else one delay from now (from the end of a new
 *  wallet's cool-down, while that runs). */
export function earliestUnlock(
  record: Pick<ProtectedAccountRecord, 'cooldownUntil' | 'delaySeconds'>,
  unlock: WaitingChange | null,
  chainNow: bigint,
): bigint {
  if (unlock) return unlock.readyAt;
  const from = record.cooldownUntil > chainNow ? record.cooldownUntil : chainNow;
  return from + BigInt(record.delaySeconds);
}

/** Whether the account's signers are enough to move it to a new wallet, so
 *  that this is said first after a lock; null when they could not be read. */
export function signersCanMove(snap: Pick<ProtectedAccountSnapshot, 'signers'>): boolean | null {
  return snap.signers === null ? null : snap.signers.length >= MIN_RECOVERY_SIGNERS;
}

// ─── What refuses a send ─────────────────────────────────────────────────

/** `SanctionsRead`: 0 clean, 1 flagged, 2 can't be read. */
type Screen = number;

export interface RecoveryGates {
  paused: boolean;
  escapeOpen: boolean;
  /** When the escape route opens under this pause; 0 = it doesn't. */
  escapeOpensAt: bigint;
  /** No screen is set on this network. */
  screenOff: boolean;
  /** The owner wallet's own listing: both sends refuse a flagged one. */
  owner: Screen;
  recovery: Screen;
  /** The recovery address is refused as a payee (what a clawback asks). */
  recoveryBarred: boolean;
  /** The connected wallet, when it is not the owner wallet: clean otherwise,
   *  since the contract then asks the owner's listing alone. */
  caller: Screen;
  callerBarred: boolean;
}

export type SendBlock =
  | { kind: 'unread' }
  | { kind: 'paused'; opensAt: bigint }
  | { kind: 'recoveryFlagged' }
  | { kind: 'ownerFlagged' }
  | { kind: 'callerFlagged' }
  | { kind: 'screenUnread' };

/** Why a clawback (`clawback`) or a later send (`sweep`) would be refused
 *  now, or null. A clawback goes ahead while the screen can't be read; a
 *  sweep does not. */
export function sendBlock(step: 'clawback' | 'sweep', g: RecoveryGates | undefined): SendBlock | null {
  if (!g) return { kind: 'unread' };
  if (g.paused && !g.escapeOpen) return { kind: 'paused', opensAt: g.escapeOpensAt };
  if (!g.screenOff && g.owner === 1) return { kind: 'ownerFlagged' };
  if (step === 'clawback') {
    if (g.recoveryBarred) return { kind: 'recoveryFlagged' };
    if (g.callerBarred) return { kind: 'callerFlagged' };
    return null;
  }
  if (g.screenOff) return null;
  if (g.recovery === 1) return { kind: 'recoveryFlagged' };
  if (g.caller === 1) return { kind: 'callerFlagged' };
  if (g.owner !== 0 || g.recovery !== 0 || g.caller !== 0) return { kind: 'screenUnread' };
  return null;
}

const ZERO = '0x0000000000000000000000000000000000000000';

/** `owner`: the owner wallet in force (the account's own, or the one it was
 *  moved to). */
export function useRecoveryGates(owner: Address, recovery: Address | null) {
  const { walletChain, address } = useActiveChain();
  const chainId = walletChain?.chainId;
  const client = usePublicClient({ chainId });
  return useQuery({
    queryKey: [ROOT, 'recoveryGates', chainId, owner.toLowerCase(), recovery?.toLowerCase(), address?.toLowerCase()],
    enabled: Boolean(client && walletChain && address && recovery),
    refetchInterval: signalAware(REFRESH_MS),
    queryFn: async (): Promise<RecoveryGates> => {
      const blockNumber = await client!.getBlockNumber();
      const read = <T,>(functionName: string, args: readonly unknown[] = []) =>
        client!.readContract({
          address: walletChain!.diamondAddress,
          abi: DIAMOND_ABI_VIEM,
          functionName,
          args: args as unknown[],
          blockNumber,
        }) as Promise<T>;
      const [paused, escapeOpen, escapeOpensAt, oracle, rec, recBarred, caller, callerBarred] = await Promise.all([
        read<boolean>('paused'),
        read<boolean>('isEscapeOpen'),
        read<bigint>('escapeOpensAt'),
        read<Address>('getSanctionsOracle'),
        read<number>('sanctionsStatus', [recovery]),
        read<boolean>('isRecipientBarred', [recovery]),
        read<number>('sanctionsStatus', [address]),
        read<boolean>('isRecipientBarred', [address]),
      ]);
      const screenOff = same(oracle, ZERO);
      // Both sends ask the owner's listing on the platform's own list alone.
      const ownerScreen: Screen = await readOwnListing(client!, oracle, owner, blockNumber);
      const byOwner = same(owner, address);
      return {
        paused,
        escapeOpen,
        escapeOpensAt: BigInt(escapeOpensAt),
        screenOff,
        owner: ownerScreen,
        recovery: Number(rec),
        recoveryBarred: recBarred,
        caller: byOwner ? 0 : Number(caller),
        callerBarred: !byOwner && callerBarred,
      };
    },
  });
}

/** Whether a recovery claim is open on the account: a lock ends it. Null
 *  when it could not be read. */
export function useRecoveryClaimOpen(vault: Address | null) {
  const { walletChain } = useActiveChain();
  const client = usePublicClient({ chainId: walletChain?.chainId });
  return useQuery({
    queryKey: [ROOT, 'recoveryClaim', walletChain?.chainId, vault?.toLowerCase()],
    enabled: Boolean(client && vault),
    refetchInterval: signalAware(REFRESH_MS),
    queryFn: async (): Promise<boolean> => {
      const claim = (await client!.readContract({
        address: vault!,
        abi: VAULT_PROTECTION_VIEWS_ABI,
        functionName: 'protectionRecoveryClaim',
      })) as readonly [boolean, number, number, bigint, Address, bigint, bigint, bigint, bigint];
      // `requestedAt`: 0 = none open.
      return BigInt(claim[5]) !== 0n;
    },
  });
}

// ─── The account's assets ────────────────────────────────────────────────

/** `VaultOutflowTypes.ClawbackAsset`. */
export interface ClawbackAsset {
  kind: AssetKind;
  asset: Address;
  tokenId: bigint;
}

export interface RecoverableAsset extends ClawbackAsset {
  /** Null when the token didn't answer: amounts are then in raw units. */
  symbol: string | null;
  decimals: number | null;
  /** What a send would move of it now; null when the chain could not read
   *  it, and a send then passes this asset over. */
  movable: bigint | null;
  /** What a waiting payout holds of it: the lock cancels the payout, so the
   *  clawback moves this too. */
  queued: bigint;
  /** What the account keeps ready to use at once. It is no part of `movable`
   *  while the account is unlocked; the lock ends it, so the clawback that
   *  locks moves this too. */
  ready: bigint;
  /** What the vault holds of it for the account in all. */
  held: bigint;
}

export interface RecoverableAssets {
  rows: RecoverableAsset[];
  /** NFT collections the vault was credited with: the contract lists no
   *  token numbers, so each has to be named by hand. */
  collections: { asset: Address; kind: AssetKind }[];
  /** Listed assets beyond the ones read. */
  more: number;
}

const PAGE = 100n;
/** The most listed assets one page reads. */
export const MAX_LISTED_ASSETS = 500;

export const assetKey = (a: ClawbackAsset) => `${a.kind}:${a.asset.toLowerCase()}:${a.tokenId}`;

/** What one send moves of an asset: free now, plus, when the send is the first
 *  clawback (`cancelsPayouts`), what waiting payouts hold and what was kept
 *  ready, since the contract cancels the one and ends the other before it
 *  sizes the send; never more than is held. Nothing of an asset whose amount
 *  could not be read. */
export function sendable(
  row: Pick<RecoverableAsset, 'movable' | 'queued' | 'ready' | 'held'>,
  cancelsPayouts: boolean,
): bigint {
  if (row.movable === null) return 0n;
  const all = row.movable + (cancelsPayouts ? row.queued + row.ready : 0n);
  return all > row.held && row.held > 0n ? row.held : all;
}

/** The assets of the next signature (at most {@link MAX_ASSETS_PER_SEND}),
 *  and how many more need another one. */
export function nextBatch(
  rows: readonly RecoverableAsset[],
  cancelsPayouts: boolean,
): { batch: ClawbackAsset[]; left: number } {
  const all = rows.filter((r) => sendable(r, cancelsPayouts) > 0n);
  return {
    batch: all.slice(0, MAX_ASSETS_PER_SEND).map(({ kind, asset, tokenId }) => ({ kind, asset, tokenId })),
    left: Math.max(0, all.length - MAX_ASSETS_PER_SEND),
  };
}

/** What the waiting payouts hold, by asset. */
export function queuedByAsset(payouts: readonly PendingPayoutRow[]): Map<string, bigint> {
  const out = new Map<string, bigint>();
  for (const r of payouts) {
    const k = assetKey({ kind: r.kind as AssetKind, asset: r.asset, tokenId: r.kind === ASSET_KIND.ERC20 ? 0n : r.tokenId });
    out.set(k, (out.get(k) ?? 0n) + r.amount);
  }
  return out;
}

/** `extra`: assets the person named (an NFT, or a token not listed). */
export function useRecoverableAssets(
  account: Address,
  snap: Pick<ProtectedAccountSnapshot, 'payouts' | 'vault'>,
  extra: readonly ClawbackAsset[],
) {
  const { walletChain } = useActiveChain();
  const chainId = walletChain?.chainId;
  const client = usePublicClient({ chainId });
  const payouts = snap.payouts;
  const extraKey = extra.map(assetKey).join(',');
  const payoutKey = payouts?.map((r) => `${r.id}:${r.amount}`).join(',');
  return useQuery({
    queryKey: [ROOT, 'recoverable', chainId, account.toLowerCase(), extraKey, payoutKey],
    // The amounts below include what the queue holds, so an unread queue
    // leaves the list unread rather than short.
    enabled: Boolean(client && walletChain && snap.vault && payouts !== null),
    refetchInterval: signalAware(REFRESH_MS),
    queryFn: async (): Promise<RecoverableAssets> =>
      readRecoverableAssets(client!, walletChain!.diamondAddress, account, payouts ?? [], extra),
  });
}

export async function readRecoverableAssets(
  client: Pick<PublicClient, 'readContract' | 'getBlockNumber'>,
  diamond: Address,
  account: Address,
  payouts: readonly PendingPayoutRow[],
  extra: readonly ClawbackAsset[],
): Promise<RecoverableAssets> {
  const blockNumber = await client.getBlockNumber();
  const read: Read = <T,>(functionName: string, args: readonly unknown[]) =>
    client.readContract({
      address: diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName,
      args: args as unknown[],
      blockNumber,
    }) as Promise<T>;

  const listed: Address[] = [];
  let total = 0;
  for (;;) {
    const [page, n] = await read<readonly [readonly Address[], bigint]>('getDepositoryAssets', [
      account,
      BigInt(listed.length),
      PAGE,
    ]);
    listed.push(...page);
    total = Number(n);
    if (page.length === 0 || listed.length >= total || listed.length >= MAX_LISTED_ASSETS) break;
  }

  const kinds = await Promise.all(listed.map((a) => nftKindOf(client, a)));
  const wanted = new Map<string, ClawbackAsset>();
  const want = (a: ClawbackAsset) => wanted.set(assetKey(a), a);
  const collections: RecoverableAssets['collections'] = [];
  listed.forEach((asset, i) => {
    const kind = kinds[i];
    if (kind === null) want({ kind: ASSET_KIND.ERC20, asset, tokenId: 0n });
    else collections.push({ asset, kind });
  });
  // A waiting payout names its NFT, so it needs no naming by hand.
  for (const r of payouts) {
    want({ kind: r.kind as AssetKind, asset: r.asset, tokenId: r.kind === ASSET_KIND.ERC20 ? 0n : r.tokenId });
  }
  extra.forEach(want);

  const assets = [...wanted.values()];
  const queued = queuedByAsset(payouts);
  const movable: (bigint | null)[] = [];
  for (let i = 0; i < assets.length; i += MAX_ASSETS_PER_SEND) {
    const [amounts, , , known] = await read<readonly [readonly bigint[], Address, boolean, readonly boolean[]]>('recoveryMovable', [
      account,
      assets.slice(i, i + MAX_ASSETS_PER_SEND),
    ]);
    movable.push(...amounts.map((n, j) => (known[j] ? n : null)));
  }
  const soft = <T,>(p: Promise<T>): Promise<T | null> => p.catch(() => null);
  const rows = await Promise.all(
    assets.map(async (a, i): Promise<RecoverableAsset> => {
      const erc20 = a.kind === ASSET_KIND.ERC20;
      const free = movable[i];
      const [held, own, symbol, decimals] = await Promise.all([
        read<bigint>('getTrackedHolding', [account, a.asset, a.tokenId]),
        // All of the account's own free balance, what it keeps ready included.
        erc20 && free !== null
          ? read<{ free: bigint }>('getReadyBalance', [account, a.asset]).then((r) => r.free)
          : Promise.resolve(0n),
        soft(client.readContract({ address: a.asset, abi: erc20Abi, functionName: 'symbol' }) as Promise<string>),
        erc20
          ? soft(client.readContract({ address: a.asset, abi: erc20Abi, functionName: 'decimals' }) as Promise<number>)
          : Promise.resolve(0),
      ]);
      return {
        ...a,
        symbol,
        decimals,
        movable: free,
        queued: queued.get(assetKey(a)) ?? 0n,
        ready: free !== null && own > free ? own - free : 0n,
        held,
      };
    }),
  );
  const named = new Set(extra.map(assetKey));
  return {
    // An asset the vault no longer holds stays on the contract's list; it is
    // shown only when the person asked for it by name.
    rows: rows.filter((r) => r.held > 0n || r.movable === null || r.movable > 0n || named.has(assetKey(r))),
    collections,
    more: Math.max(0, total - listed.length),
  };
}

/** The asset a person typed: its kind is read from the token itself. */
export async function resolveNamedAsset(
  client: Pick<PublicClient, 'readContract'>,
  asset: Address,
  tokenId: bigint | null,
): Promise<ClawbackAsset | 'needsTokenId'> {
  const kind = await nftKindOf(client, asset);
  if (kind === null) return { kind: ASSET_KIND.ERC20, asset, tokenId: 0n };
  return tokenId === null ? 'needsTokenId' : { kind, asset, tokenId };
}

// ─── What was set aside ──────────────────────────────────────────────────

export interface SetAside {
  /** Money set aside to lend. */
  lending: { asset: Address; amount: bigint }[];
  /** Loan reserves; null when they could not be listed. */
  reserves: { rows: ReserveRow[]; incomplete: boolean } | null;
  /** The account's offers that still hold their backing; null when they could not be read. */
  offers: AsideOffer[] | null;
}

export interface AsideOffer {
  id: bigint;
  /** Its time has passed: it can't be taken, and its backing waits for the cancel. */
  expired: boolean;
}

/** `LibMetricsTypes.OfferState`: the two states in which an offer still holds its backing. */
const OFFER_OPEN = 0;
const OFFER_EXPIRED = 4;

type Read = <T>(functionName: string, args: readonly unknown[]) => Promise<T>;

/**
 * The account's offers whose backing only a cancel returns: the open ones and
 * the expired ones, since the passing of its time releases nothing. They are
 * found by the offer's token, whose holder is who the backing returns to.
 */
export async function offersHoldingBacking(read: Read, account: Address): Promise<AsideOffer[]> {
  const ids: bigint[] = [];
  for (let at = 0n; ; at += PAGE) {
    const [page, , tokens] = await read<readonly [readonly bigint[], readonly bigint[], bigint]>(
      'getUserPositionOffersPaginated',
      [account, at, PAGE],
    );
    ids.push(...page);
    if (at + PAGE >= tokens) break;
  }
  const states = (await Promise.all(ids.map((id) => read<number>('getOfferState', [id])))).map(Number);
  return ids.flatMap((id, i) =>
    states[i] === OFFER_OPEN || states[i] === OFFER_EXPIRED ? [{ id, expired: states[i] === OFFER_EXPIRED }] : [],
  );
}

export function useSetAside(account: Address) {
  const { walletChain } = useActiveChain();
  const chainId = walletChain?.chainId;
  const client = usePublicClient({ chainId });
  return useQuery({
    queryKey: [ROOT, 'setAside', chainId, account.toLowerCase()],
    enabled: Boolean(client && walletChain),
    refetchInterval: signalAware(REFRESH_MS),
    queryFn: async (): Promise<SetAside> => {
      const diamond = walletChain!.diamondAddress;
      const read: Read = <T,>(functionName: string, args: readonly unknown[]) =>
        client!.readContract({ address: diamond, abi: DIAMOND_ABI_VIEM, functionName, args: args as unknown[] }) as Promise<T>;

      const lending: SetAside['lending'] = [];
      for (let at = 0n; ; ) {
        const [assets, balances, , total] = await read<
          readonly [readonly Address[], readonly bigint[], readonly bigint[], bigint]
        >('getOwnerLendingAssets', [account, at, PAGE]);
        assets.forEach((asset, i) => {
          if (balances[i] > 0n) lending.push({ asset, amount: balances[i] });
        });
        at += BigInt(assets.length);
        if (assets.length === 0 || at >= total) break;
      }

      const reserves = async (): Promise<SetAside['reserves']> => {
        const found = await reserveBorrowingIds(chainId!, account);
        if (!found) return null;
        let incomplete = found.truncated;
        const parts = await Promise.all(
          found.borrowingIds.map((id) =>
            readReserveRows({ client: client as PublicClient, diamond }, id, account).catch((): ReserveRow[] => {
              incomplete = true;
              return [];
            }),
          ),
        );
        return { rows: parts.flat(), incomplete };
      };

      const [r, o] = await Promise.all([reserves().catch(() => null), offersHoldingBacking(read, account).catch(() => null)]);
      return { lending, reserves: r, offers: o };
    },
  });
}

// ─── The receipt ─────────────────────────────────────────────────────────

export interface Moved {
  recovery: Address;
  lines: { asset: ClawbackAsset; amount: bigint }[];
}

/**
 * What a clawback or a sweep moved, from the platform's own record of it in
 * the receipt (`AccountClawedBack`, `RecoveredBalanceSwept`): the measured
 * amounts and the address paid. Null when the receipt carries no such record
 * for this account, so the page says it can't tell rather than state a sum.
 */
export function movedIn(logs: readonly Log[], diamond: Address, account: Address): Moved | null {
  const own = logs.filter((l) => same(l.address, diamond));
  const events = parseEventLogs({
    abi: DIAMOND_ABI_VIEM,
    logs: [...own],
    eventName: ['AccountClawedBack', 'RecoveredBalanceSwept'],
  }) as unknown as {
    args: { account: Address; recovery: Address; assets: readonly ClawbackAsset[]; amounts: readonly bigint[] };
  }[];
  const hit = events.find((e) => same(e.args.account, account));
  if (!hit) return null;
  return {
    recovery: hit.args.recovery,
    lines: hit.args.assets
      .map((asset, i) => ({ asset, amount: hit.args.amounts[i] ?? 0n }))
      .filter((l) => l.amount > 0n),
  };
}
