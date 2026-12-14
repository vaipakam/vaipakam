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
  createWalletClient,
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
import { checkCode, parseAnchor, type ChangeTx, type CodeAnchor, type CodeCheck, type CodeReader, type Explanation } from '../src/autoPauseCode';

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
const CALL_EXECUTED = eventsNamed(VaipakamTimelockABI as readonly unknown[], ['CallExecuted']);
const CHANGE_EVENTS: AbiEvent[] = [...DIAMOND_CHANGE_EVENTS, ...BEACON_CHANGE_EVENTS, UPGRADED];

const msg = (err: unknown) => (err instanceof Error ? err.message.split('\n')[0] : String(err));
const lc = (a: string) => a.toLowerCase();

export interface AutoPauseChainOptions {
  chainId: number;
  name: string;
  rpc: string;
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
  const transport = http(opts.rpc, { timeout: 15_000, retryCount: 1 });
  const client = createPublicClient({ transport }) as PublicClient;
  const second = opts.secondRpc ? (createPublicClient({ transport: http(opts.secondRpc, { timeout: 15_000, retryCount: 1 }) }) as PublicClient) : null;
  const wallet = createWalletClient({ account, transport });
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
        for (const l of logs as unknown as { transactionHash: Hex; blockNumber: bigint; address: Address; eventName: string }[]) {
          out.push({ hash: l.transactionHash, block: l.blockNumber, emitter: l.address, event: l.eventName });
        }
      }
      return out;
    },

    async explainChange(tx: ChangeTx): Promise<Explanation> {
      // The Timelock's own execution of a call to the changed contract (or to
      // the Diamond, which drives the contracts it governs) in this transaction.
      if (opts.timelock) {
        const receipt = await client.getTransactionReceipt({ hash: tx.hash });
        const executed = parseEventLogs({ abi: CALL_EXECUTED, logs: receipt.logs, strict: false }) as unknown as { address: Address; args: { target?: Address } }[];
        for (const e of executed) {
          if (lc(e.address) !== lc(opts.timelock)) continue;
          const target = e.args.target ? lc(e.args.target) : '';
          if (target === lc(tx.emitter) || target === lc(diamond)) return { kind: 'explained', how: `the Timelock executed a call to ${e.args.target}` };
        }
      }
      const sent = await client.getTransaction({ hash: tx.hash });
      const before = tx.block - 1n;
      // Before handover, the recorded admin's own transaction, while it still
      // holds the Diamond's admin role.
      if (lc(sent.from) === lc(opts.admin) && (await readDiamond<boolean>('hasRole', [DIAMOND_ROLES[0].id, opts.admin], before))) {
        return { kind: 'explained', how: 'the recorded admin sent it before handover' };
      }
      // The vault beacon moves its template only by a proposal its owner
      // opened and a wait (or the guardian's emergency revoke while the
      // platform is paused); the execution itself may be sent by anyone.
      if (BEACON_CHANGE_EVENTS.some((e) => e.name === tx.event)) {
        const owner = await readOn<Address>(client, tx.emitter, VaultBeaconABI as readonly unknown[], 'owner', [], before);
        if (lc(owner) === lc(opts.admin) || (opts.timelock !== undefined && lc(owner) === lc(opts.timelock))) {
          return { kind: 'explained', how: `the beacon's own proposal, which only its owner (${owner}) opens` };
        }
        return { kind: 'unexplained', why: `the beacon's owner is ${owner}, not the recorded admin or Timelock` };
      }
      return { kind: 'unexplained', why: `sent by ${sent.from}; no execution by the recorded Timelock, and not the recorded admin before handover` };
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
      let request;
      try {
        ({ request } = await client.simulateContract({
          account,
          address: diamond,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'autoPause',
          args: [reason],
        } as never));
      } catch (err) {
        // Only the chain executing the call and answering no is a refusal;
        // anything else throws, and the next run tries again.
        if (!isRevertError(err)) throw err;
        return { kind: 'refused', reason: summarizeFailure(err) };
      }
      const hash = await wallet.writeContract(request as never);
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
