/**
 * A model chain and index for the checker's tests: one in-memory state both
 * fakes answer from, so a test changes one side and sees the difference.
 */
import { encodeAbiParameters, encodeEventTopics, type Abi, type Hex } from 'viem';
import { POSITION_NFT_INDEXED_EVENTS } from '@vaipakam/lib/positionNft';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { RpcFailure } from '@vaipakam/lib/nodeRpc';
import type { ChainFunded, ChainLoan, ChainReader, ChainSlot, IndexActivityRow, IndexApi, IndexChainHealth, IndexLendBook, IndexLoan, ReceiptLog } from '../src/types';

export const DIAMOND = '0x00000000000000000000000000000000000000d1';
export const POSITION_NFT = '0x00000000000000000000000000000000000000e1';
/** What the checker accepts as an emitter in these tests. */
export const EMITTERS = { diamond: DIAMOND, positionNft: POSITION_NFT, accountVault: null };
export const LENDER = '0x1111111111111111111111111111111111111111';
export const BORROWER = '0x2222222222222222222222222222222222222222';
export const USDC = '0x3333333333333333333333333333333333333333';
export const WETH = '0x4444444444444444444444444444444444444444';

export function chainLoan(id: number, over: Partial<ChainLoan> = {}): ChainLoan {
  return {
    id: BigInt(id),
    status: 0,
    principal: 1000n,
    lenderTokenId: BigInt(id * 2),
    borrowerTokenId: BigInt(id * 2 + 1),
    principalAsset: USDC,
    collateralAsset: WETH,
    assetType: 0,
    collateralAssetType: 0,
    ...over,
  };
}

export function indexLoan(l: ChainLoan, over: Partial<IndexLoan> = {}): IndexLoan {
  return {
    loanId: Number(l.id),
    status: 'active',
    principal: String(l.principal),
    lenderTokenId: String(l.lenderTokenId),
    borrowerTokenId: String(l.borrowerTokenId),
    lenderCurrentOwner: LENDER,
    borrowerCurrentOwner: BORROWER,
    ...over,
  };
}

/** A TermsAccepted log as a receipt carries it, and the activity row an honest index files for it. */
export function termsAcceptedLog(block: number, logIndex: number, txHash: string): { log: ReceiptLog; row: IndexActivityRow } {
  const hash = `0x${'ab'.repeat(32)}` as Hex;
  const topics = encodeEventTopics({ abi: DIAMOND_ABI_VIEM, eventName: 'TermsAccepted', args: { user: LENDER, version: 2 } } as never) as string[];
  const data = encodeAbiParameters([{ type: 'bytes32' }, { type: 'uint64' }], [hash, 1_700_000_000n]);
  return {
    log: { address: DIAMOND, topics, data, blockNumber: BigInt(block), logIndex },
    row: { blockNumber: block, logIndex, txHash, kind: 'TermsAccepted', args: { user: LENDER, version: 2, hash, timestamp: '1700000000' } },
  };
}

export interface Model {
  latest: bigint;
  /** The latest block's time; earlier blocks are `blockSeconds` apart. */
  timestamp: bigint;
  blockSeconds: bigint;
  /** Blocks the node no longer serves (below this). */
  servesFrom: bigint;
  loans: Map<number, ChainLoan>;
  activeLoanIds: number[];
  holders: Map<bigint, string>;
  offers: number[];
  graceEnd: Map<number, bigint>;
  periodic: Map<number, bigint>;
  checkpoints: Map<string, bigint>;
  pricesRead: Set<string>;
  funded: ChainFunded[];
  slots: ChainSlot[];
  receipts: Map<string, ReceiptLog[]>;
  /** Account -> the vault the factory records for it. */
  vaults: Map<string, string>;
  index: {
    health: IndexChainHealth[];
    active: IndexLoan[];
    byId: Map<number, IndexLoan>;
    offers: number[];
    activity: IndexActivityRow[];
    /** Rows the index still holds beyond the latest window (read by position only). */
    olderActivity?: IndexActivityRow[];
    lendBook: Map<string, IndexLendBook> | 'not-served';
  };
}

/** A chain with one open loan and one offer, and an index that agrees. */
export function agreeingModel(chainId = 84532): Model {
  const l = chainLoan(1);
  const { log, row } = termsAcceptedLog(90, 3, '0xaa');
  return {
    latest: 120n,
    timestamp: 1_800_000_000n,
    blockSeconds: 0n,
    servesFrom: 0n,
    loans: new Map([[1, l]]),
    activeLoanIds: [1],
    holders: new Map([
      [l.lenderTokenId, LENDER],
      [l.borrowerTokenId, BORROWER],
    ]),
    offers: [7],
    graceEnd: new Map([[1, 1_900_000_000n]]),
    periodic: new Map(),
    checkpoints: new Map(),
    pricesRead: new Set(),
    funded: [],
    slots: [],
    receipts: new Map([['0xaa', [log]]]),
    vaults: new Map(),
    index: {
      health: [{ chainId, lastBlock: 100, ageSeconds: 60 }],
      active: [indexLoan(l)],
      byId: new Map(),
      offers: [7],
      activity: [row],
      lendBook: new Map(),
    },
  };
}

function served(m: Model, block: bigint): void {
  if (block < m.servesFrom) throw new RpcFailure('eth_call', 'state-gone', { code: -32000 });
}

/** A position token Transfer as a receipt carries it, and the activity row an honest index files for it. */
export function positionTransferLog(block: number, logIndex: number, txHash: string): { log: ReceiptLog; row: IndexActivityRow } {
  const args = { from: LENDER, to: BORROWER, tokenId: 2n };
  const topics = encodeEventTopics({ abi: POSITION_NFT_INDEXED_EVENTS as Abi, eventName: 'Transfer', args } as never) as string[];
  return {
    log: { address: POSITION_NFT, topics, data: '0x', blockNumber: BigInt(block), logIndex },
    row: { blockNumber: block, logIndex, txHash, kind: 'Transfer', args: { ...args, tokenId: '2' } },
  };
}

export function fakeChain(m: Model): ChainReader {
  return {
    latest: async () => ({ number: m.latest, timestamp: m.timestamp }),
    blockTimestamp: async (b) => {
      served(m, b);
      return b >= m.latest ? m.timestamp : m.timestamp - (m.latest - b) * m.blockSeconds;
    },
    activeLoanIds: async (b) => {
      served(m, b);
      return m.activeLoanIds.map(BigInt);
    },
    activeOfferIds: async () => m.offers.map(BigInt),
    loan: async (_b, id) => m.loans.get(Number(id)) ?? null,
    ownerOf: async (_b, t) => m.holders.get(t) ?? null,
    graceEnd: async (_b, id) => m.graceEnd.get(Number(id)) ?? 0n,
    periodicDue: async (_b, id) => (m.periodic.has(Number(id)) ? { graceEndsAt: m.periodic.get(Number(id)) as bigint } : null),
    checkpoint: async (_b, a, h) => m.checkpoints.get(`${a.toLowerCase()}:${h}`) ?? 0n,
    priceReads: async (_b, a) => m.pricesRead.has(a.toLowerCase()),
    fundedBalances: async () => m.funded,
    ownerAssetSlots: async (_b, owner, asset) => m.slots.filter((s) => s.owner === owner && s.lendingAsset === asset),
    userVault: async (_b, account) => m.vaults.get(account.toLowerCase()) ?? null,
    receiptLog: async (tx, li) => {
      const logs = m.receipts.get(tx);
      if (!logs) return 'no-receipt';
      return logs.find((l) => l.logIndex === li) ?? null;
    },
  };
}

export function fakeIndex(m: Model): IndexApi {
  return {
    health: async () => m.index.health,
    activeLoans: async () => m.index.active,
    loan: async (_c, id) => m.index.byId.get(id) ?? m.index.active.find((l) => l.loanId === id) ?? null,
    activeOfferIds: async () => m.index.offers,
    activity: async (_c, max) => m.index.activity.slice(0, max),
    activityAt: async (_c, b, l) =>
      [...m.index.activity, ...(m.index.olderActivity ?? [])].find((r) => r.blockNumber === b && r.logIndex === l) ?? null,
    lendBook: async (_c, l, c) => {
      if (m.index.lendBook === 'not-served') return 'not-served';
      return m.index.lendBook.get(`${l}/${c}`) ?? { judgedAt: Number(m.timestamp), autoLend: { state: 'shown', activeSlots: 0, ranges: [] } };
    },
  };
}
