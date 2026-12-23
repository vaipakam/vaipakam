/**
 * The auto-pause watcher's chain side for one network (#4190): the role check
 * on its key, the pause status, the four signals' reads and the one send.
 *
 * Every read goes through the compiled ABIs (`DIAMOND_ABI_VIEM` for the
 * Diamond, `PriceGuardABI` for the guard's status, `VaultBeaconABI` and
 * `VaipakamTimelockABI` for the code-change events), with two named fragments
 * where no ABI is exported: the ERC-1967 `Upgraded` event every proxy emits,
 * and `VaultLedger.figures`, the read a vault answers through its `ledger`
 * entry. The only write is `AdminFacet.autoPause(reason)` from the watcher's
 * own key, simulated first.
 */
import {
  createPublicClient,
  decodeFunctionResult,
  encodeFunctionData,
  erc20Abi,
  http,
  keccak256,
  parseAbi,
  parseAbiItem,
  parseEventLogs,
  toHex,
  type AbiEvent,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { assertEpochsHold, EpochFenceRefusal } from '../src/epochFence';
import { LeaseLapsedBeforeBroadcast, requireLeaseForBroadcast, signGuarded, SigningRefused } from '../src/signingGuard';
import { sendTransport, type ProviderList } from '../src/providers';
import { broadcastPublic } from '../src/publicSends';
import { withGasLimitRule } from '../src/submissionQueue';
import { DIAMOND_ABI_VIEM, PriceGuardABI, VaipakamTimelockABI, VaultBeaconABI } from '@vaipakam/contracts/abis';
import { summarizeFailure } from '@vaipakam/lib/errorDescription';
import { isRevertError } from '@vaipakam/lib/swapRoutes';
import {
  roomBelowFloor,
  type AutoPauseChain,
  type AutoPauseSettings,
  type LedgerFigures,
  type LedgerUnread,
  type PauseStatus,
  type Reading,
  type RoleCheck,
  type SendOutcome,
} from '../src/autoPause';
import { checkCode, parseAnchor, type ChangeTx, type OwnershipChange, type CodeAnchor, type CodeCheck, type CodeReader, type Explanation, ownerCallIsChange } from '../src/autoPauseCode';

/**
 * Every Diamond role (`LibAccessControl`, the one list). The watcher's key
 * may hold WATCHER_ROLE and none of the others.
 */
export const DIAMOND_ROLES: readonly { name: string; id: Hex }[] = [
  { name: 'DEFAULT_ADMIN_ROLE', id: `0x${'00'.repeat(32)}` as Hex },
  ...[
    'ADMIN_ROLE',
    'PAUSER_ROLE',
    'UNPAUSER_ROLE',
    'KYC_ADMIN_ROLE',
    'ORACLE_ADMIN_ROLE',
    'RISK_ADMIN_ROLE',
    'VAULT_ADMIN_ROLE',
    'WATCHER_ROLE',
    'NOTIF_BILLER_ROLE',
    'KEEPER_ROLE',
    'EMERGENCY_REVOKER_ROLE',
  ].map((name) => ({ name, id: keccak256(toHex(name)) })),
];

/**
 * The roles that make their holder an owner of a watched contract: the
 * Diamond's admin roles, and the Timelock's (OpenZeppelin's) proposer,
 * executor and canceller. A grant or revoke of one alerts at once.
 */
export const OWNER_ROLES: readonly { name: string; id: Hex }[] = [
  DIAMOND_ROLES[0],
  ...['ADMIN_ROLE', 'PROPOSER_ROLE', 'EXECUTOR_ROLE', 'CANCELLER_ROLE'].map((name) => ({ name, id: keccak256(toHex(name)) })),
];

const ZERO = '0x0000000000000000000000000000000000000000' as Address;
const EIP1967_IMPL_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc' as Hex;
const EMPTY_CODE_HASH = keccak256('0x');
const ZERO_WORD = `0x${'00'.repeat(32)}` as Hex;
/** `IPriceGuard.PriceStatus.Divergent`: a price the guard does not trust. */
const PRICE_DIVERGENT = 2;
/** The most blocks one log request spans. */
const LOG_CHUNK = 2_000n;

/** ERC-1967's upgrade event; no exported ABI carries it. */
const UPGRADED = parseAbiItem('event Upgraded(address indexed implementation)');
/** The read a vault answers through `ledger(bytes)`; VaultLedger exports no ABI. */
const VAULT_LEDGER = parseAbi(['function figures(address asset, uint256 tokenId) view returns (uint256 tracked, uint256 liened, uint256 held)']);
const VAULT_LEDGER_ENTRY = parseAbi(['function ledger(bytes data) returns (bytes)']);

const eventsNamed = (abi: readonly unknown[], names: string[]) =>
  (abi as { type: string; name?: string }[]).filter((e) => e.type === 'event' && names.includes(e.name ?? '')) as unknown as AbiEvent[];

/** The Diamond events that change the code it routes to or the templates it names. */
export const DIAMOND_CHANGE_EVENTS = eventsNamed(DIAMOND_ABI_VIEM, ['DiamondCut', 'AdapterImplementationUpgraded', 'AggregatorAdapterUpgraded', 'VaultBeaconSet']);
/** The vault beacon's events that change the vault template. */
export const BEACON_CHANGE_EVENTS = eventsNamed(VaultBeaconABI as readonly unknown[], ['CurrentVaultVersionSet', 'VaultVersionRevoked']);
/** The Diamond's record of one adapter's migration onto its current template. */
const ADAPTER_MIGRATED = eventsNamed(DIAMOND_ABI_VIEM, ['AggregatorAdapterUpgraded']);
const CALL_EXECUTED = eventsNamed(VaipakamTimelockABI as readonly unknown[], ['CallExecuted']);
const CHANGE_EVENTS: AbiEvent[] = [...DIAMOND_CHANGE_EVENTS, ...BEACON_CHANGE_EVENTS, UPGRADED];
/** The beacon's owner-only proposals an execution takes. */
const PROPOSAL_EVENTS = eventsNamed(VaultBeaconABI as readonly unknown[], ['CurrentVaultVersionProposed', 'VaultRevokeProposed']);
/** Blocks after a proposal's opening second searched for its event (L2s put many blocks in one second). */
const PROPOSAL_WINDOW_BLOCKS = 50n;
/**
 * The events that move who owns a watched contract: an ownership transfer or
 * one started (Ownable2Step), and the Diamond's or Timelock's admin roles.
 */
const OWNERSHIP_EVENTS: AbiEvent[] = [
  ...eventsNamed(VaultBeaconABI as readonly unknown[], ['OwnershipTransferred', 'OwnershipTransferStarted']),
  ...eventsNamed(DIAMOND_ABI_VIEM, ['RoleGranted', 'RoleRevoked', 'RoleAdminChanged']),
];

/** A failure as one short line with every URL and credential removed (#2759): RPC errors carry the endpoint. */
const msg = (err: unknown) => summarizeFailure(err);
const lc = (a: string) => a.toLowerCase();

export interface AutoPauseChainOptions {
  chainId: number;
  name: string;
  providers: ProviderList;
  /** A second endpoint that confirms a code change, when set. */
  secondRpc?: string;
  diamond: Address;
  privateKey: Hex;
  /** The recorded admin (the bundle's `admin`). */
  admin: Address;
  /** The recorded Timelock (the bundle's `timelock`), when the network has one. */
  timelock?: Address;
  /** The ERC-20 assets of the open pairs (signals 1 and 2). */
  pairAssets: () => Promise<Address[]>;
  /** The ERC-20 assets a vault record can carry a lien or a held amount in (signal 4). */
  ledgerAssets: () => Promise<Address[]>;
  /** The network's anchor JSON as bundled, or undefined when it has none. */
  anchorJson: unknown;
}

export function autoPauseChain(opts: AutoPauseChainOptions): AutoPauseChain {
  const account = privateKeyToAccount(opts.privateKey);
  const transport = sendTransport(opts.providers, { timeout: 15_000, retryCount: 1 });
  const client = createPublicClient({ transport }) as PublicClient;
  const second = opts.secondRpc ? (createPublicClient({ transport: http(opts.secondRpc, { timeout: 15_000, retryCount: 1 }) }) as PublicClient) : null;
  const diamond = opts.diamond;
  const anchor: CodeAnchor | null = opts.anchorJson === undefined ? null : parseAnchor(opts.anchorJson);
  const anchorMissing =
    opts.anchorJson === undefined ? 'the bundle carries no storage-layout anchor for this network' : 'the bundled anchor for this network does not read as an anchor';

  const readOn = <T>(c: PublicClient, address: Address, abi: readonly unknown[], functionName: string, args: readonly unknown[], blockNumber?: bigint) =>
    c.readContract({ address, abi, functionName, args, blockNumber } as never) as Promise<T>;
  const readDiamond = <T>(functionName: string, args: readonly unknown[] = [], blockNumber?: bigint) =>
    readOn<T>(client, diamond, DIAMOND_ABI_VIEM, functionName, args, blockNumber);

  async function sameNetwork(c: PublicClient): Promise<void> {
    if ((await c.getChainId()) !== opts.chainId) throw new Error('an rpc endpoint serves a different network than configured');
  }

  /** A read that is zero when the call reverts (an unrouted or absent entry). */
  async function orZero(read: () => Promise<Address>): Promise<Address> {
    try {
      return await read();
    } catch (err) {
      if (isRevertError(err)) return ZERO;
      throw err;
    }
  }

  /** The anchor's reads on one endpoint, every one pinned to one block. */
  function codeReader(c: PublicClient, blockNumber: bigint): CodeReader {
    const onDiamond = <T>(fn: string, args: readonly unknown[] = []) => readOn<T>(c, diamond, DIAMOND_ABI_VIEM, fn, args, blockNumber);
    return {
      facetAddress: (selector) => onDiamond<Address>('facetAddress', [selector]),
      facetAddresses: async () => [...(await onDiamond<readonly Address[]>('facetAddresses'))],
      vaultBeacon: () => orZero(() => onDiamond<Address>('getVaultBeacon')),
      beaconImplementation: (beacon) => orZero(() => readOn<Address>(c, beacon, VaultBeaconABI as readonly unknown[], 'implementation', [], blockNumber)),
      adapterTemplate: () => orZero(() => onDiamond<Address>('aggregatorAdapterTemplate')),
      async implementationOf(proxy) {
        const word = (await c.getStorageAt({ address: proxy, slot: EIP1967_IMPL_SLOT, blockNumber })) ?? ZERO_WORD;
        return `0x${word.slice(-40)}` as Address;
      },
      async codeHash(a) {
        // EIP-1052 as the scripts read it: zero for an account that does not
        // exist, else the hash of its code (empty code hashes to keccak('')).
        const [code, balance, nonce] = await Promise.all([
          c.getCode({ address: a, blockNumber }),
          c.getBalance({ address: a, blockNumber }),
          c.getTransactionCount({ address: a, blockNumber }),
        ]);
        if (code && code !== '0x') return keccak256(code);
        if (balance === 0n && nonce === 0) return ZERO_WORD;
        return EMPTY_CODE_HASH;
      },
    };
  }

  async function compare(c: PublicClient, blockNumber: bigint): Promise<CodeCheck> {
    if (anchor === null) return { state: 'no-record', why: anchorMissing };
    return checkCode(diamond, anchor, codeReader(c, blockNumber));
  }

  const balanceAt = (token: Address, holder: Address, blockNumber: bigint) =>
    readOn<bigint>(client, token, erc20Abi, 'balanceOf', [holder], blockNumber);

  /**
   * Whether transaction `hash` carries the recorded owner's own step on
   * `target`: the recorded Timelock executing a call to it (or to the
   * Diamond, which drives the contracts it governs), or, before handover, the
   * recorded admin's own transaction while it still holds the Diamond's admin
   * role. The owner is always the bundle's record, never a live owner read.
   */
  /**
   * The explanation of an adapter migration, or null when `tx` is not one. The
   * Diamond's `AggregatorAdapterUpgraded` is explained outright; a watched
   * adapter proxy's `Upgraded` only when the same transaction carries that
   * event for this adapter and the new implementation is the template the
   * Diamond named at that block.
   */
  async function adapterMigration(tx: ChangeTx): Promise<string | null> {
    if (tx.event === 'AggregatorAdapterUpgraded') {
      return lc(tx.emitter) === lc(diamond) ? "an adapter's migration onto the Diamond's current adapter template (the template's own publication is judged on its own)" : null;
    }
    if (tx.event !== 'Upgraded' || !tx.implementation || lc(tx.emitter) === lc(diamond)) return null;
    const receipt = await client.getTransactionReceipt({ hash: tx.hash });
    const pulls = parseEventLogs({ abi: ADAPTER_MIGRATED, logs: receipt.logs, strict: false }) as unknown as {
      address: Address;
      args: { adapter?: Address };
    }[];
    if (!pulls.some((e) => lc(e.address) === lc(diamond) && lc(e.args.adapter ?? '') === lc(tx.emitter))) return null;
    const template = await orZero(() => readDiamond<Address>('aggregatorAdapterTemplate', [], tx.block));
    if (template === ZERO || lc(template) !== lc(tx.implementation)) return null;
    return `the adapter's migration onto the Diamond's adapter template ${template}`;
  }

  async function ownerStep(hash: Hex, target: Address, before: bigint, implementation?: Address): Promise<string | null> {
    // The owner's call must be the change itself: a call to the changed
    // contract, or, for a proxy upgrade, a call to the Diamond whose data
    // names the new implementation. Another owner call that only shares the
    // transaction explains nothing (an open Timelock executor can bundle a
    // ready, unrelated operation beside a change it did not make).
    const isChange = (to: string | null | undefined, data: string | null | undefined) => ownerCallIsChange({ emitter: target, implementation }, diamond, to, data);
    if (opts.timelock) {
      const receipt = await client.getTransactionReceipt({ hash });
      const executed = parseEventLogs({ abi: CALL_EXECUTED, logs: receipt.logs, strict: false }) as unknown as { address: Address; args: { target?: Address; data?: Hex } }[];
      for (const e of executed) {
        if (lc(e.address) !== lc(opts.timelock)) continue;
        const t = e.args.target ? lc(e.args.target) : '';
        if (isChange(t, e.args.data)) return `the recorded Timelock executed the change's own call to ${e.args.target} (tx ${hash})`;
      }
    }
    const sent = await client.getTransaction({ hash });
    if (
      lc(sent.from) === lc(opts.admin) &&
      isChange(sent.to, sent.input) &&
      (await readDiamond<boolean>('hasRole', [DIAMOND_ROLES[0].id, opts.admin], before))
    ) {
      return `the recorded admin sent the change's own call before handover (tx ${hash})`;
    }
    return null;
  }

  /**
   * A beacon execution (current version or revoke) is explained by the
   * proposal it took: the one pending at `before`, found by its event at the
   * time it was opened (its executable time less the code delay), and judged
   * by `ownerStep`.
   */
  async function explainBeaconProposal(beacon: Address, before: bigint): Promise<Explanation> {
    const [kind, id, successorId, executableAt] = await readOn<readonly [number, bigint, bigint, bigint]>(client, beacon, VaultBeaconABI as readonly unknown[], 'pendingProposal', [], before);
    if (Number(kind) === 0) return { kind: 'unexplained', why: 'the beacon had no pending proposal before this execution' };
    const delay = await readOn<bigint>(client, beacon, VaultBeaconABI as readonly unknown[], 'MIN_CODE_DELAY', [], before);
    const openedAt = executableAt - delay;
    const first = await firstBlockAtOrAfter(openedAt, before);
    const last = first + PROPOSAL_WINDOW_BLOCKS < before ? first + PROPOSAL_WINDOW_BLOCKS : before;
    const logs = (await client.getLogs({ address: beacon, events: PROPOSAL_EVENTS, fromBlock: first, toBlock: last, strict: false } as never)) as unknown as {
      transactionHash: Hex;
      blockNumber: bigint;
      eventName: string;
      args: { id?: bigint; successorId?: bigint };
    }[];
    const wanted = Number(kind) === 1 ? 'CurrentVaultVersionProposed' : 'VaultRevokeProposed';
    const match = logs.filter((l) => l.eventName === wanted && l.args.id === id && (wanted === 'CurrentVaultVersionProposed' || l.args.successorId === successorId)).at(-1);
    if (!match) return { kind: 'unexplained', why: `the beacon's ${wanted} for version ${id} was not found where its timing puts it` };
    // The owner is judged when the proposal was made, not at the execution.
    const how = await ownerStep(match.transactionHash, beacon, match.blockNumber - 1n);
    if (how === null) return { kind: 'unexplained', why: `the beacon's proposal (tx ${match.transactionHash}) was not the recorded owner's step` };
    return { kind: 'explained', how: `executed after a proposal: ${how}` };
  }

  /** The first block at or after `ts` (unix seconds), at most `ceiling`. */
  async function firstBlockAtOrAfter(ts: bigint, ceiling: bigint): Promise<bigint> {
    let lo = 0n;
    let hi = ceiling;
    while (lo < hi) {
      const mid = (lo + hi) / 2n;
      const b = await client.getBlock({ blockNumber: mid });
      if (b.timestamp < ts) lo = mid + 1n;
      else hi = mid;
    }
    return lo;
  }

  return {
    chainId: opts.chainId,
    name: opts.name,
    diamond,
    watcher: account.address,

    async roles(): Promise<RoleCheck> {
      await sameNetwork(client);
      const held = await Promise.all(DIAMOND_ROLES.map((r) => readDiamond<boolean>('hasRole', [r.id, account.address])));
      const others: string[] = [];
      let watcher = false;
      DIAMOND_ROLES.forEach((r, i) => {
        if (!held[i]) return;
        if (r.name === 'WATCHER_ROLE') watcher = true;
        else others.push(r.name);
      });
      return { watcher, others };
    },

    async status(): Promise<PauseStatus> {
      const block = await client.getBlock({ blockTag: 'latest' });
      const at = block.number!;
      const [paused, until, available] = await Promise.all([
        readDiamond<boolean>('paused', [], at),
        readDiamond<bigint>('pausedUntil', [], at),
        readDiamond<bigint>('autoPauseAvailableAt', [], at),
      ]);
      return { block: at, chainTime: Number(block.timestamp), paused, pausedUntil: Number(until), availableAt: Number(available) };
    },

    async observeAssets(settings: AutoPauseSettings, block: bigint): Promise<Reading[]> {
      await sameNetwork(client);
      const out: Reading[] = [];
      const assets = await opts.pairAssets();
      // Signal 1: the guard's own status for each asset, never recomputed.
      const guard = await readDiamond<Address>('getPriceGuard', [], block);
      for (const a of assets) {
        const subject = lc(a);
        try {
          const [status] = await readOn<readonly [number, bigint, number]>(client, guard, PriceGuardABI as readonly unknown[], 'getAssetPriceStatus', [a], block);
          const s = Number(status);
          out.push({
            signal: 'price',
            subject,
            asset: a,
            holding: s === PRICE_DIVERGENT,
            figures: s === PRICE_DIVERGENT ? 'guard status distrusted' : `guard status ${s === 0 ? 'priced' : 'unavailable'}`,
            block,
          });
        } catch (err) {
          out.push({ signal: 'price', subject, why: msg(err) });
        }
      }
      // Signal 2: the withdrawal room left, as a share of capacity.
      for (const a of assets) {
        const subject = lc(a);
        try {
          const [capacity, roomNow] = await readDiamond<readonly [bigint, bigint, bigint]>('withdrawRoom', [a], block);
          out.push({
            signal: 'room',
            subject,
            asset: a,
            holding: roomBelowFloor(capacity, roomNow, settings.roomFloorBps),
            figures: `room ${roomNow} of ${capacity}, floor ${settings.roomFloorBps} bps`,
            block,
          });
        } catch (err) {
          out.push({ signal: 'room', subject, why: msg(err) });
        }
      }
      return out;
    },

    async checkCode(block: bigint): Promise<CodeCheck> {
      await sameNetwork(client);
      return compare(client, block);
    },

    async checkCodeSecond(): Promise<CodeCheck | null> {
      if (second === null) return null;
      await sameNetwork(second);
      return compare(second, await second.getBlockNumber());
    },

    async codeChanges(from: bigint, to: bigint): Promise<ChangeTx[]> {
      const beacon = await orZero(() => readDiamond<Address>('getVaultBeacon', [], to));
      const addresses = [diamond, ...(beacon === ZERO ? [] : [beacon]), ...(anchor?.proxies ?? [])];
      const out: ChangeTx[] = [];
      for (let start = from; start <= to; start += LOG_CHUNK) {
        const end = start + LOG_CHUNK - 1n < to ? start + LOG_CHUNK - 1n : to;
        const logs = await client.getLogs({ address: addresses, events: CHANGE_EVENTS, fromBlock: start, toBlock: end, strict: false } as never);
        for (const l of logs as unknown as { transactionHash: Hex; blockNumber: bigint; logIndex: number; address: Address; eventName: string; args?: { implementation?: Address } }[]) {
          const change: ChangeTx = { hash: l.transactionHash, block: l.blockNumber, emitter: l.address, event: l.eventName, logIndex: l.logIndex };
          if (l.eventName === 'Upgraded' && l.args?.implementation) change.implementation = l.args.implementation;
          out.push(change);
        }
      }
      return out;
    },

    async blockHash(block: bigint): Promise<string> {
      const b = await client.getBlock({ blockNumber: block });
      if (!b.hash) throw new Error(`block ${block} has no hash`);
      return b.hash;
    },

    async explainChange(tx: ChangeTx): Promise<Explanation> {
      const before = tx.block - 1n;
      // An adapter's own migration (the aggregator's call, or anyone's once a
      // version floor mandates it) can only move that adapter onto the
      // template the Diamond already names: the Diamond's code chooses the
      // target. So it is explained by the template, whose publication
      // (`AdapterImplementationUpgraded`) is judged as its own change.
      const pulled = await adapterMigration(tx);
      if (pulled !== null) return { kind: 'explained', how: pulled };
      // The change's own transaction carries the recorded owner's execution.
      const own = await ownerStep(tx.hash, tx.emitter, before, tx.implementation);
      if (own !== null) return { kind: 'explained', how: own };
      if (!BEACON_CHANGE_EVENTS.some((e) => e.name === tx.event)) {
        const sent = await client.getTransaction({ hash: tx.hash });
        return { kind: 'unexplained', why: `sent by ${sent.from}; no execution by the recorded Timelock, and not the recorded admin before handover` };
      }
      // The vault beacon moves its template only by an owner-only proposal and
      // a wait, after which anyone may execute; or by the guardian's emergency
      // revoke while the platform is paused, which may only name a registered
      // security successor. So the owner is judged at the proposal.
      const receipt = await client.getTransactionReceipt({ hash: tx.hash });
      const revokes = parseEventLogs({ abi: BEACON_CHANGE_EVENTS, logs: receipt.logs, strict: false }) as unknown as {
        address: Address;
        eventName: string;
        args: { successorId?: bigint; byGuardian?: boolean };
      }[];
      const guardianRevoke = revokes.find((e) => lc(e.address) === lc(tx.emitter) && e.eventName === 'VaultVersionRevoked' && e.args.byGuardian === true);
      if (guardianRevoke) {
        if ((guardianRevoke.args.successorId ?? 0n) !== 0n) {
          return { kind: 'explained', how: `the guardian's emergency revoke onto registered security version ${guardianRevoke.args.successorId}` };
        }
        return { kind: 'unexplained', why: 'a guardian revoke that names no successor' };
      }
      return explainBeaconProposal(tx.emitter, before);
    },

    async ownershipChanges(from: bigint, to: bigint): Promise<OwnershipChange[]> {
      const beacon = await orZero(() => readDiamond<Address>('getVaultBeacon', [], to));
      const addresses = [diamond, ...(beacon === ZERO ? [] : [beacon]), ...(anchor?.proxies ?? []), ...(opts.timelock ? [opts.timelock] : [])];
      const out: OwnershipChange[] = [];
      for (let start = from; start <= to; start += LOG_CHUNK) {
        const end = start + LOG_CHUNK - 1n < to ? start + LOG_CHUNK - 1n : to;
        const logs = await client.getLogs({ address: addresses, events: OWNERSHIP_EVENTS, fromBlock: start, toBlock: end, strict: false } as never);
        for (const l of logs as unknown as { transactionHash: Hex; blockNumber: bigint; address: Address; eventName: string; args: Record<string, unknown> }[]) {
          let detail: string;
          if (l.eventName === 'RoleGranted' || l.eventName === 'RoleRevoked') {
            const role = String(l.args.role ?? '');
            const named = OWNER_ROLES.find((r) => lc(r.id) === lc(role));
            if (!named) continue;
            detail = `${named.name} ${l.eventName === 'RoleGranted' ? 'granted to' : 'revoked from'} ${String(l.args.account)} by ${String(l.args.sender)}`;
          } else if (l.eventName === 'RoleAdminChanged') {
            detail = `admin of role ${String(l.args.role)} changed to ${String(l.args.newAdminRole)}`;
          } else {
            detail = `${l.eventName === 'OwnershipTransferStarted' ? 'transfer started' : 'owner changed'} from ${String(l.args.previousOwner)} to ${String(l.args.newOwner)}`;
          }
          out.push({ hash: l.transactionHash, block: l.blockNumber, emitter: l.address, event: l.eventName, detail });
        }
      }
      return out;
    },

    ledgerAssets: () => opts.ledgerAssets(),

    async vaultLedgers(vaults: Address[], assets: Address[], block: bigint): Promise<(LedgerFigures | LedgerUnread)[]> {
      const out: (LedgerFigures | LedgerUnread)[] = [];
      for (const vault of vaults) {
        for (const asset of assets) {
          try {
            const inner = encodeFunctionData({ abi: VAULT_LEDGER, functionName: 'figures', args: [asset, 0n] });
            const data = encodeFunctionData({ abi: VAULT_LEDGER_ENTRY, functionName: 'ledger', args: [inner] });
            const [res, balance] = await Promise.all([client.call({ to: vault, data, blockNumber: block }), balanceAt(asset, vault, block)]);
            if (!res.data) throw new Error('the vault returned no data');
            const raw = decodeFunctionResult({ abi: VAULT_LEDGER_ENTRY, functionName: 'ledger', data: res.data });
            const [, liened, held] = decodeFunctionResult({ abi: VAULT_LEDGER, functionName: 'figures', data: raw });
            out.push({ holder: vault, asset, liened, held, balance });
          } catch (err) {
            out.push({ holder: vault, asset, why: msg(err) });
          }
        }
      }
      return out;
    },

    async treasuryLedgers(assets: Address[], block: bigint) {
      const treasury = await readDiamond<Address>('getTreasury', [], block);
      if (lc(treasury) !== lc(diamond)) return { notApplicable: `the treasury is ${treasury}, not the Diamond` };
      const out: (LedgerFigures | LedgerUnread)[] = [];
      for (const asset of assets) {
        try {
          const [recorded, balance] = await Promise.all([readDiamond<bigint>('getTreasuryBalance', [asset], block), balanceAt(asset, diamond, block)]);
          out.push({ holder: diamond, asset, liened: recorded, held: 0n, balance });
        } catch (err) {
          out.push({ holder: diamond, asset, why: msg(err) });
        }
      }
      return out;
    },

    async autoPause(reason: string): Promise<SendOutcome> {
      await sameNetwork(client);
      try {
        await client.simulateContract({
          account,
          address: diamond,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'autoPause',
          args: [reason],
        } as never);
      } catch (err) {
        // Only the chain executing the call and answering no is a refusal;
        // anything else throws, and the next run tries again.
        if (!isRevertError(err)) throw err;
        return { kind: 'refused', reason: summarizeFailure(err) };
      }
      // The pause is a send like any other keeper send: it goes only while
      // the indexer's settled adoption is still the Diamond this run read
      // (the epoch fence, as `submissionQueue` checks before signing).
      try {
        await assertEpochsHold();
      } catch (err) {
        if (!(err instanceof EpochFenceRefusal)) throw err;
        return { kind: 'refused', reason: `the epoch fence refused the send (the indexer's settled Diamond is not this one, or could not be read): ${summarizeFailure(err)}` };
      }
      // Signed here, under the keeper's signing guard (#3543): the fee fields
      // are held to the chain's ceilings before the key signs, and the chain
      // id signed over is the configured one, never one an RPC reported. A
      // fee above the ceiling is a refusal like the chain's own, and the
      // next run tries again.
      const prepared = withGasLimitRule(
        {},
        await client.prepareTransactionRequest({
          account,
          to: diamond,
          data: encodeFunctionData({ abi: DIAMOND_ABI_VIEM, functionName: 'autoPause', args: [reason] } as never),
          chain: undefined,
        } as never),
      );
      let serialized: Hex;
      try {
        serialized = await signGuarded(opts.chainId, account, prepared as object);
      } catch (err) {
        if (!(err instanceof SigningRefused)) throw err;
        return { kind: 'refused', reason: `the signing guard held the pause: ${err.reason}` };
      }
      // The last check before the bytes leave: the run's lease must still
      // leave the broadcast margin, or the signed pause is discarded.
      try {
        await requireLeaseForBroadcast(opts.chainId);
      } catch (err) {
        if (!(err instanceof LeaseLapsedBeforeBroadcast)) throw err;
        return { kind: 'refused', reason: 'the run no longer holds its lease with the broadcast margin left; the signed pause was discarded' };
      }
      // A provider that does not answer hands the same signed pause to the
      // next one. The nonce above is the serving provider's own, with no wait
      // behind an earlier send: a pause must never queue.
      const hash = await broadcastPublic({
        client,
        chainId: opts.chainId,
        address: account.address,
        serialized,
        guard: async () => {
          await assertEpochsHold();
          await requireLeaseForBroadcast(opts.chainId);
        },
      });
      // Sent: whatever the receipt wait says, the hash is recorded, so a
      // failed wait never hides a transaction already on its way.
      try {
        const r = await client.waitForTransactionReceipt({ hash, timeout: 90_000 });
        return { kind: 'sent', hash, status: r.status };
      } catch {
        return { kind: 'sent', hash, status: 'pending' };
      }
    },
  };
}
