/**
 * #3422 — your vault's code version, read straight from the vault code
 * registry (the vault beacon), and the owner's one choice over it: stay on
 * the version the vault runs now (a pin), follow the platform's current
 * version again (an unpin), or move a pin to the newest version (an update).
 *
 * Every vault runs the platform's current version unless its owner pinned
 * one. A new current version is proposed first and can take effect only
 * after the registry's code delay; a version can be withdrawn (revoked) the
 * same way, or at once by the guardian for a security fix, and a vault
 * pinned to a withdrawn version runs the security patch named to replace it
 * (VLT-224), or, with none, the current one again. A pin change is
 * signed by the vault's owner and waits the vault's own pin delay (zero
 * unless protected mode raised it), after which anyone may apply it.
 *
 * This module holds the reads, the pure classification the page and the
 * banner state, and the typed data the owner signs. Nothing here sends.
 */
import { encodeFunctionData, parseEventLogs, type Abi, type Log, type PublicClient } from 'viem';
import { VaultBeaconABI, VaultDepositoryFacetABI, VaultFactoryFacetABI } from '@vaipakam/contracts/abis';
import { readProtectedRecord } from '../protection/payout';
import { answerOrNull } from '../reads/answer';

type Hex = `0x${string}`;

export const BEACON = VaultBeaconABI as Abi;
const FACTORY = VaultFactoryFacetABI as Abi;
const DEPOSITORY = VaultDepositoryFacetABI as Abi;
const ZERO = /^0x0{40}$/i;

/** A version's standing in the registry (`VaultBeacon.VersionStatus`). */
export type VersionStatus = 'none' | 'registered' | 'revoked';
const STATUS: readonly VersionStatus[] = ['none', 'registered', 'revoked'];

/** A change to the platform's vault code waiting its delay. */
export type CodeProposal =
  /** Version `id` is to become the current version. */
  | { kind: 'current'; id: number; executableAt: number }
  /** Version `id` is to be withdrawn; `successorId` replaces it as current
   *  when it is the current version (0 otherwise). */
  | { kind: 'revoke'; id: number; successorId: number; executableAt: number };

/** The owner's pin change waiting the vault's pin delay. `target` 0 is an
 *  unpin. */
export interface PendingPin {
  target: number;
  executableAt: number;
}

/** A lowering of the vault's pin delay waiting the delay it lowers. */
export interface PendingDelay {
  /** The delay, in seconds, the vault will have once it is applied. */
  delay: number;
  executableAt: number;
}

/** The account's protected posture, as far as a pin change asks it. */
export interface PinPosture {
  enabled: boolean;
  locked: boolean;
  /** Unix seconds a new controller's cool-down ends (0 = none). */
  cooldownUntil: number;
}

export interface VaultCodeFacts {
  account: Hex;
  /** The vault code registry; null on a Diamond that has none installed. */
  beacon: Hex | null;
  /** The account's vault; null when it has none yet. */
  vault: Hex | null;
  /** The platform's current version, or null when unread. */
  current: number | null;
  /** The version the vault runs now: its pin while that is live, else the
   *  current version. Null with no vault, or unread. */
  resolved: number | null;
  /** The vault's pin, 0 for none; null when unread or with no vault. */
  pinned: number | null;
  /** The pinned version's standing; null when there is no pin or unread. */
  pinnedStatus: VersionStatus | null;
  /** The vault's pin delay in seconds; null when unread or with no vault. */
  pinDelay: number | null;
  /** A pin-delay lowering waiting, null for none; undefined when unread. */
  pendingDelay: PendingDelay | null | undefined;
  /** The registry's longest pin delay (seconds), or null when unread. */
  maxPinDelay: number | null;
  /** The registry's guardian, who may withdraw a version at once while the
   *  protocol is paused; null when none is set, undefined when unread. */
  guardian: Hex | null | undefined;
  /** The owner's pin change waiting, null for none; undefined when unread. */
  pendingPin: PendingPin | null | undefined;
  /** The registry's pending change, null for none; undefined when unread. */
  proposal: CodeProposal | null | undefined;
  /** The registry's code delay (seconds), or null when unread. */
  codeDelay: number | null;
  /** The account's protected posture; null when unread. */
  posture: PinPosture | null;
  /** The protocol pause, which refuses a pin request (not a cancel). */
  paused: boolean | null;
  /** The block's time in unix seconds. */
  chainNow: number;
  readAt: number;
}

const num = (v: bigint | number | null): number | null => (v === null ? null : Number(v));

/** Read everything the vault code section states, at one block. A revert is
 *  read as unread (null), never as "none"; a failed source is thrown. */
export async function readVaultCodeFacts(c: PublicClient, diamond: Hex, account: Hex): Promise<VaultCodeFacts> {
  const block = await c.getBlock({ blockTag: 'latest' });
  const at = { blockNumber: block.number };
  const readD = <T,>(abi: Abi, functionName: string, args: readonly unknown[] = []) =>
    answerOrNull(c.readContract({ address: diamond, abi, functionName, args, ...at }) as Promise<T>);
  const [beaconRaw, vaultRaw, paused] = await Promise.all([
    readD<Hex>(FACTORY, 'getVaultBeacon'),
    readD<Hex>(FACTORY, 'getUserVaultAddress', [account]),
    readD<boolean>(ADMIN_PAUSED, 'paused'),
  ]);
  // An unread registry or vault address is never read as "none": the
  // section then says its facts could not be read.
  if (beaconRaw === null) throw new Error('the vault code registry address could not be read');
  if (vaultRaw === null) throw new Error('your vault address could not be read');
  const beacon = ZERO.test(beaconRaw) ? null : beaconRaw;
  const vault = ZERO.test(vaultRaw) ? null : vaultRaw;
  const base = { account, beacon, vault, paused, chainNow: Number(block.timestamp), readAt: Date.now() };
  if (beacon === null) {
    return { ...base, current: null, resolved: null, pinned: null, pinnedStatus: null, pinDelay: null, pendingDelay: undefined, maxPinDelay: null, guardian: undefined, pendingPin: undefined, proposal: undefined, codeDelay: null, posture: null };
  }
  const readB = <T,>(functionName: string, args: readonly unknown[] = []) =>
    answerOrNull(c.readContract({ address: beacon, abi: BEACON, functionName, args, ...at }) as Promise<T>);
  const [current, proposalRaw, codeDelay, maxPinDelay, guardianRaw, perVault, record] = await Promise.all([
    readB<bigint>('currentVersionId'),
    readB<readonly [number, bigint, bigint, bigint]>('pendingProposal'),
    readB<bigint>('MIN_CODE_DELAY'),
    readB<bigint>('MAX_PIN_DELAY'),
    readB<Hex>('guardian'),
    vault === null
      ? Promise.resolve(null)
      : Promise.all([
          readB<bigint>('resolvedVersionOf', [vault]),
          readB<bigint>('pinnedVersion', [vault]),
          readB<bigint>('pinDelay', [vault]),
          readB<readonly [bigint, bigint]>('pendingPinOf', [vault]),
          readB<readonly [bigint, bigint]>('pendingPinDelayOf', [vault]),
        ]),
    vault === null ? Promise.resolve(null) : answerOrNull(readProtectedRecord(c, diamond, account, block.number)),
  ]);
  const pinned = perVault === null ? null : num(perVault[1]);
  const pinnedStatus =
    pinned === null || pinned === 0 ? null : await readB<readonly [Hex, number]>('versionOf', [BigInt(pinned)]).then((v) => (v === null ? null : (STATUS[Number(v[1])] ?? null)));
  // The facts the section states and its choices rest on are read whole or
  // not at all: one unread makes the whole read fail with its names, so the
  // section never shows a partial picture as if it were complete.
  const missing = [
    current === null && 'the current version',
    perVault !== null && perVault[0] === null && 'the version your vault runs',
    perVault !== null && perVault[1] === null && 'your chosen version',
    perVault !== null && perVault[2] === null && 'your change delay',
    pinned !== null && pinned !== 0 && pinnedStatus === null && 'your chosen version’s standing',
  ].filter((m): m is string => typeof m === 'string');
  if (missing.length > 0) throw new Error(`could not read ${missing.join(', ')}`);
  const pendingRaw = perVault === null ? null : perVault[3];
  const pendingDelayRaw = perVault === null ? null : perVault[4];
  const r = record?.record ?? null;
  return {
    ...base,
    current: num(current),
    resolved: perVault === null ? null : num(perVault[0]),
    pinned,
    pinnedStatus,
    pinDelay: perVault === null ? null : num(perVault[2]),
    pendingDelay: vault === null ? null : pendingDelayRaw === null ? undefined : pendingDelayFrom(pendingDelayRaw),
    maxPinDelay: num(maxPinDelay),
    guardian: guardianRaw === null ? undefined : ZERO.test(guardianRaw) ? null : guardianRaw,
    pendingPin: vault === null ? null : pendingRaw === null ? undefined : pendingFrom(pendingRaw),
    proposal: proposalRaw === null ? undefined : proposalFrom(proposalRaw),
    codeDelay: num(codeDelay),
    posture: vault === null ? { enabled: false, locked: false, cooldownUntil: 0 } : r === null ? null : { enabled: r.enabled, locked: r.locked, cooldownUntil: Number(r.cooldownUntil) },
  };
}

/** `AdminFacet.paused`, as a one-entry fragment so this module needs no
 *  second facet ABI for one bit. */
const ADMIN_PAUSED = [{ type: 'function', name: 'paused', stateMutability: 'view', inputs: [], outputs: [{ type: 'bool' }] }] as const satisfies Abi;

/** `pendingPinOf` → a pending change, or null when none waits. */
export function pendingFrom(raw: readonly [bigint, bigint]): PendingPin | null {
  const executableAt = Number(raw[1]);
  return executableAt === 0 ? null : { target: Number(raw[0]), executableAt };
}

/** `pendingPinDelayOf` → a waiting lowering, or null when none waits. */
export function pendingDelayFrom(raw: readonly [bigint, bigint]): PendingDelay | null {
  const executableAt = Number(raw[1]);
  return executableAt === 0 ? null : { delay: Number(raw[0]), executableAt };
}

/** `pendingProposal` → the registry's pending change, or null for none. */
export function proposalFrom(raw: readonly [number | bigint, bigint, bigint, bigint]): CodeProposal | null {
  const kind = Number(raw[0]);
  const id = Number(raw[1]);
  const executableAt = Number(raw[3]);
  if (kind === 1) return { kind: 'current', id, executableAt };
  if (kind === 2) return { kind: 'revoke', id, successorId: Number(raw[2]), executableAt };
  return null;
}

/**
 * What a pending registry change does to THIS vault, so a notice says it in
 * the owner's terms. A vault is HELD on a version when its pin is live, or
 * when its pin was withdrawn onto a security patch, which it then runs in
 * the pin's place (VLT-224, the beacon's `resolvedVersionOf`); otherwise it
 * follows the current version.
 * - `follows`: the vault follows the current version and will move to `to`;
 * - `staysPinned`: the vault is held and stays on `on` (`patch`: `on` is the
 *   security patch that replaced the version the owner chose);
 * - `pinWithdrawn`: the version the vault is held on is to be withdrawn, and
 *   the vault will then run `to`: the proposal's security successor, or,
 *   when none is named, the current version (null when it cannot be named);
 * - `currentWithdrawn`: the vault follows the current version, which is to
 *   be withdrawn, and will move to its successor `to`;
 * - `uncertain`: the owner's chosen version was withdrawn and the vault runs
 *   the current version's number, so the page cannot tell whether it follows
 *   the current version or sits on that version as a security patch; what a
 *   new current version does to it is not stated;
 * - `other`: the change does not touch the version this vault runs.
 */
export type ProposalEffect =
  | { kind: 'follows'; to: number; at: number }
  | { kind: 'staysPinned'; on: number; to: number; at: number; patch: boolean }
  | { kind: 'pinWithdrawn'; from: number; to: number | null; at: number; patch: boolean }
  | { kind: 'currentWithdrawn'; from: number; to: number; at: number }
  | { kind: 'uncertain'; at: number }
  | { kind: 'other'; at: number };

export function proposalEffect(f: VaultCodeFacts): ProposalEffect | null {
  const p = f.proposal;
  if (p === null || p === undefined) return null;
  const at = p.executableAt;
  // With no vault yet, a new vault takes whatever is current when it is made.
  const pin = f.vault === null ? 0 : f.pinned;
  // An unread pin, or a pin whose standing was not read, cannot say what the
  // change does to this vault: the effect is unknown, never "other".
  if (pin === null || (pin !== 0 && f.pinnedStatus === null)) return null;
  if (p.kind === 'revoke' && f.current === null) return null;
  // The version the vault is held on (0 = it follows the current version),
  // or null when that cannot be told.
  let held: number | null = 0;
  let patch = false;
  if (pin !== 0 && f.pinnedStatus === 'registered') held = pin;
  else if (pin !== 0 && f.pinnedStatus === 'revoked') {
    // A withdrawn pin runs its security successor line while one is live,
    // else the current version. The resolved version tells which, unless it
    // is the current version's number, which both cases can give.
    if (f.resolved === null || f.current === null) return null;
    if (f.resolved !== f.current) (held = f.resolved), (patch = true);
    else held = null;
  }
  if (p.kind === 'current') {
    if (held === null) return { kind: 'uncertain', at };
    return held === 0 ? { kind: 'follows', to: p.id, at } : { kind: 'staysPinned', on: held, to: p.id, at, patch };
  }
  // A withdrawal of the current version moves a vault on it to the named
  // successor whether it follows or is held there, so the unsure case has
  // one answer here.
  if (held === null) return p.id === f.current ? { kind: 'currentWithdrawn', from: p.id, to: p.successorId, at } : { kind: 'other', at };
  if (held !== 0 && p.id === held) {
    // The named successor replaces the held version: as the new current one,
    // or as its security patch, which the beacon follows (a successor of a
    // version that is not current must be its security patch). With none
    // named, the vault falls back to the current version as it stands.
    const to = p.successorId !== 0 ? p.successorId : p.id === f.current ? null : f.current;
    return { kind: 'pinWithdrawn', from: p.id, to, at, patch };
  }
  if (held === 0 && p.id === f.current) return { kind: 'currentWithdrawn', from: p.id, to: p.successorId, at };
  return { kind: 'other', at };
}

/** The owner's choices over the vault's version. */
export type PinAction =
  /** Stay on the version the vault runs now. */
  | 'pin'
  /** Move the pin to the platform's current version. */
  | 'update'
  /** Follow the platform's current version again. */
  | 'unpin'
  /** Withdraw a pin change still waiting its delay. */
  | 'cancel'
  /** Apply a pin change whose delay has passed (anyone may). */
  | 'apply';

/** The version a pin action asks for: the resolved version for `pin`, the
 *  current one for `update`, 0 (no pin) for `unpin`; null for the actions
 *  that name no version, or when the version is unread. */
export function pinTarget(action: PinAction, f: VaultCodeFacts): number | null {
  if (action === 'pin') return f.resolved;
  if (action === 'update') return f.current;
  if (action === 'unpin') return 0;
  return null;
}

/** What the section offers now, in order. A choice is offered only when it
 *  would change something and the facts it depends on were read; the
 *  protocol's dry run still decides at send. */
export function pinChoices(f: VaultCodeFacts, now: number): PinAction[] {
  if (f.beacon === null || f.vault === null || f.pinned === null || f.current === null || f.resolved === null) return [];
  if (f.pendingPin === undefined) return [];
  if (f.pinned !== 0 && f.pinnedStatus === null) return [];
  if (f.pendingPin !== null) return now >= f.pendingPin.executableAt ? ['apply', 'cancel'] : ['cancel'];
  const out: PinAction[] = [];
  const livePin = f.pinned !== 0 && f.pinnedStatus === 'registered';
  if (!livePin) out.push('pin');
  if (livePin && f.current !== f.pinned) out.push('update');
  if (f.pinned !== 0) out.push('unpin');
  return out;
}

/** Why a pin action cannot be asked now, as copy keys with their values;
 *  empty when nothing the page read refuses it. */
export type PinRefusal =
  | { key: 'vaultCode.noVault' }
  | { key: 'vaultCode.noRegistry' }
  | { key: 'vaultCode.unread' }
  | { key: 'vaultCode.pendingWaits' }
  | { key: 'vaultCode.noPending' }
  | { key: 'vaultCode.notDue'; at: number }
  | { key: 'vaultCode.locked' }
  | { key: 'vaultCode.cooldown'; at: number }
  | { key: 'vaultCode.paused' }
  | { key: 'vaultCode.nothingToChange' };

export function pinRefusals(action: PinAction, f: VaultCodeFacts, now: number): PinRefusal[] {
  if (f.beacon === null) return [{ key: 'vaultCode.noRegistry' }];
  if (f.vault === null) return [{ key: 'vaultCode.noVault' }];
  if (f.pendingPin === undefined || f.pinned === null || f.current === null || f.resolved === null || (f.pinned !== 0 && f.pinnedStatus === null)) return [{ key: 'vaultCode.unread' }];
  if (action === 'cancel') return f.pendingPin === null ? [{ key: 'vaultCode.noPending' }] : [];
  if (action === 'apply') {
    if (f.pendingPin === null) return [{ key: 'vaultCode.noPending' }];
    return now < f.pendingPin.executableAt ? [{ key: 'vaultCode.notDue', at: f.pendingPin.executableAt }] : [];
  }
  const out: PinRefusal[] = [];
  if (f.pendingPin !== null) out.push({ key: 'vaultCode.pendingWaits' });
  if (f.posture === null) out.push({ key: 'vaultCode.unread' });
  else if (f.posture.enabled && f.posture.locked) out.push({ key: 'vaultCode.locked' });
  else if (f.posture.enabled && now < f.posture.cooldownUntil) out.push({ key: 'vaultCode.cooldown', at: f.posture.cooldownUntil });
  if (f.paused === true) out.push({ key: 'vaultCode.paused' });
  if (f.paused === null) out.push({ key: 'vaultCode.unread' });
  if (!pinChoices({ ...f, pendingPin: null }, now).includes(action)) out.push({ key: 'vaultCode.nothingToChange' });
  return out;
}

/** The registry's signing domain, read from the registry itself
 *  (`eip712Domain`), so the app never assumes a name or version. */
export interface BeaconDomain {
  name: string;
  version: string;
  chainId: number;
  verifyingContract: Hex;
}

export async function readBeaconDomain(c: PublicClient, beacon: Hex): Promise<BeaconDomain | null> {
  const d = await answerOrNull(c.readContract({ address: beacon, abi: BEACON, functionName: 'eip712Domain' }) as Promise<readonly [Hex, string, string, bigint, Hex, Hex, readonly bigint[]]>);
  return d === null ? null : { name: d[1], version: d[2], chainId: Number(d[3]), verifyingContract: d[4] };
}

/** How long a signed pin step may wait before it is sent (#3973, PLT-112):
 *  the registry refuses a signature past its expiry, and one with none. The
 *  expiry is counted from the chain's own clock, read right before the
 *  wallet signs, so a prompt left open past it fails instead of standing. */
export const PIN_SIGNATURE_LIFETIME_SECONDS = 10 * 60;

/** The expiry a pin step's signature carries, from the chain's time now. */
export const pinSignatureExpiry = (chainNow: bigint): bigint => chainNow + BigInt(PIN_SIGNATURE_LIFETIME_SECONDS);

export const PIN_CHANGE_TYPES = {
  PinChange: [
    { name: 'vault', type: 'address' },
    { name: 'target', type: 'uint256' },
    { name: 'nonce', type: 'uint256' },
    { name: 'expiry', type: 'uint64' },
  ],
} as const;

export const CANCEL_PIN_TYPES = {
  CancelPin: [
    { name: 'vault', type: 'address' },
    { name: 'nonce', type: 'uint256' },
    { name: 'expiry', type: 'uint64' },
  ],
} as const;

/** The call that carries a signed action, and where it goes: a pin or an
 *  update through the Diamond (`pinVaultVersion`), an unpin through the
 *  Diamond (`unpinVaultVersion`), a cancel and an apply on the registry
 *  itself. */
export interface PinCall {
  address: Hex;
  abi: Abi;
  functionName: string;
  args: readonly unknown[];
}

export function pinCall(action: PinAction, f: { account: Hex; vault: Hex; beacon: Hex }, diamond: Hex, target: number | null, signature: Hex | null, expiry: bigint | null): PinCall {
  switch (action) {
    case 'pin':
    case 'update':
      if (target === null || signature === null || expiry === null) throw new Error('a pin needs its version, expiry and signature');
      return { address: diamond, abi: DEPOSITORY, functionName: 'pinVaultVersion', args: [BigInt(target), expiry, signature] };
    case 'unpin':
      if (signature === null || expiry === null) throw new Error('an unpin needs its expiry and signature');
      return { address: diamond, abi: DEPOSITORY, functionName: 'unpinVaultVersion', args: [f.account, expiry, signature] };
    case 'cancel':
      if (signature === null || expiry === null) throw new Error('a cancel needs its expiry and signature');
      return { address: f.beacon, abi: BEACON, functionName: 'cancelPin', args: [f.vault, expiry, signature] };
    case 'apply':
      return { address: f.beacon, abi: BEACON, functionName: 'executePin', args: [f.vault] };
  }
}

/** Whether an action needs the owner's signature (all but `apply`). */
export const needsSignature = (a: PinAction): boolean => a !== 'apply';

/** The calldata of a call, for a test or a log line. */
export const pinCallData = (c: PinCall): Hex => encodeFunctionData({ abi: c.abi, functionName: c.functionName, args: c.args });

/** What the transaction's record shows the action did to the vault's pin,
 *  read from the registry's own events for this vault only. An applied
 *  change outranks the request it applied (a pin with no delay emits both). */
export type PinRecorded =
  | { kind: 'pinned'; id: number }
  | { kind: 'unpinned' }
  | { kind: 'requested'; target: number; executableAt: number }
  /** The request was cancelled (by the owner's signature). */
  | { kind: 'cancelled'; target: number }
  /** An apply found the requested version withdrawn, so the request lapsed. */
  | { kind: 'lapsed'; target: number }
  | { kind: 'none' };

export function pinRecorded(logs: readonly Log[], beacon: Hex, vault: Hex): PinRecorded {
  const mine = parseEventLogs({ abi: BEACON, logs: logs as Log[], strict: false }).filter(
    (l) => l.address.toLowerCase() === beacon.toLowerCase() && (l.args as { vault?: Hex }).vault?.toLowerCase() === vault.toLowerCase(),
  );
  const args = (name: string) => mine.find((l) => l.eventName === name)?.args as Record<string, unknown> | undefined;
  const pinned = args('VaultVersionPinned');
  if (pinned) return { kind: 'pinned', id: Number(pinned.id as bigint) };
  if (args('VaultVersionUnpinned')) return { kind: 'unpinned' };
  const cancelled = args('VaultPinCancelled');
  if (cancelled) {
    const target = Number(cancelled.target as bigint);
    return (cancelled.by as Hex).toLowerCase() === beacon.toLowerCase() ? { kind: 'lapsed', target } : { kind: 'cancelled', target };
  }
  const requested = args('VaultPinRequested');
  if (requested) return { kind: 'requested', target: Number(requested.target as bigint), executableAt: Number(requested.executableAt as bigint) };
  return { kind: 'none' };
}
