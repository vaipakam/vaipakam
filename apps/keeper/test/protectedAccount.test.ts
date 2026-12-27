/**
 * #3088 — the protected account pass: releases of queued payouts, and the
 * finalize calls of matured protected-mode
 * changes, run against a fake Diamond that applies the contract's own
 * admission rules to each call.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ContractFunctionRevertedError,
  decodeFunctionData,
  encodeAbiParameters,
  encodeErrorResult,
  encodeEventTopics,
  type Abi,
  type AbiEvent,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import {
  ABI,
  CHANGE_FLOOR_ITEM,
  CHANGE_LATE_ITEM,
  CHANGE_EVENTS,
  changeApplied,
  changeOf,
  describeReport,
  PAYOUT_EVENT,
  PAYOUT_FLOOR_ITEM,
  protectedOnce,
  stepOrder,
  type ProtectedAccount,
} from '../src/protectedAccount';
import { DIAMOND_ABI_VIEM, VaultProtectionABI } from '@vaipakam/contracts/abis';
import { encodePos, posAfter, type EventLedger, type LateLedger, type LateRange, type LedgerPos, type LedgerRow } from '../src/eventLedger';
import { SEND_RESERVE_MS } from '../src/runWindow';
import { forgetTurns } from '../src/itemTurns';
import { memoryScanCursors } from '../src/scanCursors';
import type { KeeperContext } from '../src/keeper';
import { pushOf, type Alert, type ChannelResult, type DeliveryOutcome } from '../src/alertDelivery';
import { STEP_SENDS } from '../src/protectedAccount';
import { AgentDiamondMismatch, AgentRequestFailed } from '../src/agentClient';
import { ALERT_LATE_ITEM, ALERT_NEXT_ITEM, ALERT_PAGE, decodePlace, encodePlace, shortDigits, type LockOutcome, type LockRequest, type ProtectedStore, type Subscriber } from '../src/protectedTelegram';
import { renderTelegramAlert } from '@vaipakam/lib/telegramAlerts/message';

const CHAIN = 84532;
const DIAMOND: Address = '0x00000000000000000000000000000000000000c1';
const KEEPER: Address = '0x00000000000000000000000000000000000000ee';
const ALICE: Address = '0x00000000000000000000000000000000000000a1';
const BOB: Address = '0x00000000000000000000000000000000000000b2';
const DEST: Address = '0x00000000000000000000000000000000000000d3';
const SIGNER: Address = '0x00000000000000000000000000000000000000e4';
const ASSET: Address = '0x00000000000000000000000000000000000000f5';
const FLAGGED: Address = '0x0000000000000000000000000000000000000bad';
const CAROL: Address = '0x00000000000000000000000000000000000000c7';
const OLD_1: Address = '0x00000000000000000000000000000000000001d1';
const OLD_2: Address = '0x00000000000000000000000000000000000001d2';
const NOW = 1_000_000n;
const ZERO = '0x0000000000000000000000000000000000000000' as Address;

function revert(errorName: string, args: readonly unknown[] = []): ContractFunctionRevertedError {
  return new ContractFunctionRevertedError({ abi: ABI, data: encodeErrorResult({ abi: ABI, errorName, args } as never), functionName: 'x' });
}

function logOf(eventName: string, args: Record<string, unknown>): { address: Address; data: Hex; topics: Hex[] } {
  const ev = ABI.find((x) => x.type === 'event' && x.name === eventName) as AbiEvent;
  const topics = encodeEventTopics({ abi: [ev], eventName, args } as never) as Hex[];
  const plain = ev.inputs.filter((i) => !i.indexed);
  return { address: DIAMOND, topics, data: encodeAbiParameters(plain, plain.map((i) => args[i.name!])) };
}

function account(over: Partial<ProtectedAccount> = {}): ProtectedAccount {
  return {
    enabled: true,
    locked: false,
    requireCosign: false,
    retired: false,
    delaySeconds: 3600,
    pendingDelay: 0,
    pendingDelayAt: 0n,
    pendingDisableAt: 0n,
    pendingUnlockAt: 0n,
    pendingCosignOffAt: 0n,
    cooldownUntil: 0n,
    lockedAt: 0n,
    lockedBy: ZERO,
    controller: ZERO,
    retiredPendingUnpinAt: 0n,
    vault: ZERO,
    ...over,
  };
}

interface Payout {
  user: Address;
  state: number;
  cosigned: boolean;
  releaseAt: bigint;
  recipient: Address;
  amount: bigint;
  /** The asset kind and token id the record keeps (ERC-20 and 0 unless set). */
  kind?: number;
  tokenId?: bigint;
  /** What the withdrawal limit has room for now; the whole amount unless set. */
  room?: bigint;
}

/** #3379 B2 — each account's vault, where its protected record lives. */
const vaultOf = (a: Address): Address => `0x9${a.slice(3)}` as Address;
const PROTECTION_ABI = VaultProtectionABI as Abi;

class FakeDiamond {
  chainServed = CHAIN;
  now = NOW;
  paused = false;
  accounts = new Map<Address, ProtectedAccount>();
  payouts = new Map<bigint, Payout>();
  /** The release's co-sign rule (Codex #3489 r2): accounts whose co-sign
   *  setting does not bind (no signer left), and unverified destinations. */
  signerless = new Set<Address>();
  unverified = new Set<Address>();
  needsCosign(p: Payout): boolean {
    // The release cancels a row whose destination is no longer allowed
    // before it reads the co-signature (Codex #3489 r3).
    const allowed = p.recipient === p.user || (this.allowlist.get(p.user)?.has(p.recipient) ?? false);
    if (!allowed) return false;
    const acct = this.acct(p.user);
    return (acct.requireCosign && !this.signerless.has(p.user)) || this.unverified.has(p.recipient);
  }
  allowlist = new Map<string, Set<Address>>();
  allowPending = new Map<string, bigint>();
  signerChanges = new Map<string, { addAt: bigint; accepted: boolean; removeAt: bigint }>();
  replacements = new Map<Address, { nominee: Address; proposedBy: Address; readyAt: bigint; approvals: bigint; threshold: bigint }>();
  /** Accounts with open rows, which hold a due switch-off back. */
  openRows = new Set<Address>();
  /** The finalized block's view of the payouts, when it lags the head. */
  finalPayouts: Map<bigint, Payout> | null = null;
  /** Each send: the function (a vault write as `protect:<fn>`) and its
   *  arguments (a vault write's own). */
  sent: { fn: string; args: readonly unknown[] }[] = [];
  /** Accounts that granted the keeper the lock bit. */
  lockGranted = new Set<Address>();
  /** Each borrowing's owner; a borrowing in `borrowingUnreadable` fails to read. */
  borrowings = new Map<bigint, Address>();
  borrowingUnreadable = new Set<bigint>();
  /** Accounts whose settings fail to read. */
  settingsUnreadable = new Set<Address>();
  // A vault's signers and its recovery address record (VLT-602 copies).
  signers = new Map<Address, Address[]>();
  /** A vault's signers as a read at a past block sees them (the head's
   *  unless set), and owners whose past state the node no longer keeps. */
  signersBefore = new Map<Address, Address[]>();
  pastUnreadable = new Set<Address>();
  recovery = new Map<Address, { inForce: Address; recovered: boolean }>();
  recoveryUnreadable = new Set<Address>();
  /** Payout records whose read fails. */
  payoutUnreadable = new Set<bigint>();
  codeFails = false;
  /** The co-sign switch-off call lands but applies nothing (a cancel between
   *  the read and the send). */
  settingsApplyNothing = false;
  lastLogs: ReturnType<typeof logOf>[] = [];

  acct(a: Address): ProtectedAccount {
    return this.accounts.get(a) ?? account({ enabled: false });
  }

  /** The account a vault address belongs to. */
  ownerOfVault(v: Address): Address {
    for (const a of [...this.accounts.keys(), ALICE, BOB, CAROL, DEST, SIGNER]) if (vaultOf(a) === v) return a;
    throw new Error(`unknown vault ${v}`);
  }

  private keyed(prefix: Address, m: Map<string, unknown>): Address[] {
    return [...m.keys()].filter((k) => k.startsWith(`${prefix}:`)).map((k) => k.slice(prefix.length + 1) as Address);
  }

  readContract = async ({ address, functionName, args = [], blockNumber }: { address?: Address; functionName: string; args?: readonly unknown[]; blockNumber?: bigint }): Promise<unknown> => {
    const a = args as readonly any[];
    // The vault's own views.
    if (address !== undefined && address !== DIAMOND && !['decimals', 'symbol'].includes(functionName)) {
      const owner = this.ownerOfVault(address);
      const r = this.acct(owner);
      switch (functionName) {
        case 'protectionState': {
          if (blockNumber !== undefined && this.pastUnreadable.has(owner)) throw new Error('missing trie node');
          const signers = (blockNumber !== undefined ? this.signersBefore.get(owner) : undefined) ?? this.signers.get(owner) ?? [];
          return [r.enabled, r.locked, r.delaySeconds, r.cooldownUntil, r.lockedBy, [...signers], [...(this.allowlist.get(owner) ?? [])]];
        }
        case 'protectionRecovery': {
          if (this.recoveryUnreadable.has(owner)) throw new Error('rpc down');
          const rec = this.recovery.get(owner);
          return [rec?.inForce ?? ZERO, ZERO, 0n, rec?.recovered ?? false, 0n];
        }
        case 'vaultOwner':
          return r.retired ? r.controller : owner;
        case 'allowEntry':
          return { readyAt: this.allowPending.get(`${owner}:${a[0]}`) ?? 0n, epoch: 0n, active: this.allowlist.get(owner)?.has(a[0]) ?? false, verified: false };
        case 'signerEntry': {
          const c = this.signerChanges.get(`${owner}:${a[0]}`);
          return { addAt: c?.addAt ?? 0n, removeAt: c?.removeAt ?? 0n, epoch: 0n, accepted: c?.accepted ?? false, active: (c?.removeAt ?? 0n) !== 0n };
        }
        case 'pendingAdditions':
          return [
            this.keyed(owner, this.allowPending),
            this.keyed(owner, this.signerChanges).filter((w) => this.signerChanges.get(`${owner}:${w}`)!.addAt !== 0n),
          ];
        case 'protectionPending':
          return [r.pendingDelay, r.pendingDelayAt, r.pendingUnlockAt, r.pendingDisableAt, r.lockedAt];
        case 'replacementTally': {
          const p = this.replacements.get(owner);
          return [p?.approvals ?? 0n, p?.threshold ?? 0n];
        }
        case 'replacementProposal': {
          const p = this.replacements.get(owner);
          return [p?.nominee ?? ZERO, p?.proposedBy ?? ZERO, p?.readyAt ?? 0n, 1];
        }
        default:
          throw new Error(`unexpected vault read ${functionName}`);
      }
    }
    switch (functionName) {
      case 'getPendingPayout': {
        if (this.payoutUnreadable.has(a[0] as bigint)) throw new Error('rpc down');
        const p = ((blockNumber !== undefined ? this.finalPayouts : null) ?? this.payouts).get(a[0]);
        return { user: p?.user ?? ZERO, kind: p?.kind ?? 0, state: p?.state ?? 0, cosigned: p?.cosigned ?? false, releaseAt: p?.releaseAt ?? 0n, asset: ASSET, recipient: p?.recipient ?? ZERO, tokenId: p?.tokenId ?? 0n, amount: p?.amount ?? 0n, delivered: 0n };
      }
      case 'payoutNeedsCosign': {
        const p = this.payouts.get(a[0]);
        return p !== undefined && p.state === 1 && this.needsCosign(p);
      }
      case 'getProtection': {
        if (this.settingsUnreadable.has(a[0])) throw new Error('no answer');
        const r = this.acct(a[0]);
        return [vaultOf(a[0]), r.requireCosign, r.pendingCosignOffAt];
      }
      case 'getBorrowing': {
        if (this.borrowingUnreadable.has(a[0])) throw new Error('rpc down');
        return { owner: this.borrowings.get(a[0]) ?? ZERO };
      }
      case 'requestCode':
        if (this.codeFails) throw new Error('rpc down');
        return 123456;
      case 'decimals':
        return 6;
      case 'symbol':
        return 'USDC';
      default:
        throw new Error(`unexpected read ${functionName}`);
    }
  };

  /** The functions each batched read named, in order. */
  batches: string[][] = [];
  /** Each batched read in full, in order. */
  calls: { functionName: string; args?: readonly unknown[] }[][] = [];
  multicall = async ({ contracts, blockNumber }: { contracts: { address?: Address; functionName: string; args?: readonly unknown[] }[]; blockNumber?: bigint }) =>
    (this.batches.push([...new Set(contracts.map((c) => c.functionName))]),
    this.calls.push(contracts.map((c) => ({ functionName: c.functionName, args: c.args }))),
    Promise.all(
      contracts.map(async (c) => {
        try {
          return { status: 'success' as const, result: await this.readContract({ ...c, blockNumber }) };
        } catch (error) {
          return { status: 'failure' as const, error };
        }
      }),
    ));

  /** A vault write (`protect(data)` on `vault`): its own function and args. */
  private inner(data: Hex): { fn: string; args: readonly unknown[] } {
    const d = decodeFunctionData({ abi: PROTECTION_ABI, data });
    // Addresses decode checksummed; the fake keys them lower-case.
    return { fn: d.functionName, args: ((d.args ?? []) as readonly unknown[]).map((x) => (typeof x === 'string' ? x.toLowerCase() : x)) };
  }

  private admitVault(vault: Address, fn: string, a: readonly any[]): () => void {
    const owner = this.ownerOfVault(vault);
    const acct = this.acct(owner);
    // #3719: a vault's protection events name the account first.
    const vlog = (eventName: string, args: Record<string, unknown>) => ({ ...logOf(eventName, { account: owner, ...args }), address: vault });
    if (!acct.enabled) throw revert('NotEnabled');
    switch (fn) {
      case 'finalizeSettings': {
        const due = (at: bigint) => at !== 0n && this.now >= at;
        const others = due(acct.pendingUnlockAt) || due(acct.pendingDelayAt);
        const off = due(acct.pendingDisableAt) && !this.openRows.has(owner);
        if (due(acct.pendingDisableAt) && !off && !others) throw revert('PendingRowsExist');
        return () => {
          const logs = [];
          if (due(acct.pendingDelayAt)) (Object.assign(acct, { pendingDelayAt: 0n }), logs.push(vlog('ProtectionSettingApplied', { action: 2, value: 0n })));
          if (due(acct.pendingUnlockAt)) (Object.assign(acct, { locked: false, pendingUnlockAt: 0n }), logs.push(vlog('ProtectionSettingApplied', { action: 4, value: 0n })));
          if (off) (this.accounts.set(owner, account({ enabled: false })), logs.push(vlog('ProtectionDisabled', {})));
          this.lastLogs = logs;
        };
      }
      case 'finalizeAllowlisted': {
        if (acct.locked) throw revert('Locked');
        const k = `${owner}:${a[0]}`;
        const at = this.allowPending.get(k) ?? 0n;
        if (at === 0n) throw revert('NotRequested');
        if (this.now < at) throw revert('NotReady', [at]);
        if (this.now > at + BigInt(acct.delaySeconds)) throw revert('Expired', [at + BigInt(acct.delaySeconds)]);
        return () => {
          this.allowPending.delete(k);
          this.lastLogs = [vlog('AllowlistAdded', { destination: a[0] })];
        };
      }
      case 'finalizeSigner': {
        const k = `${owner}:${a[0]}`;
        const c = this.signerChanges.get(k);
        const add = (c?.addAt ?? 0n) !== 0n;
        const at = add ? c!.addAt : c?.removeAt ?? 0n;
        if (at === 0n) throw revert('NotRequested');
        if (this.now < at) throw revert('NotReady', [at]);
        return () => {
          this.signerChanges.delete(k);
          this.lastLogs = [vlog(add ? 'SignerAdded' : 'SignerRemoved', { signer: a[0] })];
        };
      }
      case 'finalizeReplacement': {
        const p = this.replacements.get(owner);
        if (!p) throw revert('NoProposal');
        if (this.now < p.readyAt) throw revert('NotReady', [p.readyAt]);
        if (p.proposedBy !== owner && p.approvals < p.threshold) throw revert('NotReady', [p.readyAt]);
        return () => {
          this.replacements.delete(owner);
          Object.assign(acct, { retired: true, controller: p.nominee });
          this.lastLogs = [vlog('PrimaryReplaced', { previousOwner: owner, newOwner: p.nominee, cooldownUntil: 0n })];
        };
      }
      default:
        throw new Error(`unexpected vault call ${fn}`);
    }
  }

  private admit(functionName: string, a: readonly any[], address?: Address): () => void {
    if (functionName === 'protect') {
      const { fn, args } = this.inner(a[0]);
      return this.admitVault(address!, fn, args);
    }
    switch (functionName) {
      case 'releasePayout': {
        if (this.paused) throw revert('EnforcedPause');
        const p = this.payouts.get(a[0]);
        if (!p || p.state !== 1) throw revert('RowNotQueued', [a[0]]);
        const allowed = p.recipient === p.user || (this.allowlist.get(p.user)?.has(p.recipient) ?? false);
        if (!allowed) {
          return () => {
            p.state = 3;
            this.lastLogs = [logOf('PayoutCancelled', { account: p.user, id: a[0], by: DIAMOND })];
          };
        }
        if (this.now < p.releaseAt) throw revert('PayoutNotDue', [a[0], p.releaseAt]);
        const acct = this.acct(p.user);
        if (acct.locked) throw revert('ProtectedVaultLocked', [p.user]);
        if (this.needsCosign(p) && !p.cosigned) throw revert('CosignRequired', [a[0]]);
        if (p.recipient === FLAGGED) throw revert('SanctionedAddress', [FLAGGED]);
        return () => {
          if (p.room !== undefined && p.room < p.amount) {
            const amount = p.room;
            p.amount -= amount;
            this.lastLogs = [logOf('PayoutPartlyReleased', { account: p.user, id: a[0], asset: ASSET, amount, delivered: amount - 1n, remaining: p.amount, recipient: p.recipient })];
            return;
          }
          p.state = 2;
          this.lastLogs = [logOf('PayoutReleased', { account: p.user, id: a[0], asset: ASSET, amount: p.amount, delivered: p.amount - 1n, recipient: p.recipient })];
        };
      }
      case 'lockVaultFor': {
        const acct = this.acct(a[0]);
        if (!acct.enabled) throw revert('ProtectedModeOff', [a[0]]);
        if (!this.lockGranted.has(a[0])) throw revert('KeeperAccessRequired');
        return () => {
          // A repeat lock keeps its time and still drops every pending
          // loosening change.
          if (!acct.locked) acct.lockedAt = this.now;
          Object.assign(acct, { locked: true, pendingUnlockAt: 0n, pendingDisableAt: 0n, pendingDelayAt: 0n, pendingCosignOffAt: 0n });
          for (const p of this.payouts.values()) if (p.user === a[0] && p.state === 1) p.state = 3;
          this.lastLogs = [];
        };
      }
      case 'finalizeSettingChanges': {
        if (this.paused) throw revert('EnforcedPause');
        const acct = this.acct(a[0]);
        if (acct.pendingCosignOffAt === 0n) throw revert('ChangeNotRequested');
        if (this.now < acct.pendingCosignOffAt) throw revert('ChangeNotMatured', [acct.pendingCosignOffAt]);
        if (acct.locked) throw revert('ProtectedVaultLocked', [a[0]]);
        return () => {
          if (this.settingsApplyNothing) {
            this.lastLogs = [];
            return;
          }
          Object.assign(acct, { requireCosign: false, pendingCosignOffAt: 0n });
          this.lastLogs = [logOf('SettingChangeApplied', { account: a[0], kind: 4 })];
        };
      }
      default:
        throw new Error(`unexpected call ${functionName}`);
    }
  }

  simulateContract = async ({ address, functionName, args }: { address?: Address; functionName: string; args: readonly unknown[] }) => {
    this.admit(functionName, args, address);
    return { result: undefined };
  };

  getChainId = async () => this.chainServed;

  getBlock = async ({ blockTag }: { blockTag?: string } = {}) => {
    if (blockTag === 'finalized') return { number: 100n, timestamp: this.now };
    return { number: 120n, timestamp: this.now };
  };

  getTransactionCount = async () => 7;
  /** How long a receipt takes to arrive. */
  receiptDelayMs = 0;
  waitForTransactionReceipt = async ({ hash }: { hash: string }) => {
    if (this.receiptDelayMs > 0) await new Promise((res) => setTimeout(res, this.receiptDelayMs));
    return { transactionHash: hash, status: 'success', logs: this.lastLogs, blockNumber: 1n };
  };

  client(): PublicClient {
    return this as unknown as PublicClient;
  }

  ctx(): KeeperContext {
    return {
      client: this.client(),
      diamond: DIAMOND,
      chainId: CHAIN,
      notAfterMs: Number.POSITIVE_INFINITY,
      wallet: {
        account: { address: KEEPER },
        writeContract: async ({ address, functionName, args }: { address?: Address; functionName: string; args: readonly unknown[] }) => {
          this.admit(functionName, args, address)();
          if (functionName === 'protect') {
            const { fn, args: inner } = this.inner(args[0] as Hex);
            this.sent.push({ fn: `protect:${fn}`, args: inner });
          } else {
            this.sent.push({ fn: functionName, args });
          }
          return `0x${'1'.repeat(64)}`;
        },
      },
    } as unknown as KeeperContext;
  }
}

/** Every event of the Diamond and of the vault's protection, with its fields. */
const LEDGER_FIELDS = new Map(
  ([...DIAMOND_ABI_VIEM, ...VaultProtectionABI] as Abi).flatMap((e) => (e.type === 'event' ? [[e.name, new Set(e.inputs.map((x) => x.name))] as const] : [])),
);

class FakeLedger implements EventLedger, LateLedger {
  rows: LedgerRow[] = [];
  late: LateRange[] = [];

  async lateRanges(_chainId: number, afterId: number, limit: number) {
    return this.late.filter((r) => r.id > afterId).slice(0, limit);
  }

  add(kind: string, args: Record<string, unknown>, block?: number): void {
    // A row carries only the event's own fields, by their own names: a row the
    // chain could not write proves nothing about what the pass reads.
    const fields = LEDGER_FIELDS.get(kind);
    if (!fields) throw new Error(`no event ${kind} in the ABIs`);
    for (const f of Object.keys(args)) if (!fields.has(f)) throw new Error(`${kind} has no field ${f}`);
    const n = block ?? this.rows.length + 1;
    this.rows.push({ kind, args, blockAt: n, block: n, log: 0, tx: '0x' });
  }

  async matching(): Promise<LedgerRow[] | null> {
    throw new Error('unexpected ledger lookup');
  }

  async page(_chainId: number, kinds: readonly string[], after: LedgerPos | null, limit: number) {
    const rest = this.rows.filter((r) => kinds.includes(r.kind) && (after === null || r.block > after.block || (r.block === after.block && r.log > after.log)))
      .sort((a, b) => (posAfter(a, b) ? 1 : -1));
    // As the ledger marks them: a vault's row in a range that arrived late.
    const arrivedLate = (r: LedgerRow) => r.fromVault === true && this.late.some((g) => r.block >= g.from && r.block <= g.to);
    return { rows: rest.slice(0, limit).map((r) => (arrivedLate(r) ? { ...r, arrivedLate: true } : r)), more: rest.length > limit };
  }
}

beforeEach(() => forgetTurns());

describe('changeOf', () => {
  it('reads each kind of announced change, and nothing from a row it cannot read', () => {
    const row = (kind: string, args: Record<string, unknown>): LedgerRow => ({ kind, args, blockAt: 1, block: 1, log: 0, tx: '0x' });
    expect(changeOf(row('ProtectionSettingRequested', { account: ALICE, action: 4, value: '0', at: '10' }))).toEqual({ t: 'setting', account: ALICE, kind: 5, at: 10n });
    expect(changeOf(row('AllowlistAddRequested', { account: ALICE, destination: DEST, readyAt: '12' }))).toEqual({ t: 'allow', account: ALICE, other: DEST, at: 12n });
    expect(changeOf(row('ReplacementScheduled', { account: ALICE, nominee: BOB, readyAt: '13' }))).toEqual({ t: 'replace', account: ALICE, other: BOB, at: 13n });
    expect(changeOf(row('SettingChangeRequested', { account: ALICE, kind: 9, effectiveAt: '10' })), 'an unknown setting').toBeNull();
    expect(changeOf(row('SignerAddRequested', { account: 'nope', signer: SIGNER, readyAt: '1' }))).toBeNull();
  });

  it('names the same events the step reads', () => {
    expect([...CHANGE_EVENTS].sort()).toEqual(['AllowlistAddRequested', 'ProtectionSettingRequested', 'ReplacementScheduled', 'SettingChangeRequested', 'SignerAddRequested', 'SignerRemoveRequested']);
  });

  it('reads the time and the subject of every request from fields its event has', () => {
    // One value per field, by the event's own ABI: a renamed field reads as no change.
    const value: Record<string, unknown> = { account: ALICE, by: ALICE, destination: DEST, signer: SIGNER, nominee: BOB, action: '4', kind: '4', value: '0', at: '10', readyAt: '10', effectiveAt: '10' };
    for (const kind of CHANGE_EVENTS) {
      const args = Object.fromEntries([...LEDGER_FIELDS.get(kind)!].map((f) => [f, value[f]]));
      expect(changeOf({ kind, args, blockAt: 1, block: 1, log: 0, tx: '0x' }), kind).toMatchObject({ account: ALICE, at: 10n });
    }
  });

  it('reads each setting the vault holds, and none it applies at once', () => {
    const of = (action: number) => changeOf({ kind: 'ProtectionSettingRequested', args: { account: ALICE, action, value: '0', at: '10', by: ALICE }, blockAt: 1, block: 1, log: 0, tx: '0x' });
    expect([2, 3, 4].map((a) => (of(a) as { kind: number } | null)?.kind)).toEqual([2, 1, 5]);
    expect(of(1), 'switching the mode on waits for nothing').toBeNull();
  });
});

describe('changeApplied', () => {
  // #3719: every vault protection event names the account first, so a
  // receipt carrying the right event for ANOTHER account is not this change.
  const VAULT = '0x00000000000000000000000000000000000000c1' as Address;
  const DIAMOND = '0x00000000000000000000000000000000000000d1' as Address;
  const vlog = (account: Address, eventName: string, args: Record<string, unknown>) => ({ ...logOf(eventName, { account, ...args }), address: VAULT });
  const allow = { t: 'allow', account: ALICE.toLowerCase(), other: DEST.toLowerCase(), at: 1n } as const;

  it('counts the vault event that names the account', () => {
    expect(changeApplied([vlog(ALICE, 'AllowlistAdded', { destination: DEST })], DIAMOND, VAULT, allow as never)).toBe(true);
  });

  it('does not count the same event for another account', () => {
    expect(changeApplied([vlog(BOB, 'AllowlistAdded', { destination: DEST })], DIAMOND, VAULT, allow as never)).toBe(false);
  });
});

describe('a run', () => {
  let d: FakeDiamond;
  let ledger: FakeLedger;
  let cursors: ReturnType<typeof memoryScanCursors>;

  beforeEach(() => {
    d = new FakeDiamond();
    ledger = new FakeLedger();
    cursors = memoryScanCursors();
    d.accounts.set(ALICE, account());
    d.accounts.set(BOB, account());
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  const run = (visit?: number) =>
    protectedOnce(CHAIN, DIAMOND, {
      client: d.client(),
      readClient: d.client(),
      context: () => d.ctx(),
      sendDeadline: Number.POSITIVE_INFINITY,
      cursors,
      ledger,
      visit,
    });
  const fns = () => d.sent.map((s) => s.fn);
  const queuePayout = (id: bigint, p: Partial<Payout> = {}) => {
    d.payouts.set(id, { user: ALICE, state: 1, cosigned: false, releaseAt: NOW - 1n, recipient: ALICE, amount: 100n, ...p });
    ledger.add(PAYOUT_EVENT, { account: p.user ?? ALICE, id: String(id) });
  };

  describe('events that arrived late', () => {
    it('finishes a change whose request arrived below the floor', async () => {
      const at = NOW - 5n;
      ledger.add('ProtectionSettingRequested', { account: ALICE, action: 4, value: '0', at: String(at) }, 50);
      d.accounts.set(ALICE, account({ locked: true, pendingUnlockAt: at }));
      cursors.rows.set(CHANGE_FLOOR_ITEM, encodePos({ block: 100, log: 0 }));
      expect((await run()).finalized, 'below the floor').toEqual([]);
      ledger.late.push({ id: 7, from: 40, to: 60, since: 1, arrivedAt: 2 });
      expect((await run()).finalized).toHaveLength(1);
      expect(cursors.rows.get(CHANGE_LATE_ITEM)).toBe('7');
    });
  });

  describe('payouts', () => {
    it('pays each due payout, leaves one not yet due, and passes released rows with the floor', async () => {
      queuePayout(1n);
      queuePayout(2n, { state: 2 }); // already released by someone else
      queuePayout(3n, { releaseAt: NOW + 60n });
      const r = await run();
      expect(d.sent.map((s) => [s.fn, s.args])).toEqual([['releasePayout', [1n]]]);
      expect(r.released).toEqual([{ id: 1n, delivered: 99n }]);
      expect(r.waiting.get('payout-not-due')).toBe(1);
      expect(cursors.rows.get(PAYOUT_FLOOR_ITEM), 'past the two finished rows, not the waiting one').toBe(encodePos(ledger.rows[1]));
      d.now = NOW + 60n;
      d.sent = [];
      expect((await run()).released.map((x) => x.id)).toEqual([3n]);
      expect(cursors.rows.get(PAYOUT_FLOOR_ITEM)).toBe(encodePos(ledger.rows[2]));
    });

    it('states what a part payment delivered and what stays queued, and pays the rest later', async () => {
      queuePayout(1n, { room: 40n });
      const first = await run();
      expect(first.released).toEqual([{ id: 1n, delivered: 39n, remaining: 60n }]);
      expect(describeReport(first)).toContain('payouts-released=1(delivered 39, 60 still queued)');
      d.payouts.get(1n)!.room = undefined;
      expect((await run()).released).toEqual([{ id: 1n, delivered: 59n }]);
    });

    it("reads the rows' records and their accounts in one batch, so the accounts never wait for the records", async () => {
      queuePayout(1n);
      queuePayout(2n, { user: BOB, recipient: BOB });
      await run();
      expect(d.batches.find((b) => b.includes('getPendingPayout'))).toEqual(['getPendingPayout', 'getProtection']);
      expect(d.batches.filter((b) => b.length === 1 && b[0] === 'getProtection'), 'no follow-up account read').toEqual([]);
    });

    it('reads each record with its own account read beside it, so a part-read batch still yields whole pairs (Codex #3090)', async () => {
      queuePayout(1n);
      queuePayout(2n, { user: BOB, recipient: BOB });
      queuePayout(3n);
      await run();
      const batch = d.calls.find((b) => b.some((c) => c.functionName === 'getPendingPayout'))!;
      expect(batch.map((c) => [c.functionName, String(c.args?.[0])])).toEqual([
        ['getPendingPayout', '1'],
        ['getProtection', ALICE],
        ['getPendingPayout', '2'],
        ['getProtection', BOB],
        ['getPendingPayout', '3'],
        ['getProtection', ALICE],
      ]);
    });

    it('keeps every record in the same chunk as its account read, even where an account names records far apart (Codex #3090 r7)', async () => {
      // 200 payouts in two chunks: payouts 1 and 101 are ALICE's, the rest
      // each a different account's and waiting on a co-sign. A run whose
      // window completes only the chunk holding payout 101 must still send it.
      const other = (i: number) => `0x${(0x1000 + i).toString(16).padStart(40, '0')}` as Address;
      d.accounts.set(ALICE, account({ requireCosign: true }));
      for (let i = 1; i <= 200; i++) {
        const id = BigInt(i);
        if (i === 1 || i === 101) queuePayout(id, { cosigned: i === 101 });
        else {
          d.accounts.set(other(i), account({ requireCosign: true }));
          queuePayout(id, { user: other(i), recipient: other(i) });
        }
      }
      const full = d.multicall;
      // #3379 B2: the account's record is then completed from its vault, a
      // read made after the chunk; it comes back here.
      const vaultRead = (q: Parameters<typeof full>[0]) => q.contracts.every((c) => ['protectionState', 'vaultOwner', 'protectionPending'].includes(c.functionName));
      d.multicall = async (q) =>
        q.contracts.some((c) => c.functionName === 'getPendingPayout' && c.args?.[0] === 101n) || vaultRead(q)
          ? full(q)
          : q.contracts.map(() => ({ status: 'failure' as const, error: new Error('still in flight') }));
      await run();
      expect(d.sent.map((s) => [s.fn, s.args[0]])).toEqual([['releasePayout', 101n]]);
      for (const batch of d.calls.filter((b) => b.some((c) => c.functionName === 'getPendingPayout'))) {
        const users = new Set(batch.filter((c) => c.functionName === 'getProtection').map((c) => c.args?.[0]));
        for (const c of batch.filter((x) => x.functionName === 'getPendingPayout')) {
          expect(users.has(d.payouts.get(c.args?.[0] as bigint)!.user), `payout ${c.args?.[0]} without its account`).toBe(true);
        }
      }
    });

    it('reads the co-sign rule per row: an unverified destination waits, a signerless account releases (Codex #3489 r2)', async () => {
      const DEST = '0x00000000000000000000000000000000000000d5' as Address;
      d.accounts.set(ALICE, account({ requireCosign: false }));
      d.accounts.set(BOB, account({ requireCosign: true }));
      d.unverified.add(DEST);
      d.allowlist.set(ALICE, new Set([DEST]));
      d.signerless.add(BOB);
      queuePayout(1n, { recipient: DEST });
      queuePayout(2n, { user: BOB, recipient: BOB });
      const r = await run();
      expect(d.sent.map((s) => s.args[0])).toEqual([2n]);
      expect(r.waiting.get('payout-needs-cosign')).toBe(1);
    });

    it('releases a row whose destination was removed, so the release cancels it (Codex #3489 r3)', async () => {
      const GONE = '0x00000000000000000000000000000000000000e6' as Address;
      d.accounts.set(ALICE, account({ requireCosign: true }));
      d.unverified.add(GONE);
      queuePayout(1n, { recipient: GONE });
      const r = await run();
      expect(d.sent.map((s) => [s.fn, s.args[0]])).toEqual([['releasePayout', 1n]]);
      expect(r.cancelled).toEqual([1n]);
    });

    it('starts each run at a different row of the page, so slow refusals at its top cannot starve a row below them', async () => {
      queuePayout(1n);
      queuePayout(2n);
      queuePayout(3n);
      await run(1); // attemptOrder(3, 1) = [1, 2, 0]
      expect(d.sent.map((s) => s.args[0])).toEqual([2n, 3n, 1n]);
    });

    it('sends nothing for a locked account or a payout that still needs its co-sign', async () => {
      d.accounts.set(BOB, account({ locked: true }));
      d.accounts.set(ALICE, account({ requireCosign: true }));
      queuePayout(1n, { user: BOB, recipient: BOB });
      queuePayout(2n);
      queuePayout(3n, { cosigned: true });
      const r = await run();
      expect(d.sent.map((s) => s.args[0])).toEqual([3n]);
      expect(r.waiting.get('payout-account-locked')).toBe(1);
      expect(r.waiting.get('payout-needs-cosign')).toBe(1);
      expect(cursors.rows.has(PAYOUT_FLOOR_ITEM), 'the first row still waits').toBe(false);
    });

    it('names a payout the release cancelled apart from a paid one', async () => {
      queuePayout(1n, { recipient: DEST }); // not on the allowlist
      const r = await run();
      expect(r.cancelled).toEqual([1n]);
      expect(r.released).toEqual([]);
      expect(describeReport(r)).toMatch(/payouts-cancelled-by-release=1 \(destination no longer allowed; the asset stays in the vault\)/);
    });

    it('keeps a payout to a flagged recipient queued, names the refusal, and tries it again next run', async () => {
      d.allowlist.set(ALICE, new Set([FLAGGED]));
      queuePayout(1n, { recipient: FLAGGED });
      const r = await run();
      expect(fns()).toEqual([]);
      expect(r.refused.get('release:1')).toBe('SanctionedAddress');
      expect(cursors.rows.has(PAYOUT_FLOOR_ITEM)).toBe(false);
      expect(d.payouts.get(1n)!.state).toBe(1);
    });

    it('moves its floor only on what the finalized block shows', async () => {
      queuePayout(1n);
      d.finalPayouts = new Map([[1n, { ...d.payouts.get(1n)! }]]);
      await run();
      expect(cursors.rows.has(PAYOUT_FLOOR_ITEM), 'the release is not final yet').toBe(false);
      d.finalPayouts = null;
      await run();
      expect(cursors.rows.get(PAYOUT_FLOOR_ITEM)).toBe(encodePos(ledger.rows[0]));
    });

    it('keeps a share of sends for every step, so a long payout queue cannot hold back an unlock', async () => {
      for (let i = 1n; i <= 6n; i++) queuePayout(i);
      // #3379 B2: the co-sign switch-off is the setting whose time is readable.
      d.accounts.set(BOB, account({ pendingCosignOffAt: NOW - 5n }));
      ledger.add('SettingChangeRequested', { account: BOB, kind: 4, value: '0', effectiveAt: String(NOW - 5n) });
      const r = await run();
      expect(r.released.map((x) => x.id), 'the payout step stops at its share').toEqual([1n, 2n, 3n, 4n]);
      expect(r.finalized).toEqual([`cosign-off:${BOB.slice(0, 10)}`]);
      expect([...r.budgetReached]).toEqual(['release']);
      expect(r.stopped, 'reaching one step\'s share does not stop the run').toBeNull();
      expect(describeReport(r)).toMatch(/step-budget-reached=release \(the rest waits for the next run\)/);
      d.sent = [];
      expect((await run()).released.map((x) => x.id)).toEqual([5n, 6n]);
    });

    it('rotates which step runs first, so each starts a run with the whole read window every other run', async () => {
      expect([0, 1, 2, 3, -1].map((v) => stepOrder(v).join('>'))).toEqual([
        'release>finalize',
        'finalize>release',
        'release>finalize',
        'finalize>release',
        'finalize>release',
      ]);
      queuePayout(1n);
      d.accounts.set(BOB, account({ pendingCosignOffAt: NOW - 5n }));
      ledger.add('SettingChangeRequested', { account: BOB, kind: 4, value: '0', effectiveAt: String(NOW - 5n) });
      await protectedOnce(CHAIN, DIAMOND, {
        client: d.client(),
        readClient: d.client(),
        context: () => d.ctx(),
        sendDeadline: Number.POSITIVE_INFINITY,
        cursors,
        ledger,
        visit: 1,
      });
      expect(fns()).toEqual(['finalizeSettingChanges', 'releasePayout']);
    });

    it('stops the run when the protocol is paused, and says so', async () => {
      d.paused = true;
      queuePayout(1n);
      const r = await run();
      expect(fns()).toEqual([]);
      expect(r.stopped).toBe('EnforcedPause');
    });
  });

  describe('pending changes', () => {
    it("applies an account's due vault settings in one call, an unlock included, whose platform side lands with it (#3379 B2, #3489 r12)", async () => {
      d.accounts.set(ALICE, account({ locked: true, pendingUnlockAt: NOW - 5n }));
      d.accounts.set(BOB, account({ pendingDelayAt: NOW - 5n, pendingCosignOffAt: NOW - 1n }));
      ledger.add('ProtectionSettingRequested', { account: ALICE, action: 4, value: '0', at: String(NOW - 5n) });
      ledger.add('ProtectionSettingRequested', { account: BOB, action: 2, value: '7200', at: String(NOW - 5n) });
      ledger.add('SettingChangeRequested', { account: BOB, kind: 4, value: '0', effectiveAt: String(NOW - 1n) });
      ledger.add('SettingChangeRequested', { account: BOB, kind: 3, value: '0', effectiveAt: String(NOW - 1n) });
      const r = await run();
      // The vault's settings go to the vault (its finalizer applies the
      // unlock's platform side itself); the co-sign switch-off stays the
      // Diamond's. The retired NFT switch-off kind (3) nominates nothing.
      expect(d.sent.map((s) => [s.fn, s.args])).toEqual([
        ['protect:finalizeSettings', []],
        ['protect:finalizeSettings', []],
        ['finalizeSettingChanges', [BOB]],
      ]);
      expect(r.finalized).toEqual([`unlock:${ALICE.slice(0, 10)}`, `lower-delay:${BOB.slice(0, 10)}`, `cosign-off:${BOB.slice(0, 10)}`]);
      expect(d.accounts.get(ALICE)!.locked).toBe(false);
      expect(cursors.rows.get(CHANGE_FLOOR_ITEM)).toBe(encodePos(ledger.rows[3]));
    });

    it('counts a switch-off held back by open rows as waiting, and does not claim one applied with other settings', async () => {
      d.accounts.set(ALICE, account({ pendingDisableAt: NOW - 5n }));
      d.accounts.set(BOB, account({ pendingDisableAt: NOW - 5n, pendingDelayAt: NOW - 5n }));
      d.openRows.add(ALICE);
      d.openRows.add(BOB);
      ledger.add('ProtectionSettingRequested', { account: ALICE, action: 3, value: '0', at: String(NOW - 5n) });
      ledger.add('ProtectionSettingRequested', { account: BOB, action: 3, value: '0', at: String(NOW - 5n) });
      ledger.add('ProtectionSettingRequested', { account: BOB, action: 2, value: '7200', at: String(NOW - 5n) });
      const r = await run();
      // Bob's call lands and applies only the lowered delay, which its
      // receipt reports; Alice's is refused. Both switch-offs wait.
      expect(d.sent.map((s) => [s.fn, s.args])).toEqual([['protect:finalizeSettings', []]]);
      expect(r.refused.size).toBe(0);
      expect(r.waiting.get('switch-off-waits-for-open-rows')).toBe(2);
      expect(r.finalized).toEqual([`lower-delay:${BOB.slice(0, 10)}`]);
      expect(d.accounts.get(BOB)!.enabled).toBe(true);
      expect(d.accounts.get(BOB)!.pendingDelayAt).toBe(0n);
    });

    it('reports a setting only from its receipt: a landed call that applied nothing reports nothing (Codex #3090)', async () => {
      // A replacement finalized first, or a cancel between read and send,
      // leaves the setting's call landing with no SettingChangeApplied.
      d.accounts.set(ALICE, account({ pendingCosignOffAt: NOW - 5n }));
      d.settingsApplyNothing = true;
      ledger.add('SettingChangeRequested', { account: ALICE, kind: 4, value: '0', effectiveAt: String(NOW - 5n) });
      const r = await run();
      expect(fns()).toEqual(['finalizeSettingChanges']);
      expect(r.finalized).toEqual([]);
      expect(r.waiting.get('change-not-applied')).toBe(1);
    });

    it('treats a change whose pending time moved on as finished, and sends nothing for it', async () => {
      // Cancelled and asked again: the chain holds a later time than the row.
      d.allowPending.set(`${ALICE}:${DEST}`, NOW + 100n);
      ledger.add('AllowlistAddRequested', { account: ALICE, destination: DEST, readyAt: String(NOW - 100n) });
      ledger.add('AllowlistAddRequested', { account: ALICE, destination: DEST, readyAt: String(NOW + 100n) });
      const r = await run();
      expect(fns()).toEqual([]);
      expect(r.waiting.get('change-not-due')).toBe(1);
      expect(cursors.rows.get(CHANGE_FLOOR_ITEM)).toBe(encodePos(ledger.rows[0]));
    });

    it('waits on a locked account, an expired allowlist addition, an unaccepted or expired signer addition, and a replacement short of its approvals', async () => {
      d.accounts.set(BOB, account({ locked: true }));
      d.allowPending.set(`${ALICE}:${DEST}`, NOW - 3601n);
      ledger.add('AllowlistAddRequested', { account: ALICE, destination: DEST, readyAt: String(NOW - 3601n) });
      d.allowPending.set(`${BOB}:${DEST}`, NOW - 1n);
      ledger.add('AllowlistAddRequested', { account: BOB, destination: DEST, readyAt: String(NOW - 1n) });
      d.signerChanges.set(`${ALICE}:${SIGNER}`, { addAt: NOW - 1n, accepted: false, removeAt: 0n });
      ledger.add('SignerAddRequested', { account: ALICE, signer: SIGNER, readyAt: String(NOW - 1n) });
      d.signerChanges.set(`${ALICE}:${DEST}`, { addAt: NOW - 3601n, accepted: true, removeAt: 0n });
      ledger.add('SignerAddRequested', { account: ALICE, signer: DEST, readyAt: String(NOW - 3601n) });
      d.replacements.set(ALICE, { nominee: BOB, proposedBy: SIGNER, readyAt: NOW - 1n, approvals: 1n, threshold: 2n });
      ledger.add('ReplacementScheduled', { account: ALICE, nominee: BOB, readyAt: String(NOW - 1n) });
      const r = await run();
      expect(fns()).toEqual([]);
      expect(Object.fromEntries(r.waiting)).toEqual({
        'change-account-locked': 1,
        'allowlist-add-expired': 1,
        'signer-not-accepted': 1,
        'signer-add-expired': 1,
        'replacement-lacks-approvals': 1,
      });
    });

    it('finalizes a matured allowlist addition, an accepted signer, a signer removal and a manager-led replacement', async () => {
      d.allowPending.set(`${ALICE}:${DEST}`, NOW - 1n);
      ledger.add('AllowlistAddRequested', { account: ALICE, destination: DEST, readyAt: String(NOW - 1n) });
      d.signerChanges.set(`${ALICE}:${SIGNER}`, { addAt: NOW - 1n, accepted: true, removeAt: 0n });
      ledger.add('SignerAddRequested', { account: ALICE, signer: SIGNER, readyAt: String(NOW - 1n) });
      d.signerChanges.set(`${BOB}:${SIGNER}`, { addAt: 0n, accepted: false, removeAt: NOW - 1n });
      ledger.add('SignerRemoveRequested', { account: BOB, signer: SIGNER, readyAt: String(NOW - 1n) });
      d.replacements.set(BOB, { nominee: DEST, proposedBy: BOB, readyAt: NOW - 1n, approvals: 0n, threshold: 2n });
      ledger.add('ReplacementScheduled', { account: BOB, nominee: DEST, readyAt: String(NOW - 1n) });
      const r = await run();
      // #3379 B2: each goes to its account's vault, through `protect`. The
      // replacement's finalizer applies the platform side in its own
      // transaction (Codex #3489 r10), so no separate application follows.
      expect(d.sent.map((s) => [s.fn, s.args])).toEqual([
        ['protect:finalizeAllowlisted', [DEST]],
        ['protect:finalizeSigner', [SIGNER]],
        ['protect:finalizeSigner', [SIGNER]],
        ['protect:finalizeReplacement', []],
      ]);
      expect(r.finalized).toHaveLength(4);
      expect(cursors.rows.get(CHANGE_FLOOR_ITEM)).toBe(encodePos(ledger.rows[3]));
    });
  });
});

/** The agent's side of the LOCK step and the shared database's Push
 *  subscriptions, as the protected account pass sees them (#1722). */
class FakeStore implements ProtectedStore {
  requests: LockRequest[] = [];
  subs = new Map<string, Subscriber>();
  /** The wallets linked to a Telegram chat: only the agent knows them. */
  chats = new Map<Address, string>();
  handled = new Map<number, LockOutcome>();
  /** What the chat did with each LOCK answer, in order; then `sent`. */
  answers: ChannelResult[] = [];
  /** The answers the agent sent, by wallet and outcome. */
  answered: [Address, LockOutcome][] = [];
  markFails = false;
  /** The agent had the report already (an earlier answer was lost). */
  alreadyHad = false;
  pendingFails = false;
  pollThrows: Error | null = null;
  /** Polls made: each one tells the agent a keeper able to sign is working. */
  polls = 0;

  constructor(private readonly trace: string[] = []) {}

  /** One entry per wallet, in the order of its oldest open request, with
   *  its newest id and time (as the agent's poll answers). */
  async lockRequests(_chainId: number, limit: number) {
    this.polls += 1;
    if (this.pollThrows) throw this.pollThrows;
    const groups = new Map<Address, LockRequest>();
    for (const q of this.requests) {
      if (this.handled.has(q.id)) continue;
      const g = groups.get(q.wallet);
      groups.set(q.wallet, g === undefined ? q : { ...q, requestedAt: Math.max(g.requestedAt, q.requestedAt) });
    }
    return [...groups.values()].slice(0, limit);
  }
  async markHandled(_chainId: number, wallet: Address, upToId: number, outcome: LockOutcome) {
    this.trace.push(`report:${outcome}`);
    if (this.markFails) throw new Error('agent unavailable');
    if (this.alreadyHad) return { recorded: false, telegram: 'off' as const };
    let recorded = false;
    for (const q of this.requests) {
      if (q.wallet === wallet && q.id <= upToId && !this.handled.has(q.id)) {
        this.handled.set(q.id, outcome);
        recorded = true;
      }
    }
    if (!recorded) return { recorded: false, telegram: 'off' as const };
    if (outcome === 'dropped-old' || !this.chats.has(wallet)) return { recorded: true, telegram: 'off' as const };
    this.answered.push([wallet, outcome]);
    return { recorded: true, telegram: this.answers.shift() ?? ('sent' as const) };
  }
  async subscriber(chainId: number, wallet: Address) {
    return this.subs.get(`${chainId}:${wallet}`) ?? null;
  }
  async pendingLockWallets(_chainId: number, sinceSec: number) {
    if (this.pendingFails) throw new Error('agent unavailable');
    return new Set(this.requests.filter((q) => !this.handled.has(q.id) && q.requestedAt >= sinceSec).map((q) => q.wallet));
  }
}

describe('the Telegram steps', () => {
  let d: FakeDiamond;
  let ledger: FakeLedger;
  let cursors: ReturnType<typeof memoryScanCursors>;
  let store: FakeStore;
  let sent: Alert[];
  let trace: string[];
  /** What each channel does with the next alerts, in order; then what the
   *  agent and the Push rail would do: Telegram to a linked chat, Push to a
   *  subscriber. */
  let outcomes: DeliveryOutcome[];
  const SENT: DeliveryOutcome = { telegram: 'sent', push: 'off' };
  /** The wallet whose chat a Telegram alert goes to. */
  const tgTo = (a: Alert) => a.message.to ?? a.message.wallet;
  /** The Telegram text the agent renders from the alert's data. */
  const tgText = (a: Alert) => renderTelegramAlert(a.message, { locale: 'en', chainName: String(CHAIN), appOrigin: 'https://app.test' }).text;
  // The Push body the alert seam renders (#4889), whether or not this owner
  // subscribed: the same renderer the agent writes the chat message with.
  const pushText = (a: Alert) =>
    pushOf({ ...a, push: { subscriber: a.push?.subscriber ?? tgTo(a), locale: 'en', chainName: String(CHAIN), ...(a.push?.message ? { message: a.push.message } : {}) } }, 'https://app.test')!.body;
  const pushTo = (a: Alert) => a.push?.subscriber ?? null;
  const notify = async (a: Alert): Promise<DeliveryOutcome> => {
    sent.push(a);
    trace.push('alert');
    expect(a.diamond, 'every request to the agent names the Diamond').toBe(DIAMOND);
    const to = tgTo(a);
    return outcomes.shift() ?? { telegram: to !== null && store.chats.has(to as Address) ? 'sent' : 'off', push: a.push ? 'sent' : 'off' };
  };
  // The agent's clock and the chain's agree, as they do to within seconds.
  const NOW_SEC = Number(NOW);

  beforeEach(() => {
    d = new FakeDiamond();
    ledger = new FakeLedger();
    cursors = memoryScanCursors();
    trace = [];
    store = new FakeStore(trace);
    sent = [];
    outcomes = [];
    d.accounts.set(ALICE, account());
    d.accounts.set(BOB, account({ locked: true }));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  const run = (lock = true, alerts = true, onAlertScan?: () => void) =>
    protectedOnce(CHAIN, DIAMOND, {
      client: d.client(),
      readClient: d.client(),
      context: () => d.ctx(),
      sendDeadline: Number.POSITIVE_INFINITY,
      cursors,
      ledger,
      telegram: { lock, alerts, onAlertScan, store, notify, nowSec: () => NOW_SEC },
    });
  it('reports an empty owner alert scan only when the step reads the ledger', async () => {
    const scanned = vi.fn();
    await run(false, false, scanned);
    expect(scanned).not.toHaveBeenCalled();
    await run(false, true, scanned);
    expect(scanned).toHaveBeenCalledOnce();
  });
  /** A LOCK request from a wallet linked to a chat. */
  const request = (id: number, wallet: Address, ageSec = 10): LockRequest => {
    store.chats.set(wallet, `chat-${wallet}`);
    return { id, wallet, requestedAt: NOW_SEC - ageSec };
  };

  it('locks a granted account before any release, and answers every request with what it saw', async () => {
    d.lockGranted.add(ALICE);
    d.lockGranted.add(BOB);
    d.payouts.set(1n, { user: ALICE, state: 1, cosigned: false, releaseAt: NOW - 1n, recipient: ALICE, amount: 100n });
    ledger.add(PAYOUT_EVENT, { account: ALICE, id: '1' });
    d.accounts.set(DEST, account());
    d.accounts.set(CAROL, account({ locked: true, lockedAt: NOW - 5n })); // locked since its request
    store.requests = [
      request(1, ALICE),
      request(2, BOB), // locked before its request
      request(3, DEST), // not granted
      request(4, SIGNER), // protected mode off
      request(5, CAROL, 60),
      request(6, OLD_1, 2 * 3600), // older than an hour
      request(7, OLD_2, 3 * 86400), // older than a day: silent
      request(8, ALICE), // sent again: one lock answers both
    ];
    const r = await run(true, false);
    expect(d.sent.map((s) => [s.fn, s.args])).toEqual([['lockVaultFor', [ALICE]], ['lockVaultFor', [BOB]]]);
    expect(r.locks!.map((l) => l.outcome)).toEqual(['locked', 'locked-again', 'not-allowed', 'not-protected', 'already-locked', 'expired', 'dropped-old']);
    expect(r.released, 'the lock cancelled the payout before the release step').toEqual([]);
    // The agent answers every outcome in the chat but the silent one; the
    // keeper sends no answer of its own.
    expect(store.answered).toEqual([
      [ALICE, 'locked'],
      [BOB, 'locked-again'],
      [DEST, 'not-allowed'],
      [SIGNER, 'not-protected'],
      [CAROL, 'already-locked'],
      [OLD_1, 'expired'],
    ]);
    expect(sent, 'no LOCK answer goes through the alert seam').toEqual([]);
    expect([...store.handled]).toEqual([
      [1, 'locked'],
      [8, 'locked'],
      [2, 'locked-again'],
      [3, 'not-allowed'],
      [4, 'not-protected'],
      [5, 'already-locked'],
      [6, 'expired'],
      [7, 'dropped-old'],
    ]);
    expect(r.locks!.every((l) => l.recorded === true)).toBe(true);
    expect(r.locks!.map((l) => l.answered)).toEqual([true, true, true, true, true, true, null]);
    sent = [];
    d.sent = [];
    const again = await run(true, false);
    expect(again.locks, 'a handled request is never read again').toEqual([]);
    expect(sent).toEqual([]);
  });

  it('locks an already-locked account again, so a pending unlock cannot mature in the same run', async () => {
    d.lockGranted.add(BOB);
    d.accounts.set(BOB, account({ locked: true, pendingUnlockAt: NOW - 5n }));
    ledger.add('ProtectionSettingRequested', { account: BOB, action: 4, value: '0', at: String(NOW - 5n) });
    store.requests = [request(1, BOB)];
    const r = await run(true, false);
    expect(r.locks!.map((l) => l.outcome)).toEqual(['locked-again']);
    expect(store.answered).toEqual([[BOB, 'locked-again']]);
    expect(d.sent.map((s) => s.fn)).toEqual(['lockVaultFor']);
    expect(d.accounts.get(BOB)!.locked, 'the unlock was dropped, not applied').toBe(true);
  });

  it('passes over a wallet whose settings cannot be read, and tries it after the others next run however often it sends LOCK', async () => {
    d.lockGranted.add(BOB);
    d.settingsUnreadable.add(ALICE);
    store.requests = [request(1, ALICE, 2 * 3600), request(2, BOB), request(3, ALICE)];
    const r = await run(true, false);
    expect(r.locks!.map((l) => [l.wallet, l.outcome]), 'the one behind it has its turn').toEqual([[BOB, 'locked-again']]);
    expect(r.unread.get(`lock:${ALICE}`)).toMatch(/its account's settings/);
    expect(store.handled.has(1), 'its own fresh LOCK is never dropped').toBe(false);
    d.settingsUnreadable.clear();
    d.lockGranted.add(ALICE);
    d.accounts.set(CAROL, account({ enabled: false }));
    store.requests.push(request(4, CAROL));
    const again = await run(true, false);
    expect(again.locks!.map((l) => [l.wallet, l.outcome])).toEqual([[CAROL, 'not-protected'], [ALICE, 'locked']]);
  });

  it('stops the LOCK step after a few unread wallets in a row, and starts the next run at the ones it did not reach', async () => {
    d.lockGranted.add(BOB);
    for (const w of [ALICE, CAROL, DEST]) d.settingsUnreadable.add(w);
    store.requests = [request(1, ALICE), request(2, CAROL), request(3, DEST), request(4, BOB)];
    expect((await run(true, false)).locks).toEqual([]);
    const again = await run(true, false);
    expect(again.locks!.map((l) => l.wallet)).toEqual([BOB]);
  });

  it('goes on past a report the agent refuses for itself', async () => {
    d.lockGranted.add(ALICE);
    d.lockGranted.add(BOB);
    store.requests = [request(1, ALICE), request(2, BOB)];
    const mark = store.markHandled.bind(store);
    store.markHandled = async (c, w, id, o) => {
      if (w === ALICE) throw new AgentRequestFailed('/keeper/lock/handled', 400, 'bad-reason');
      return mark(c, w, id, o);
    };
    const r = await run(true, false);
    expect(r.locks!.map((l) => [l.wallet, l.recorded])).toEqual([[ALICE, null], [BOB, true]]);
  });

  it('answers a request that needs no lock once the lock budget is used', async () => {
    const many = Array.from({ length: STEP_SENDS.lock + 1 }, (_, i) => `0x${(0xa00 + i).toString(16).padStart(40, '0')}` as Address);
    for (const w of many) {
      d.accounts.set(w, account());
      d.lockGranted.add(w);
    }
    store.requests = [...many.map((w, i) => request(i + 1, w)), request(90, SIGNER)];
    const r = await run(true, false);
    expect(r.locks!.map((l) => l.outcome)).toEqual([...Array(STEP_SENDS.lock).fill('locked'), 'not-protected']);
    expect((await run(true, false)).locks!.map((l) => l.wallet), 'the one without a send keeps its place').toEqual([many.at(-1)]);
  });

  it('reads requests again when their report did not land, and never locks for them twice', async () => {
    d.lockGranted.add(ALICE);
    d.lockGranted.add(BOB);
    store.requests = [request(1, ALICE), request(2, BOB)];
    store.markFails = true;
    const r = await run(true, false);
    expect(r.locks, 'it stops at the first unreported request').toEqual([{ wallet: ALICE, outcome: 'locked', answered: null, recorded: null }]);
    expect(r.unread.get(`lock:${ALICE}`)).toMatch(/the report of its LOCK request/);
    expect(describeReport(r)).toMatch(/\(locked, not reported\)/);
    store.markFails = false;
    const again = await run(true, false);
    // The lock postdates Alice's request, so it is not made again.
    expect(again.locks!.map((l) => [l.wallet, l.outcome])).toEqual([[ALICE, 'already-locked'], [BOB, 'locked-again']]);
    expect(d.sent.filter((s) => s.fn === 'lockVaultFor').map((s) => s.args)).toEqual([[ALICE], [BOB]]);
    expect(store.handled.size).toBe(2);
  });

  it('records a lock whose receipt arrived after the read cutoff', async () => {
    d.lockGranted.add(ALICE);
    store.requests = [request(1, ALICE)];
    // The read window (deadline less the send reserve) is spent when the
    // receipt arrives: the record is still written.
    const deadline = Date.now() + SEND_RESERVE_MS + 300;
    d.receiptDelayMs = 600;
    const r = await protectedOnce(CHAIN, DIAMOND, {
      client: d.client(),
      readClient: d.client(),
      context: () => d.ctx(),
      sendDeadline: deadline,
      cursors,
      ledger,
      telegram: { lock: true, alerts: false, store, notify, nowSec: () => NOW_SEC },
    });
    expect(r.locks!.map((l) => [l.wallet, l.outcome])).toEqual([[ALICE, 'locked']]);
    expect(store.handled.get(1)).toBe('locked');
  });

  it('leaves a request it could not finish for the next run', async () => {
    d.lockGranted.add(ALICE);
    store.requests = [request(1, ALICE)];
    d.paused = true; // does not stop a lock
    const r = await protectedOnce(CHAIN, DIAMOND, {
      client: d.client(),
      readClient: d.client(),
      context: () => null, // no signing key: the send is skipped
      sendDeadline: Number.POSITIVE_INFINITY,
      cursors,
      ledger,
      telegram: { lock: true, alerts: false, store, notify, nowSec: () => NOW_SEC },
    });
    expect(r.locks).toEqual([]);
    expect(store.answered).toEqual([]);
    expect(store.handled.size).toBe(0);
  });

  it('alerts the owner on a lock, a queued payout and a proposed replacement, as data for the agent and as text for Push', async () => {
    store.subs.set(`${CHAIN}:${ALICE}`, { push: true, locale: 'en' });
    store.chats.set(ALICE, '42');
    const at = NOW_SEC - 30;
    ledger.rows.push({ kind: 'VaultLocked', args: { account: ALICE, by: SIGNER }, blockAt: at, block: 1, log: 0, tx: '0x' });
    ledger.rows.push({ kind: 'PayoutQueued', args: { account: ALICE, id: '9', asset: ASSET, kind: '0', tokenId: '0', amount: '2500000', recipient: DEST, releaseAt: String(NOW_SEC + 3600) }, blockAt: at, block: 2, log: 0, tx: '0x' });
    ledger.rows.push({ kind: 'ReplacementProposed', args: { account: ALICE, nominee: BOB, by: SIGNER, round: '1' }, blockAt: at, block: 3, log: 0, tx: '0x' });
    ledger.rows.push({ kind: 'VaultLocked', args: { account: BOB, by: BOB }, blockAt: at, block: 4, log: 0, tx: '0x' }); // no chat, no Push
    ledger.rows.push({ kind: 'VaultLocked', args: { account: ALICE, by: ALICE }, blockAt: NOW_SEC - 7200, block: 5, log: 0, tx: '0x' }); // stale
    const r = await run(false, true);
    expect(r.alerts).toEqual({ sent: 3, undelivered: 0, retrying: 0, stale: 1, unsubscribed: 1, copies: 0, copiesMissed: 0 });
    // Telegram is always asked (only the agent knows who linked a chat);
    // Push only for a subscriber.
    expect(sent.map((a) => [tgTo(a), pushTo(a)])).toEqual([[ALICE, ALICE], [ALICE, ALICE], [ALICE, ALICE], [BOB, null]]);
    expect(sent[0].message.alert).toEqual({ kind: 'locked', by: SIGNER });
    expect(sent[1].message.alert).toEqual({
      kind: 'payout',
      what: `2.5 USDC (${ASSET.slice(0, 8)}…${ASSET.slice(-6)})`,
      recipient: DEST,
      releaseAt: NOW_SEC + 3600,
      // The app's rendering of the same code (`formatRequestCode`).
      code: 'AADYSA',
      // LOCK is off in this run, so the payout alert does not suggest it (Codex #3092 r11).
      lockHint: false,
    });
    for (const a of sent.slice(0, 3)) expect(pushText(a), 'the Push text is the wording the agent renders').toBe(tgText(a));
    expect(tgText(sent[0])).toContain(`locked by ${SIGNER}, a wallet allowed to lock it`);
    // The lock settles the borrowings' waiting changes too, and says so.
    expect(tgText(sent[0])).toContain('Every loan waiting to join one of the account\'s borrowings was cancelled too');
    expect(tgText(sent[0])).toContain('so was every exit-instruction change still waiting');
    expect(tgText(sent[0])).not.toContain('applied');
    expect(tgText(sent[0])).toContain('Set any of them again after unlocking');
    expect(tgText(sent[1])).toContain(`to ${DEST}`);
    expect(tgText(sent[1])).toContain('Request code AADYSA');
    expect(tgText(sent[1])).toContain('lock the vault in the app');
    expect(tgText(sent[2])).toContain(`naming ${BOB}`);
    // The owner cannot cancel while a signer holds a lock, and is told so.
    expect(tgText(sent[2])).toContain('only a signer can cancel it');
    expect(cursors.rows.get(ALERT_NEXT_ITEM)).toBe(encodePos(ledger.rows[4]));
    // Read again: nothing is alerted twice.
    sent = [];
    await run(false, true);
    expect(sent).toEqual([]);
  });

  describe('events that arrived late', () => {
    const SINCE = NOW_SEC - 1800;
    const lock = (block: number, p: Partial<LedgerRow> = {}, account: Address = ALICE) =>
      ledger.rows.push({ kind: 'VaultLocked', args: { account, by: account }, blockAt: SINCE - 60, block, log: 0, tx: `0x${block}`, fromVault: true, ...p });
    const arrive = (id: number, from: number, to: number, p: Partial<LateRange> = {}) => ledger.late.push({ id, from, to, since: SINCE, arrivedAt: NOW_SEC - 20, ...p });

    beforeEach(() => {
      store.subs.set(`${CHAIN}:${ALICE}`, { push: true, locale: 'en' });
      store.chats.set(ALICE, '42');
      cursors.rows.set(ALERT_NEXT_ITEM, encodePos({ block: 100, log: 0 }));
    });

    it('tells the owner once, late, of an event the cursor had already passed', async () => {
      lock(50);
      expect((await run(false, true)).alerts!.sent, 'behind the cursor').toBe(0);
      arrive(3, 40, 60);
      expect((await run(false, true)).alerts!.sent).toBe(1);
      expect(sent[0].message).toMatchObject({ wallet: ALICE, happenedAt: SINCE - 60, alert: { kind: 'locked' } });
      expect(tgText(sent[0]).split('\n')[0]).toMatch(/^Late alert: this happened at \d{4}-\d\d-\d\d \d\d:\d\d UTC/);
      expect(pushText(sent[0])).toBe(tgText(sent[0]));
      expect(cursors.rows.get(ALERT_LATE_ITEM)).toBe('3/');
      expect((await run(false, true)).alerts!.sent, 'never again').toBe(0);
    });

    it("tells only the vaults' own rows of the range", async () => {
      lock(50, { fromVault: undefined });
      lock(61); // past the range
      arrive(3, 40, 60);
      expect((await run(false, true)).alerts).toMatchObject({ sent: 0, stale: 0 });
    });

    it('tells once an event the ordinary cursor has still to reach', async () => {
      lock(150);
      arrive(3, 140, 160);
      expect((await run(false, true)).alerts).toMatchObject({ sent: 1, stale: 0 });
      expect(sent[0].message.happenedAt).toBe(SINCE - 60);
      expect((await run(false, true)).alerts!.sent).toBe(0);
    });

    it('tells one the ordinary cursor would find too old', async () => {
      lock(150, { blockAt: NOW_SEC - 7000 });
      arrive(3, 140, 160, { since: NOW_SEC - 6900 });
      expect((await run(false, true)).alerts).toMatchObject({ sent: 1, stale: 0 });
      expect(sent[0].message.happenedAt).toBe(NOW_SEC - 7000);
    });

    it('passes an event that was old when its range was refused, and a range that arrived long ago', async () => {
      lock(50, { blockAt: SINCE - 3601 });
      lock(70);
      arrive(3, 40, 60);
      arrive(4, 65, 75, { arrivedAt: NOW_SEC - 3601 });
      expect((await run(false, true)).alerts).toMatchObject({ sent: 0, stale: 2 });
      expect(cursors.rows.get(ALERT_LATE_ITEM)).toBe('4/');
    });

    it('holds the range while a channel refuses for now, and repeats nothing it sent', async () => {
      lock(50);
      lock(51, {}, BOB);
      store.subs.set(`${CHAIN}:${BOB}`, { push: true, locale: 'en' });
      arrive(3, 40, 60);
      outcomes = [SENT, { telegram: 'retry', push: 'retry' }];
      expect((await run(false, true)).alerts).toMatchObject({ sent: 1, retrying: 1 });
      expect(cursors.rows.get(ALERT_LATE_ITEM)).toBe('0/50:0');
      sent = [];
      expect((await run(false, true)).alerts).toMatchObject({ sent: 1, retrying: 0 });
      expect(sent.map((a) => a.message.wallet)).toEqual([BOB]);
      expect(cursors.rows.get(ALERT_LATE_ITEM)).toBe('3/');
    });

    it('works a range longer than a page to its end', async () => {
      for (let i = 0; i < ALERT_PAGE + 5; i += 1) lock(200 + i, { blockAt: SINCE - 60 });
      cursors.rows.set(ALERT_NEXT_ITEM, encodePos({ block: 900, log: 0 }));
      arrive(3, 200, 400);
      expect((await run(false, true)).alerts!.sent).toBe(ALERT_PAGE + 5);
      expect(cursors.rows.get(ALERT_LATE_ITEM)).toBe('3/');
    });

    it('goes on with the ordinary alerts when the late ranges cannot be read', async () => {
      const unread = vi.spyOn(ledger, 'lateRanges').mockResolvedValue(null);
      lock(150);
      expect((await run(false, true)).alerts!.sent).toBe(1);
      // One that arrived late waits for its range to be read, and is told once.
      lock(170, {}, BOB);
      store.subs.set(`${CHAIN}:${BOB}`, { push: true, locale: 'en' });
      arrive(3, 165, 175);
      sent = [];
      expect((await run(false, true)).alerts!.sent).toBe(0);
      unread.mockRestore();
      expect((await run(false, true)).alerts!.sent).toBe(1);
      expect(sent.map((a) => a.message.wallet)).toEqual([BOB]);
      expect((await run(false, true)).alerts!.sent).toBe(0);
    });
  });

  it('alerts the borrowing owner on a queued gather, and waits while the owner cannot be read', async () => {
    store.subs.set(`${CHAIN}:${ALICE}`, { push: true, locale: 'en' });
    store.chats.set(ALICE, '42');
    const at = NOW_SEC - 30;
    const effectiveAt = NOW_SEC + 86_400;
    d.borrowings.set(4n, ALICE);
    d.borrowingUnreadable.add(4n);
    ledger.rows.push({ kind: 'BorrowingGatherQueued', args: { borrowingId: '4', loanId: '11', setBy: SIGNER, effectiveAt: String(effectiveAt) }, blockAt: at, block: 1, log: 0, tx: '0x' });
    ledger.rows.push({ kind: 'BorrowingGatherQueued', args: { borrowingId: '5', loanId: '12', setBy: SIGNER, effectiveAt: String(effectiveAt) }, blockAt: NOW_SEC - 7200, block: 2, log: 0, tx: '0x' }); // stale: no read
    let r = await run(false, true);
    expect(r.alerts).toEqual({ sent: 0, undelivered: 0, retrying: 0, stale: 1, unsubscribed: 0, copies: 0, copiesMissed: 0 });
    expect(sent).toEqual([]);
    expect(decodePlace(cursors.rows.get(ALERT_NEXT_ITEM)).after, 'the cursor stays before it').toBeNull();
    d.borrowingUnreadable.clear();
    r = await run(false, true);
    expect(r.alerts).toEqual({ sent: 1, undelivered: 0, retrying: 0, stale: 0, unsubscribed: 0, copies: 0, copiesMissed: 0 });
    expect(sent.map((a) => [tgTo(a), pushTo(a)])).toEqual([[ALICE, ALICE]]);
    expect(sent[0].message.wallet).toBe(ALICE);
    expect(sent[0].message.alert).toEqual({ kind: 'gather', loanId: 11, borrowingId: 4, by: SIGNER, effectiveAt });
    expect(pushText(sent[0])).toBe(tgText(sent[0]));
    expect(tgText(sent[0])).toContain('Locking the vault also cancels it');
    expect(cursors.rows.get(ALERT_NEXT_ITEM)).toBe(encodePos(ledger.rows[1]));
  });

  it('alerts the manager on every delayed change, from the vault and from the Diamond, and says a lock ends it (#3797, #4028)', async () => {
    store.subs.set(`${CHAIN}:${ALICE}`, { push: true, locale: 'en' });
    store.chats.set(ALICE, '42');
    const at = NOW_SEC - 30;
    const due = NOW_SEC + 2 * 86_400;
    const row = (kind: string, args: Record<string, unknown>) =>
      ledger.rows.push({ kind, args, blockAt: at, block: ledger.rows.length + 1, log: 0, tx: '0x' });
    row('SignerAddRequested', { account: ALICE, signer: BOB, readyAt: String(due), by: ALICE });
    row('ProtectionSettingRequested', { account: ALICE, action: '4', value: '0', at: String(due), by: SIGNER });
    row('ProtectionSettingRequested', { account: ALICE, action: '2', value: String(86_400 * 3), at: String(due), by: ALICE });
    row('ProtectionSettingRequested', { account: ALICE, action: '1', value: '0', at: String(due), by: ALICE }); // switching on: not a loosening
    row('SettingChangeRequested', { account: ALICE, kind: '4', value: '0', effectiveAt: String(due) });
    row('RecoveryClaimRequested', { account: ALICE, recovery: DEST, requestedAt: String(at), runnableAt: String(due), lapsesAt: String(due + 86_400) });
    row('ReadyTopUpRequested', { account: ALICE, asset: ASSET, amount: '2500000', liveAt: String(due) });
    row('ExitInstructionChangeQueued', { borrowingId: '4', owner: ALICE, setBy: SIGNER, settings: {}, effectiveAt: String(due), settingsVersion: '2' });
    row('RecoveryClaimSettingRequested', { account: ALICE, wait: '0', at: String(due), by: ALICE }); // the classifier states the wait as asked
    const r = await run(false, true);
    // The switch-on is no step: it alerts nobody and is not counted.
    expect(r.alerts).toEqual({ sent: 8, undelivered: 0, retrying: 0, stale: 0, unsubscribed: 0, copies: 0, copiesMissed: 0 });
    const alerts = sent.map((a) => a.message.alert);
    const base = {
      kind: 'protectionStep',
      phase: 'requested',
      subject: null,
      other: null,
      ref: null,
      value: null,
      amount: null,
      payout: null,
      exit: null,
      until: null,
      effectiveAt: due,
      lockHint: false,
    };
    expect(alerts).toEqual([
      { ...base, step: 'signerAdd', subject: BOB, by: ALICE },
      { ...base, step: 'unlock', by: SIGNER },
      { ...base, step: 'delayLower', value: String(3 * 86_400), by: ALICE },
      { ...base, step: 'cosignOff', by: null },
      { ...base, step: 'recoveryClaim', subject: DEST, by: DEST, until: { label: 'claimLapses', at: due + 86_400 } },
      { ...base, step: 'readyTopUp', subject: ASSET, value: '2500000', amount: `2.5 USDC (${ASSET.slice(0, 8)}…${ASSET.slice(-6)})`, by: ALICE },
      {
        ...base,
        step: 'exitLoosen',
        value: '4',
        by: SIGNER,
        exit: { form: null, levelHf: null, targetHf: null, toleranceBps: null, actInFastMarket: null },
      },
      { ...base, step: 'claimSetting', value: '0', by: ALICE },
    ]);
    // Every one goes to the account's manager, on both channels.
    expect(sent.map((a) => [tgTo(a), pushTo(a)])).toEqual(Array(8).fill([ALICE, ALICE]));
    for (const a of sent) expect(pushText(a)).toBe(tgText(a));
    expect(cursors.rows.get(ALERT_NEXT_ITEM)).toBe(encodePos(ledger.rows[8]));
  });

  describe('every protection step, as the one classifier reads it (#4890)', () => {
    const at = NOW_SEC - 30;
    const soon = NOW_SEC + 86_400;
    const tx = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;
    // A transaction's rows share its block and take the next log indexes, as
    // the chain writes them; a new transaction starts the next block.
    const row = (kind: string, args: Record<string, unknown>, txn: number) => {
      const last = ledger.rows[ledger.rows.length - 1];
      const same = last !== undefined && last.tx === tx(txn);
      ledger.rows.push({ kind, args, blockAt: at, block: same ? last.block : (last?.block ?? 0) + 1, log: same ? last.log + 1 : 0, tx: tx(txn) });
    };

    it('alerts a cancel, a clear, a completed recovery, an owner replacement, a tier raise and a pair consent', async () => {
      store.chats.set(ALICE, '42');
      row('SignerChangeCancelled', { account: ALICE, signer: BOB, by: SIGNER }, 1);
      row('RecoveryAddressCleared', { account: ALICE, recovery: DEST, by: ALICE }, 2);
      row('AccountRecovered', { account: ALICE, recovery: DEST, by: DEST, role: '3' }, 3);
      row('PrimaryReplaced', { account: ALICE, newOwner: CAROL, cooldownUntil: String(soon) }, 4);
      row('VaultRiskTierSet', { vault: ALICE, level: '2', previousLevel: '1', usableFrom: String(soon) }, 5);
      row('VaultRiskTierSet', { vault: ALICE, level: '1', previousLevel: '2', usableFrom: String(at) }, 6); // a lowering tightens: no step
      row('IlliquidPairConsentSet', { vault: ALICE, lendAsset: ASSET, collAsset: DEST, consent: true, usableFrom: String(soon) }, 7);
      row('IlliquidPairConsentSet', { vault: ALICE, lendAsset: ASSET, collAsset: DEST, consent: false, usableFrom: '0' }, 8);
      const r = await run(false, true);
      expect(r.alerts).toEqual({ sent: 7, undelivered: 0, retrying: 0, stale: 0, unsubscribed: 0, copies: 0, copiesMissed: 0 });
      const steps = sent.map((a) => {
        const x = a.message.alert as { step: string; phase: string; subject: string | null; other: string | null; effectiveAt: number | null };
        return [x.step, x.phase, x.subject, x.other, x.effectiveAt];
      });
      expect(steps).toEqual([
        ['signerChange', 'cancelled', BOB, null, null],
        ['recoveryClear', 'completed', DEST, null, null],
        ['recoveryClaim', 'completed', DEST, null, null],
        ['replacement', 'completed', CAROL, null, null],
        ['riskTier', 'requested', null, null, soon],
        ['pairConsent', 'requested', ASSET, DEST, soon],
        ['pairConsentOff', 'completed', ASSET, DEST, null],
      ]);
      expect(sent.every((a) => tgTo(a) === ALICE)).toBe(true);
      // Only a step that still waits can be ended by a lock.
      expect(sent.map((a) => (a.message.alert as { lockHint: boolean }).lockHint)).toEqual(Array(7).fill(false));
      for (const a of sent) expect(tgText(a).length).toBeGreaterThan(0);
      expect(cursors.rows.get(ALERT_NEXT_ITEM)).toBe(encodePos(ledger.rows[7]));
    });

    it('tells a recovery step to the signers and to a recovered account\'s recovery address in force, never offering them LOCK (VLT-602)', async () => {
      store.chats.set(ALICE, '42');
      store.chats.set(SIGNER, '43');
      store.subs.set(`${CHAIN}:${CAROL}`, { push: true, locale: 'en' });
      d.signers.set(ALICE, [SIGNER, ALICE]); // the manager is not copied
      d.recovery.set(ALICE, { inForce: CAROL, recovered: true });
      row('RecoveryAddressRequested', { account: ALICE, recovery: DEST, at: String(soon), by: ALICE }, 1);
      row('SignerAdded', { account: ALICE, signer: BOB }, 2); // not a recovery step: no copies
      const r = await run(false, true);
      expect(r.alerts).toEqual({ sent: 2, undelivered: 0, retrying: 0, stale: 0, unsubscribed: 0, copies: 2, copiesMissed: 0 });
      expect(sent.map((a) => [tgTo(a), pushTo(a)])).toEqual([
        [ALICE, null],
        [SIGNER, null],
        [CAROL, CAROL],
        [ALICE, null],
      ]);
      // Each copy names the vault it is about.
      expect(sent.slice(1, 3).every((a) => a.message.wallet === ALICE)).toBe(true);
      expect(sent.slice(1, 3).every((a) => (a.message.alert as { lockHint: boolean }).lockHint === false)).toBe(true);
    });

    it('reads a retried replacement whole on the next run, from the cursor\'s own transaction (Codex #4916 r1)', async () => {
      store.chats.set(ALICE, '42');
      // One transaction moves the waiting nominee and proposes it again.
      row('ProtectionRoleChanged', { account: ALICE, role: '2', oldAddr: BOB, newAddr: DEST }, 1);
      row('ReplacementProposed', { account: ALICE, nominee: DEST, by: SIGNER, round: '2' }, 1);
      outcomes = [{ telegram: 'retry', push: 'off' }];
      const first = await run(false, true);
      expect(first.alerts).toMatchObject({ sent: 0, retrying: 1 });
      // The role change was passed over as part of the step: the cursor is on it.
      expect(cursors.rows.get(ALERT_NEXT_ITEM)).toBe(encodePos(ledger.rows[0]));
      sent = [];
      await run(false, true);
      expect(sent.map((a) => [a.message.alert.kind, (a.message.alert as { phase?: string }).phase])).toEqual([['protectionStep', 'replaced']]);
      expect(cursors.rows.get(ALERT_NEXT_ITEM)).toBe(encodePos(ledger.rows[1]));
    });

    it('states a released NFT payout by the kind and token id its record keeps (Codex #4916 r1)', async () => {
      store.chats.set(ALICE, '42');
      d.payouts.set(9n, { user: ALICE, state: 2, cosigned: false, releaseAt: NOW - 1n, recipient: DEST, amount: 1n, kind: 1, tokenId: 77n });
      row('PayoutReleased', { account: ALICE, id: '9', asset: ASSET, amount: '1', delivered: '1', recipient: DEST }, 1);
      await run(false, true);
      expect(sent).toHaveLength(1);
      const payout = (sent[0].message.alert as { payout: { amount: string; received: string } }).payout;
      expect(payout.amount).toMatch(/^NFT .* #77$/);
      expect(payout.received).toMatch(/^NFT .* #77$/);
    });

    it('keeps a release in its place while its payout record cannot be read', async () => {
      store.chats.set(ALICE, '42');
      d.payoutUnreadable.add(9n);
      row('PayoutReleased', { account: ALICE, id: '9', asset: ASSET, amount: '5', delivered: '5', recipient: DEST }, 1);
      const r = await run(false, true);
      expect(sent).toEqual([]);
      expect(r.unread.get('alert:9')).toMatch(/the asset of payout 9/);
      expect(cursors.rows.has(ALERT_NEXT_ITEM)).toBe(false);
    });

    it('tells the signers who stood before the step, when the step itself cleared them (Codex #4916 r2)', async () => {
      store.chats.set(ALICE, '42');
      store.chats.set(SIGNER, '43');
      // A switch-off empties the signer list, then drops the pending recovery address.
      d.signers.set(ALICE, []);
      d.signersBefore.set(ALICE, [SIGNER]);
      row('RecoveryAddressDropped', { account: ALICE, recovery: DEST }, 1);
      const r = await run(false, true);
      expect(r.alerts).toMatchObject({ sent: 1, copies: 1, copiesMissed: 0 });
      expect(sent.map((a) => tgTo(a))).toEqual([ALICE, SIGNER]);
    });

    it('tells the signers at the head and counts the rest missed when the state before the step is gone', async () => {
      store.chats.set(ALICE, '42');
      store.chats.set(SIGNER, '43');
      d.signers.set(ALICE, [SIGNER]);
      d.pastUnreadable.add(ALICE);
      row('RecoveryAddressCleared', { account: ALICE, recovery: DEST, by: ALICE }, 1);
      const r = await run(false, true);
      expect(r.alerts).toMatchObject({ sent: 1, copies: 1, copiesMissed: 1 });
      expect(r.unread.get('alert')).toMatch(/signers before block/);
    });

    it('sends the owner its alert and counts the copies missed when the signers cannot be read', async () => {
      store.chats.set(ALICE, '42');
      d.recoveryUnreadable.add(ALICE);
      row('RecoveryAddressCleared', { account: ALICE, recovery: DEST, by: ALICE }, 1);
      const r = await run(false, true);
      expect(r.alerts).toEqual({ sent: 1, undelivered: 0, retrying: 0, stale: 0, unsubscribed: 0, copies: 0, copiesMissed: 1 });
      expect(cursors.rows.get(ALERT_NEXT_ITEM)).toBe(encodePos(ledger.rows[0]));
    });

    it('drops a role change that restates a step of the same transaction, and alerts one that stands alone', async () => {
      store.chats.set(ALICE, '42');
      row('PrimaryReplaced', { account: ALICE, newOwner: CAROL, cooldownUntil: String(soon) }, 1);
      row('ProtectionRoleChanged', { account: ALICE, role: '0', oldAddr: ALICE, newAddr: CAROL }, 1);
      row('ProtectionRoleChanged', { account: ALICE, role: '1', oldAddr: BOB, newAddr: SIGNER }, 2);
      const r = await run(false, true);
      expect(r.alerts.sent).toBe(2);
      expect(sent.map((a) => (a.message.alert as { step: string }).step)).toEqual(['replacement', 'role']);
      expect(cursors.rows.get(ALERT_NEXT_ITEM)).toBe(encodePos(ledger.rows[2]));
    });

    it('holds back a transaction the page cuts in two, and reads it whole on the next run', async () => {
      store.chats.set(ALICE, '42');
      for (let i = 0; i < ALERT_PAGE - 1; i += 1) row('SignerAdded', { account: ALICE, signer: BOB }, 100 + i);
      row('PrimaryReplaced', { account: ALICE, newOwner: CAROL, cooldownUntil: String(soon) }, 1); // the page's last row
      row('ProtectionRoleChanged', { account: ALICE, role: '0', oldAddr: ALICE, newAddr: CAROL }, 1); // past the page
      await run(false, true);
      expect(sent).toHaveLength(ALERT_PAGE - 1);
      expect(cursors.rows.get(ALERT_NEXT_ITEM)).toBe(encodePos(ledger.rows[ALERT_PAGE - 2]));
      sent = [];
      await run(false, true);
      expect(sent.map((a) => (a.message.alert as { step: string }).step)).toEqual(['replacement']);
      expect(cursors.rows.get(ALERT_NEXT_ITEM)).toBe(encodePos(ledger.rows[ALERT_PAGE]));
    });
  });

  describe('the LOCK advice in a payout alert', () => {
    const queue = () =>
      ledger.rows.push({ kind: 'PayoutQueued', args: { account: ALICE, id: '9', asset: ASSET, kind: '0', tokenId: '0', amount: '2500000', recipient: DEST, releaseAt: String(NOW_SEC + 3600) }, blockAt: NOW_SEC - 30, block: 1, log: 0, tx: '0x' });

    it('suggests LOCK in the Telegram message where a LOCK from the linked chat would lock the vault (Codex #3092 r11)', async () => {
      d.lockGranted.add(ALICE);
      store.chats.set(ALICE, '42');
      queue();
      await run(true, true);
      expect(sent).toHaveLength(1);
      expect(tgText(sent[0])).toContain('send LOCK');
      // The advice was simulated, never sent.
      expect(d.sent.filter((s) => s.fn === 'lockVaultFor')).toEqual([]);
    });

    it('keeps the LOCK advice out of the Push text, which may reach an owner with no chat to send LOCK from (Codex #3092 r12)', async () => {
      d.lockGranted.add(ALICE);
      store.subs.set(`${CHAIN}:${ALICE}`, { push: true, locale: 'en' });
      queue();
      await run(true, true);
      expect(sent).toHaveLength(1);
      expect(pushTo(sent[0])).toBe(ALICE);
      expect(pushText(sent[0])).not.toContain('send LOCK');
      expect(pushText(sent[0])).toContain('lock the vault in the app');
    });

    it('gives the app-only advice when the owner has not granted the keeper the lock', async () => {
      store.chats.set(ALICE, '42');
      queue();
      await run(true, true);
      expect(sent).toHaveLength(1);
      expect(tgText(sent[0])).not.toContain('send LOCK');
      expect(tgText(sent[0])).toContain('lock the vault in the app');
    });
  });

  it("sends a retired account's alerts to its controller, never to the old wallet (Codex #3092 r9)", async () => {
    d.accounts.set(ALICE, account({ retired: true, controller: BOB }));
    store.subs.set(`${CHAIN}:${ALICE}`, { push: true, locale: 'en' }); // the old wallet's channels
    store.chats.set(ALICE, '42');
    store.subs.set(`${CHAIN}:${BOB}`, { push: true, locale: 'en' });
    store.chats.set(BOB, '7');
    const at = NOW_SEC - 30;
    ledger.rows.push({ kind: 'VaultLocked', args: { account: ALICE, by: BOB }, blockAt: at, block: 1, log: 0, tx: '0x' });
    ledger.rows.push({ kind: 'ReplacementProposed', args: { account: ALICE, nominee: DEST, by: SIGNER, round: '2' }, blockAt: at, block: 2, log: 0, tx: '0x' });
    ledger.rows.push({ kind: 'PayoutQueued', args: { account: ALICE, id: '9', asset: ASSET, kind: '0', tokenId: '0', amount: '2500000', recipient: DEST, releaseAt: String(NOW_SEC + 3600) }, blockAt: at, block: 3, log: 0, tx: '0x' });
    const r = await run(true, true); // LOCK on: only the retirement withholds the advice
    expect(r.alerts!.sent).toBe(3);
    expect(sent.map((a) => [tgTo(a), a.message.wallet, pushTo(a)])).toEqual([[BOB, ALICE, BOB], [BOB, ALICE, BOB], [BOB, ALICE, BOB]]);
    // The text still names the vault, and a lock by its controller is the owner's own.
    expect(tgText(sent[0])).toContain(ALICE.slice(0, 6));
    expect(tgText(sent[0])).not.toContain('a wallet allowed to lock it');
    // A LOCK from the controller's chat would lock the controller's own
    // vault, so the payout alert does not offer it (Codex #3092 r10).
    expect(tgText(sent[2])).not.toContain('send LOCK');
    expect(tgText(sent[2])).toContain('lock the vault in the app');
  });

  it('shows a token id too long for the alert with its ends around an ellipsis, never cut short silently', async () => {
    store.subs.set(`${CHAIN}:${ALICE}`, { push: true, locale: 'en' });
    const max = (2n ** 256n - 1n).toString();
    ledger.rows.push({ kind: 'PayoutQueued', args: { account: ALICE, id: '9', asset: ASSET, kind: '2', tokenId: max, amount: '1', recipient: DEST, releaseAt: String(NOW_SEC + 3600) }, blockAt: NOW_SEC - 30, block: 1, log: 0, tx: '0x' });
    await run(false, true);
    const alert = sent[0].message.alert as { what: string };
    expect(alert.what).toBe(`1 × ${ASSET.slice(0, 8)}…${ASSET.slice(-6)} #1157920892…3129639935`);
    expect(pushText(sent[0])).toContain('#1157920892…3129639935');
  });

  it('shortens only a number too long to show whole', () => {
    expect(shortDigits('123456789012345678901234')).toBe('123456789012345678901234');
    expect(shortDigits('1234567890123456789012345')).toBe('1234567890…6789012345');
  });

  it("waits for a payout alert's request code rather than alerting without it", async () => {
    store.chats.set(ALICE, '42');
    d.codeFails = true;
    ledger.rows.push({ kind: 'PayoutQueued', args: { account: ALICE, id: '9', asset: ASSET, kind: '0', tokenId: '0', amount: '1', recipient: DEST, releaseAt: '0' }, blockAt: NOW_SEC, block: 1, log: 0, tx: '0x' });
    const r = await run(false, true);
    expect(r.alerts!.sent).toBe(0);
    expect(cursors.rows.has(ALERT_NEXT_ITEM)).toBe(false);
    d.codeFails = false;
    expect((await run(false, true)).alerts!.sent).toBe(1);
  });

  it('says it is working LOCK requests only while it can sign', async () => {
    await run(true, false);
    expect(store.polls, 'a keeper with a key asks the agent, which is the heartbeat').toBe(1);
    store.polls = 0;
    const r = await protectedOnce(CHAIN, DIAMOND, {
      client: d.client(),
      readClient: d.client(),
      context: () => null,
      sendDeadline: Number.POSITIVE_INFINITY,
      cursors,
      ledger,
      telegram: { lock: true, alerts: false, store, notify, nowSec: () => NOW_SEC },
    });
    expect(store.polls, 'no key, no poll: the agent stops taking LOCK').toBe(0);
    expect(r.unread.get('lock')).toMatch(/a signing key for this chain/);
    await run(false, true);
    expect(store.polls, 'nor while the LOCK step is off').toBe(0);
  });

  it("holds an account's releases while its LOCK request waits for the next run", async () => {
    // Five owners ask to lock; the step's share is four sends a run, so the
    // fifth waits. Its payout is due, and must not go before its lock.
    const owners = [1, 2, 3, 4, 5].map((n) => `0x${(0xc00 + n).toString(16).padStart(40, '0')}` as Address);
    owners.forEach((o, i) => {
      d.accounts.set(o, account());
      d.lockGranted.add(o);
      store.requests.push(request(i + 1, o));
    });
    const last = owners[4]!;
    d.payouts.set(1n, { user: last, state: 1, cosigned: false, releaseAt: NOW - 1n, recipient: DEST, amount: 100n });
    ledger.add(PAYOUT_EVENT, { account: last, id: '1' });
    const r = await run(true, false);
    expect(d.sent.filter((s) => s.fn === 'lockVaultFor')).toHaveLength(4);
    expect(r.released).toEqual([]);
    expect(r.waiting.get('payout-lock-requested')).toBe(1);
    // The next run locks it, and the lock cancels the payout.
    const again = await run(true, false);
    expect(again.locks!.map((l) => [l.wallet, l.outcome])).toEqual([[last, 'locked']]);
    expect(again.released).toEqual([]);
  });

  it('releases nothing when the open LOCK requests cannot be read', async () => {
    d.payouts.set(1n, { user: ALICE, state: 1, cosigned: false, releaseAt: NOW - 1n, recipient: ALICE, amount: 100n });
    ledger.add(PAYOUT_EVENT, { account: ALICE, id: '1' });
    store.pendingFails = true;
    const r = await run(true, false);
    expect(r.released).toEqual([]);
    expect(r.unread.get('release')).toMatch(/no payout is released this run/);
    store.pendingFails = false;
    expect((await run(true, false)).released.map((x) => x.id)).toEqual([1n]);
  });

  it('keeps an alert no channel took but one may, and passes over one refused for good', async () => {
    store.subs.set(`${CHAIN}:${ALICE}`, { push: true, locale: 'en' });
    const at = NOW_SEC - 30;
    ledger.rows.push({ kind: 'VaultLocked', args: { account: ALICE, by: ALICE }, blockAt: at, block: 1, log: 0, tx: '0x' });
    ledger.rows.push({ kind: 'VaultLocked', args: { account: ALICE, by: SIGNER }, blockAt: at, block: 2, log: 0, tx: '0x' });
    outcomes = [{ telegram: 'retry', push: 'refused' }];
    const first = await run(false, true);
    expect(first.alerts).toMatchObject({ sent: 0, retrying: 1, undelivered: 0 });
    expect(cursors.rows.has(ALERT_NEXT_ITEM), 'the cursor stays before it').toBe(false);
    expect(describeReport(first)).toMatch(/owner-alerts=sent 0, retrying 1, undelivered 0/);
    // Next run: Telegram takes the first while Push may not have; the second
    // is refused on both, for good.
    outcomes = [{ telegram: 'sent', push: 'retry' }, { telegram: 'refused', push: 'refused' }];
    const second = await run(false, true);
    expect(second.alerts).toMatchObject({ sent: 1, retrying: 0, undelivered: 1 });
    expect(cursors.rows.get(ALERT_NEXT_ITEM)).toBe(encodePos(ledger.rows[1]));
  });

  it('runs the alerts before the LOCK step, and names a LOCK answer the agent recorded but could not deliver', async () => {
    d.lockGranted.add(ALICE);
    ledger.rows.push({ kind: 'VaultLocked', args: { account: ALICE, by: SIGNER }, blockAt: NOW_SEC - 30, block: 1, log: 0, tx: '0x' });
    store.requests = [request(1, ALICE)];
    store.answers = ['retry'];
    const r = await run(true, true);
    expect(trace).toEqual(['alert', 'report:locked']);
    // Recorded either way, and not reported again: the agent does not send
    // the answer later, so the run line says it did not arrive.
    expect(r.locks).toEqual([{ wallet: ALICE, outcome: 'locked', answered: false, recorded: true }]);
    expect(store.handled.get(1)).toBe('locked');
    expect(describeReport(r)).toMatch(/\(locked, answer not delivered\)/);
  });

  it('still locks for an owner who unlinked Telegram since, and the agent answers nowhere', async () => {
    d.lockGranted.add(ALICE);
    store.requests = [request(1, ALICE)];
    store.chats.delete(ALICE);
    const r = await run(true, false);
    expect(d.sent.map((s) => [s.fn, s.args])).toEqual([['lockVaultFor', [ALICE]]]);
    expect(r.locks).toEqual([{ wallet: ALICE, outcome: 'locked', answered: null, recorded: true }]);
    expect(store.answered, 'no chat is linked, so none is messaged').toEqual([]);
    expect(store.handled.get(1)).toBe('locked');
  });

  it('says so when the agent had the report already, and sends nothing twice', async () => {
    d.lockGranted.add(ALICE);
    store.requests = [request(1, ALICE)];
    store.alreadyHad = true;
    const r = await run(true, false);
    expect(r.locks).toEqual([{ wallet: ALICE, outcome: 'locked', answered: null, recorded: false }]);
    expect(store.answered).toEqual([]);
    expect(describeReport(r)).toMatch(/\(locked, already on record\)/);
  });

  it('stops the chain when the agent serves another Diamond, as the epoch fence does', async () => {
    d.payouts.set(1n, { user: ALICE, state: 1, cosigned: false, releaseAt: NOW - 1n, recipient: ALICE, amount: 100n });
    ledger.add(PAYOUT_EVENT, { account: ALICE, id: '1' });
    store.pollThrows = new AgentDiamondMismatch(CHAIN, '0x' + 'e'.repeat(40));
    await expect(run(true, false)).rejects.toBeInstanceOf(AgentDiamondMismatch);
    expect(d.sent, 'nothing was sent on chain').toEqual([]);
  });

  it("holds back only its own owner's alerts behind one that waits, and sends each once", async () => {
    const at = NOW_SEC - 30;
    for (const w of [ALICE, BOB]) store.chats.set(w, `chat-${w}`);
    const lock = (account: Address, by: Address, block: number) => ledger.rows.push({ kind: 'VaultLocked', args: { account, by }, blockAt: at, block, log: 0, tx: `0x${block}` });
    lock(ALICE, ALICE, 1);
    lock(BOB, BOB, 2);
    lock(ALICE, SIGNER, 3);
    lock(BOB, SIGNER, 4);
    outcomes = [{ telegram: 'retry', push: 'off' }];
    const first = await run(false, true);
    expect(first.alerts).toMatchObject({ sent: 2, retrying: 1 });
    expect(sent.map((a) => a.message.wallet)).toEqual([ALICE, BOB, BOB]);
    expect(decodePlace(cursors.rows.get(ALERT_NEXT_ITEM)), 'the cursor stays before the one that waits').toEqual({ after: null, ahead: [encodePos(ledger.rows[1]), encodePos(ledger.rows[3])] });
    sent = [];
    lock(BOB, BOB, 5);
    const second = await run(false, true);
    expect(second.alerts).toMatchObject({ sent: 3, retrying: 0 });
    expect(sent.map((a) => a.message.wallet), 'the one that waited comes after the others, its own order kept').toEqual([BOB, ALICE, ALICE]);
    expect(cursors.rows.get(ALERT_NEXT_ITEM)).toBe(encodePos(ledger.rows[4]));
    sent = [];
    await run(false, true);
    expect(sent).toEqual([]);
  });

  it("keeps one owner's alerts in order when a gather that names only its borrowing waits", async () => {
    const at = NOW_SEC - 30;
    d.borrowings.set(4n, ALICE);
    for (const w of [ALICE, BOB]) store.chats.set(w, 'c');
    const row = (kind: string, args: Record<string, unknown>, block: number) => ledger.rows.push({ kind, args, blockAt: at, block, log: 0, tx: `0x${block}` });
    row('BorrowingGatherQueued', { borrowingId: '4', loanId: '11', setBy: SIGNER, effectiveAt: String(NOW_SEC + 3600) }, 1);
    row('VaultLocked', { account: ALICE, by: ALICE }, 2);
    row('VaultLocked', { account: BOB, by: BOB }, 3);
    outcomes = [{ telegram: 'retry', push: 'off' }];
    await run(false, true);
    const told = () => sent.map((a) => [a.message.wallet, a.message.alert.kind]);
    expect(told(), "ALICE's lock waits behind her gather, BOB's does not").toEqual([[ALICE, 'gather'], [BOB, 'locked']]);
    sent = [];
    await run(false, true);
    expect(told()).toEqual([[ALICE, 'gather'], [ALICE, 'locked']]);
  });

  it('repeats only its own alert after a run whose place could not be recorded, never one an earlier run recorded', async () => {
    const at = NOW_SEC - 30;
    for (const w of [ALICE, BOB]) store.chats.set(w, 'c');
    const lock = (account: Address, block: number) => ledger.rows.push({ kind: 'VaultLocked', args: { account, by: account }, blockAt: at, block, log: 0, tx: `0x${block}` });
    lock(ALICE, 1);
    lock(BOB, 2);
    outcomes = [{ telegram: 'retry', push: 'off' }];
    await run(false, true);
    // The next run finishes the one that waited; its write is lost, as the
    // store loses one: said in the log, not thrown.
    const put = cursors.put;
    cursors.put = async () => {};
    sent = [];
    await run(false, true);
    expect(sent.map((a) => a.message.wallet)).toEqual([ALICE]);
    cursors.put = put;
    sent = [];
    await run(false, true);
    expect(sent.map((a) => a.message.wallet), "BOB's is still known as finished").toEqual([ALICE]);
    sent = [];
    await run(false, true);
    expect(sent).toEqual([]);
  });

  it('reads back the place it wrote, and one written before it had two parts', () => {
    const after = { block: 7, log: 2 };
    for (const place of [{ after: null, ahead: [] }, { after, ahead: [] }, { after, ahead: ['9:0', '9:4'] }, { after: null, ahead: ['9:0'] }]) {
      expect(decodePlace(encodePlace(place))).toEqual(place);
    }
    expect(decodePlace(encodePos(after))).toEqual({ after, ahead: [] });
    expect(decodePlace(undefined)).toEqual({ after: null, ahead: [] });
  });

  it('stops the alerts after a few owners in a row wait, and gives the others the next run', async () => {
    const owners = [ALICE, BOB, CAROL, DEST];
    owners.forEach((account, i) => {
      store.chats.set(account, 'c');
      ledger.rows.push({ kind: 'VaultLocked', args: { account, by: SIGNER }, blockAt: NOW_SEC - 30, block: i + 1, log: 0, tx: `0x${i}` });
    });
    outcomes = Array.from({ length: 3 }, () => ({ telegram: 'retry' as const, push: 'off' as const }));
    expect((await run(false, true)).alerts).toMatchObject({ sent: 0, retrying: 3 });
    sent = [];
    expect((await run(false, true)).alerts).toMatchObject({ sent: 4, retrying: 0 });
    expect(sent[0].message.wallet).toBe(DEST);
  });

  it('gives the alerts a share of the window: a slow channel leaves the LOCK step its time, and nothing sent is sent twice', async () => {
    d.lockGranted.add(ALICE);
    store.requests = [request(1, ALICE)];
    store.chats.set(BOB, '7');
    for (let b = 1; b <= 4; b++) ledger.rows.push({ kind: 'VaultLocked', args: { account: BOB, by: BOB }, blockAt: NOW_SEC - 30, block: b, log: 0, tx: '0x' });
    const slow = async (a: Alert): Promise<DeliveryOutcome> => {
      sent.push(a);
      if (tgTo(a) === BOB) await new Promise((res) => setTimeout(res, 600));
      return SENT;
    };
    // The read cutoff is 3 s away, so the alerts' share ends after 1 s:
    // two slow alerts go out, and the rest wait.
    const opts = () => ({
      client: d.client(),
      readClient: d.client(),
      context: () => d.ctx(),
      sendDeadline: Date.now() + SEND_RESERVE_MS + 3000,
      cursors,
      ledger,
      telegram: { lock: true, alerts: true, store, notify: slow, nowSec: () => NOW_SEC },
    });
    const r = await protectedOnce(CHAIN, DIAMOND, opts());
    expect(r.alerts!.sent).toBe(2);
    expect(r.unread.get('alert')).toMatch(/past the step's cutoff/);
    expect(cursors.rows.get(ALERT_NEXT_ITEM), 'written after each alert sent').toBe(encodePos(ledger.rows[1]));
    expect(d.sent.map((s) => s.fn), 'the LOCK step still ran').toEqual(['lockVaultFor']);
    sent = [];
    const again = await protectedOnce(CHAIN, DIAMOND, opts());
    expect(again.alerts!.sent).toBe(2);
    expect(sent.filter((a) => tgTo(a) === BOB), 'the next run starts at the third alert').toHaveLength(2);
    expect(cursors.rows.get(ALERT_NEXT_ITEM)).toBe(encodePos(ledger.rows[3]));
  });

  it("gives the LOCK step a share of the window: slow lock receipts leave the other owners' releases their time (Codex #3092 r10)", async () => {
    d.lockGranted.add(ALICE);
    d.lockGranted.add(BOB);
    d.accounts.set(BOB, account());
    d.accounts.set(DEST, account());
    d.payouts.set(1n, { user: DEST, state: 1, cosigned: false, releaseAt: NOW - 1n, recipient: DEST, amount: 100n });
    ledger.add(PAYOUT_EVENT, { account: DEST, id: '1' });
    store.requests = [request(1, ALICE), request(2, BOB)];
    d.receiptDelayMs = 1200;
    // The read cutoff is 2 s away, so the LOCK step starts locks only in the
    // first second: one lock goes out, and the payout is still released.
    const r = await protectedOnce(CHAIN, DIAMOND, {
      client: d.client(),
      readClient: d.client(),
      context: () => d.ctx(),
      sendDeadline: Date.now() + SEND_RESERVE_MS + 2000,
      cursors,
      ledger,
      telegram: { lock: true, alerts: false, store, notify, nowSec: () => NOW_SEC },
    });
    expect(d.sent.map((x) => [x.fn, x.args[0]])).toEqual([['lockVaultFor', ALICE], ['releasePayout', 1n]]);
    expect(r.locks!.map((l) => l.wallet)).toEqual([ALICE]);
  });

  it('runs neither step when its flag is off, and says so in the line', async () => {
    store.requests = [request(1, ALICE)];
    const r = await run(false, false);
    expect(r.locks).toBeNull();
    expect(r.alerts).toBeNull();
    expect(describeReport(r)).not.toMatch(/telegram-locks|owner-alerts/);
  });
});
