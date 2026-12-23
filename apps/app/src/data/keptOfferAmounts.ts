/**
 * #3744 — offer amounts kept for the holder of an offer's position token.
 *
 * An open offer belongs to whoever holds its position token. When a step
 * someone else triggered returns part of the offer's money or collateral and
 * that holder cannot be paid right then, the contract keeps the amount in the
 * offer creator's vault, set apart for the token. `collectOfferRefund` moves
 * it into the token holder's own vault, as free balance.
 *
 * - DISCOVERY: the indexer lists what is kept per holder. The connected
 *   wallet asks for itself and for each account it manages (an account that
 *   was moved to it), because the contract takes the call from the holder's
 *   manager.
 * - TRUTH: each line is read from the chain: the amount
 *   (`getOfferRefundHeld`), the token's holder of record (`holderOf`, which
 *   answers for a retired token too) and a simulation of the collection,
 *   which is the authority on whether it would go through now.
 *
 * Nothing here is a confident partial answer: a list that could not be read
 * is `null`, a line that could not be read is counted as unread, and a list
 * cut short says so.
 */
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import type { Address, PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { useActiveChain } from '../chain/useActiveChain';
import { signalAware } from '../chain/railHealth';
import { POSITION_NFT_ABI, positionNftForDiamond } from '../contracts/positionNft';
import { submitErrorText } from '../lib/errors';
import { fetchKeptOfferAmounts, type IndexedKeptAmount } from './indexer';
import { isRevert } from './liveLoanRow';
import { useRetiredAccountsOf } from './protectedAccount';

const REFRESH_MS = 60_000;

/** Whether the collection would go through now, from its simulation. */
export type CollectVerdict =
  | { kind: 'ready' }
  /** The protocol would refuse it, for the reason given. */
  | { kind: 'refused'; reason: string }
  /** The indexer does not know the asset's kind, which the call needs. */
  | { kind: 'kind-unknown' }
  /** The check itself failed. */
  | { kind: 'unknown' };

export interface KeptOfferAmount {
  positionTokenId: bigint;
  offerId: number;
  assetKind: 0 | 1 | 2 | null;
  asset: Address;
  tokenId: bigint;
  /** The contract's own figure, in base units (a count for an NFT). */
  amount: bigint;
  /** The token's holder, whose vault a collection pays. */
  holder: Address;
  collect: CollectVerdict;
}

export interface KeptOfferAmounts {
  rows: KeptOfferAmount[];
  /** How many listed lines could not be read from the chain. */
  unread: number;
  /** The indexer cut a list short: there may be more. */
  truncated: boolean;
}

export interface KeptCtx {
  client: PublicClient;
  diamond: Address;
  /** The connected wallet, which would send the collection. */
  wallet: Address;
}

type Line = Pick<KeptOfferAmount, 'positionTokenId' | 'assetKind' | 'asset' | 'tokenId'>;

/** The arguments `collectOfferRefund` takes for a line. */
export function collectArgs(line: Line & { assetKind: 0 | 1 | 2 }) {
  return [line.positionTokenId, line.assetKind, line.asset, line.tokenId] as const;
}

/** Whether `ctx.wallet` could collect `line` now. */
export async function simulateCollect(ctx: KeptCtx, line: Line): Promise<CollectVerdict> {
  if (line.assetKind === null) return { kind: 'kind-unknown' };
  try {
    await ctx.client.simulateContract({
      account: ctx.wallet,
      address: ctx.diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'collectOfferRefund',
      args: collectArgs({ ...line, assetKind: line.assetKind }),
    });
    return { kind: 'ready' };
  } catch (err) {
    return isRevert(err) ? { kind: 'refused', reason: submitErrorText(err) } : { kind: 'unknown' };
  }
}

/** One listed line, read from the chain. `null` when nothing is kept any
 *  more, or the token has moved to another holder. Throws when a read fails. */
export async function readKeptAmount(
  ctx: KeptCtx,
  holder: Address,
  listed: IndexedKeptAmount,
): Promise<KeptOfferAmount | null> {
  const line: Line = {
    positionTokenId: BigInt(listed.positionTokenId),
    assetKind: listed.assetKind,
    asset: listed.asset as Address,
    tokenId: BigInt(listed.tokenId),
  };
  const nft = positionNftForDiamond(ctx.diamond).nft as Address;
  const [amount, holderNow] = await Promise.all([
    ctx.client.readContract({
      address: ctx.diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'getOfferRefundHeld',
      args: [line.positionTokenId, line.asset, line.tokenId],
    }) as Promise<bigint>,
    // `holderOf`, not the app's live-position read: a closed offer's token is
    // retired, and its holder still collects.
    ctx.client.readContract({
      address: nft,
      abi: POSITION_NFT_ABI,
      functionName: 'holderOf',
      args: [line.positionTokenId],
    }) as Promise<Address>,
  ]);
  if (amount === 0n || holderNow.toLowerCase() !== holder.toLowerCase()) return null;
  return { ...line, offerId: listed.offerId, amount, holder, collect: await simulateCollect(ctx, line) };
}

/** Everything kept for `holders`. `null` when a holder's list could not be
 *  read: what the others have would read as the whole of it. */
export async function readKeptAmounts(
  ctx: KeptCtx,
  chainId: number,
  holders: readonly Address[],
): Promise<KeptOfferAmounts | null> {
  const lists = await Promise.all(holders.map((h) => fetchKeptOfferAmounts(chainId, h)));
  const out: KeptOfferAmounts = { rows: [], unread: 0, truncated: false };
  for (const [i, list] of lists.entries()) {
    if (list === null) return null;
    out.truncated ||= list.truncated;
    const rows = await Promise.allSettled(list.kept.map((k) => readKeptAmount(ctx, holders[i], k)));
    for (const r of rows) {
      if (r.status === 'rejected') out.unread += 1;
      else if (r.value) out.rows.push(r.value);
    }
  }
  return out;
}

/** What is kept for the connected wallet and the accounts it manages.
 *  `null` = it could not be checked. */
export function useKeptOfferAmounts() {
  const { readChain, address } = useActiveChain();
  const client = usePublicClient({ chainId: readChain.chainId });
  const managed = useRetiredAccountsOf();
  // Off a supported network the managed accounts are not read at all, and no
  // step can be taken there: the wallet's own list stands alone.
  const accounts = managed.fetchStatus === 'idle' && managed.data === undefined && !managed.isError ? [] : managed.data;
  return useQuery({
    queryKey: ['keptOfferAmounts', readChain.chainId, address?.toLowerCase(), managed.isError, accounts?.join(',')],
    enabled: Boolean(address) && Boolean(client) && (accounts !== undefined || managed.isError),
    refetchInterval: signalAware(REFRESH_MS),
    queryFn: async (): Promise<KeptOfferAmounts | null> => {
      if (!address || !client || accounts === undefined) return null;
      return readKeptAmounts(
        { client: client as PublicClient, diamond: readChain.diamondAddress as Address, wallet: address as Address },
        readChain.chainId,
        [address as Address, ...accounts],
      );
    },
  });
}

/** Whether the card shows anything, so the Claims page never says "nothing
 *  to claim" above a kept amount or a check that could not be made. */
export function useKeptOfferAmountsListed(): boolean {
  const q = useKeptOfferAmounts();
  if (q.isError || q.data === null) return true;
  return Boolean(q.data && (q.data.rows.length > 0 || q.data.unread > 0 || q.data.truncated));
}
