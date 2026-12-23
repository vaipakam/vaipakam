/**
 * The chain side of the check (#4430): every read is an `eth_call` against
 * the Diamond (or the position token contract) at the pinned block, through
 * the checker's own node. Calldata and results are encoded and decoded from
 * the compiled Diamond ABI (`@vaipakam/contracts`), never by hand.
 */
import { decodeFunctionResult, encodeFunctionData, parseAbi, type Abi, type Hex } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { RpcFailure, hex, reverted, type Rpc } from '@vaipakam/lib/nodeRpc';
import type { ChainFunded, ChainLoan, ChainReader, ChainSlot, ReceiptLog } from './types';

const ERC721 = parseAbi(['function ownerOf(uint256 tokenId) view returns (address)']);

/** Page size for the paginated views, and the most ids or rows one run reads. */
export const PAGE = 500n;
export const MAX_ROWS = 5000n;

/** A hex value from the node, of a set number of digits when one is given. */
const isHex = (v: unknown, digits?: number): boolean => typeof v === 'string' && /^0x[0-9a-f]*$/i.test(v) && (digits === undefined || v.length === digits + 2);
/** A number from the node, or a failure: nothing else it sent is read as one. */
function quantity(v: unknown, read = 'eth_getBlockByNumber'): bigint {
  if (!isHex(v) || (v as string).length < 3) throw new RpcFailure(read, 'bad-answer');
  return BigInt(v as string);
}

export interface ChainReaderConfig {
  diamond: string;
  positionNft: string;
}

export function chainReader(rpc: Rpc, cfg: ChainReaderConfig): ChainReader {
  async function call(block: bigint, to: string, abi: Abi, functionName: string, args: readonly unknown[]): Promise<unknown> {
    const data = encodeFunctionData({ abi, functionName, args } as never);
    let out: Hex;
    try {
      out = await rpc.call<Hex>('eth_call', [{ to, data }, hex(block)]);
    } catch (e) {
      // Name the read, keep the kind: a pruned block or a revert must still be
      // recognised by the caller.
      if (e instanceof RpcFailure) throw e.within(functionName);
      throw e;
    }
    try {
      return decodeFunctionResult({ abi, functionName, data: out } as never);
    } catch {
      // The contract answered in a shape this build does not compile: it runs
      // other code (an older or newer Diamond). Not a difference in the index.
      throw new RpcFailure(functionName, 'bad-answer', { detail: "the answer does not decode with this build's ABI (the contract runs other code)" });
    }
  }
  const d = (block: bigint, fn: string, args: readonly unknown[] = []) => call(block, cfg.diamond, DIAMOND_ABI_VIEM, fn, args);

  async function paged(block: bigint, countFn: string, pageFn: string): Promise<bigint[] | 'too-many'> {
    const count = (await d(block, countFn)) as bigint;
    if (count > MAX_ROWS) return 'too-many';
    const ids: bigint[] = [];
    for (let off = 0n; off < count; off += PAGE) {
      ids.push(...((await d(block, pageFn, [off, PAGE])) as readonly bigint[]));
    }
    return ids;
  }

  return {
    async latest() {
      const b = await rpc.call<{ number: string; timestamp: string }>('eth_getBlockByNumber', ['latest', false]);
      return { number: quantity(b?.number), timestamp: quantity(b?.timestamp) };
    },
    async blockTimestamp(block) {
      const b = await rpc.call<{ timestamp: string } | null>('eth_getBlockByNumber', [hex(block), false]);
      if (!b) throw new RpcFailure('eth_getBlockByNumber', 'state-gone');
      return quantity(b.timestamp);
    },
    activeLoanIds: (block) => paged(block, 'getActiveLoansCount', 'getActiveLoansPaginated'),
    activeOfferIds: (block) => paged(block, 'getActiveOffersCount', 'getActiveOffersPaginated'),
    async loan(block, id) {
      const l = (await d(block, 'getLoanDetails', [id])) as Record<string, unknown>;
      // The view does not revert for a loan that does not exist: it answers an
      // all-zero record, whose status reads as Active. Only the record's own
      // id tells the two apart, so it is judged here, never replaced by the
      // id that was asked for.
      const own = l.id as bigint;
      if (own === 0n) return null;
      if (own !== id) throw new RpcFailure('getLoanDetails', 'bad-answer', { detail: `asked for loan ${id}, answered with loan ${own}` });
      return {
        id: own,
        status: Number(l.status),
        principal: l.principal as bigint,
        lenderTokenId: l.lenderTokenId as bigint,
        borrowerTokenId: l.borrowerTokenId as bigint,
        principalAsset: String(l.principalAsset),
        collateralAsset: String(l.collateralAsset),
        assetType: Number(l.assetType),
        collateralAssetType: Number(l.collateralAssetType),
      } satisfies ChainLoan;
    },
    async ownerOf(block, tokenId) {
      try {
        return String(await call(block, cfg.positionNft, ERC721, 'ownerOf', [tokenId]));
      } catch (e) {
        // A burned or never-minted token reverts; any other failure is the node's.
        if (reverted(e)) return null;
        throw e;
      }
    },
    async graceEnd(block, id) {
      const r = (await d(block, 'getLoanDeadlines', [id])) as readonly bigint[];
      return r[3] as bigint;
    },
    async periodicDue(block, id) {
      // A loan with no periodic cadence answers all zeros with canSettleNow
      // false; it does not revert. So a revert here (a Diamond without the
      // preview, say) is a read that failed, and the overdue part reports it
      // as not checked instead of counting it as nothing due.
      const r = (await d(block, 'previewPeriodicSettle', [id])) as readonly unknown[];
      return r[6] === true ? { graceEndsAt: r[2] as bigint } : null;
    },
    async userVault(block, account) {
      const v = String(await d(block, 'getUserVaultAddress', [account])).toLowerCase();
      return /^0x0{40}$/.test(v) ? null : v;
    },
    async checkpoint(block, asset, hour) {
      return (await d(block, 'getHourlyPriceCheckpoint', [asset, hour])) as bigint;
    },
    async priceReads(block, asset) {
      try {
        const r = (await d(block, 'getAssetPrice', [asset])) as readonly bigint[];
        return (r[0] ?? 0n) > 0n;
      } catch (e) {
        if (reverted(e)) return false;
        throw e;
      }
    },
    async fundedBalances(block) {
      const out: ChainFunded[] = [];
      for (let off = 0n; ; off += PAGE) {
        const [rows, total] = (await d(block, 'getFundedBalances', [off, PAGE])) as [readonly Record<string, unknown>[], bigint];
        if (total > MAX_ROWS) return 'too-many';
        for (const r of rows) {
          out.push({
            owner: String(r.owner),
            lendingAsset: String(r.lendingAsset),
            balance: r.balance as bigint,
            activeSlots: Number(r.activeSlots),
          });
        }
        if (off + PAGE >= total || rows.length === 0) return out;
      }
    },
    async ownerAssetSlots(block, owner, lendingAsset) {
      const rows = (await d(block, 'getOwnerAssetSlots', [owner, lendingAsset])) as readonly Record<string, unknown>[];
      return rows.map(
        (r): ChainSlot => ({
          owner: String(r.owner),
          lendingAsset: String(r.lendingAsset),
          collateralAsset: String(r.collateralAsset),
          slot: Number(r.slot),
          maxExposure: r.maxExposure as bigint,
          minRateBps: Number(r.minRateBps),
          maxDurationDays: Number(r.maxDurationDays),
          minFillAmount: r.minFillAmount as bigint,
          livePrincipal: r.livePrincipal as bigint,
          lendUntil: Number(r.lendUntil),
        }),
      );
    },
    async receiptLog(txHash, logIndex) {
      const r = await rpc.call<{ logs: { address: string; topics: string[]; data: string; blockNumber: string; logIndex: string }[] } | null>(
        'eth_getTransactionReceipt',
        [txHash],
      );
      if (!r) return 'no-receipt';
      const l = r.logs.find((x) => Number.parseInt(x.logIndex, 16) === logIndex);
      if (!l) return null;
      if (!isHex(l.address, 40) || !Array.isArray(l.topics) || !l.topics.every((t) => isHex(t, 64)) || !isHex(l.data)) {
        throw new RpcFailure('eth_getTransactionReceipt', 'bad-answer');
      }
      return {
        address: l.address,
        topics: l.topics,
        data: l.data,
        blockNumber: quantity(l.blockNumber, 'eth_getTransactionReceipt'),
        logIndex,
      } satisfies ReceiptLog;
    },
  };
}
