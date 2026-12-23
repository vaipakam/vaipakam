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
 * Anybody can post an offer in a token they made and pass its position token
 * on, so a line may name a token the holder has never heard of. Lines in
 * tokens the app lists come first, and one read asks the chain about a
 * bounded number of lines; the rest are counted and read on request. Each
 * request also goes further back in the indexer's list, with no last page, so
 * no number of lines puts an amount out of reach.
 *
 * Nothing here is a confident partial answer: a list that could not be read
 * is `null`, a line that could not be read is counted as unread, and lines
 * not read yet, or a list cut short, are stated.
 */
import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import type { Address, PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { useActiveChain } from '../chain/useActiveChain';
import { signalAware } from '../chain/railHealth';
import { POSITION_NFT_ABI, positionNftForDiamond } from '../contracts/positionNft';
import { protocolErrorText } from '../lib/errors';
import { isListedToken } from './assetTrust';
import { fetchKeptOfferAmounts, type IndexedKeptAmount, type KeptAmountsBlock } from './indexer';
import { isRevert } from './liveLoanRow';
import { useRetiredAccountsOf } from './protectedAccount';

const REFRESH_MS = 60_000;

/** How many lines one read asks the chain about, and how many more each
 *  request for more adds. */
export const KEPT_LINES_STEP = 25;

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
  /** The app lists this token. False = its name is only what its maker wrote. */
  listed: boolean;
  collect: CollectVerdict;
}

export interface KeptOfferAmounts {
  rows: KeptOfferAmount[];
  /** How many listed lines could not be read from the chain. */
  unread: number;
  /** Lines on the list that were not read from the chain yet. */
  notRead: number;
  /** The indexer's list goes on past what was fetched: asking for more goes
   *  further back. */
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
    return isRevert(err) ? { kind: 'refused', reason: protocolErrorText(err) } : { kind: 'unknown' };
  }
}

/** One listed line, read from the chain. `null` when nothing is kept any
 *  more, or the token has moved to another holder. Throws when a read fails. */
export async function readKeptAmount(
  ctx: KeptCtx,
  chainId: number,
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
  return {
    ...line,
    offerId: listed.offerId,
    amount,
    holder,
    listed: isListedToken(chainId, line.asset),
    collect: await simulateCollect(ctx, line),
  };
}

/** Keeps one older part of a holder's list once it has been read: `part` 0 is
 *  the newest part as it was when the reader first went further back. */
export type KeepPart = (
  holder: Address,
  part: number,
  load: () => Promise<KeptAmountsBlock | null>,
) => Promise<KeptAmountsBlock | null>;

/** One holder's list, `steps` parts back. The newest part is read fresh each
 *  time; the older ones are kept, so a refresh does not read them all again.
 *  A kept line that was collected since is dropped by its chain read, and one
 *  pushed out of the newest part is still in the kept copy of it. */
async function listFor(chainId: number, holder: Address, steps: number, keep: KeepPart) {
  const newest = await fetchKeptOfferAmounts(chainId, holder);
  if (newest === null || steps === 1) return newest;
  const kept = [...newest.kept];
  let next: string | null = null;
  for (let part = 0; part < steps; part += 1) {
    const from = next;
    const got = await keep(holder, part, async () => (part === 0 ? newest : fetchKeptOfferAmounts(chainId, holder, from)));
    // What was read stays shown; the rest is still there to ask for.
    if (got === null) return { kept, nextBefore: from ?? newest.nextBefore };
    kept.push(...got.kept);
    next = got.nextBefore;
    if (next === null) break;
  }
  return { kept, nextBefore: next };
}

const sameLine = (k: IndexedKeptAmount) => `${k.positionTokenId}|${k.asset}|${k.tokenId}`;

/** Everything kept for `holders`, as far back as `steps` goes. `null` when a holder's list could not be
 *  read: what the others have would read as the whole of it. */
export async function readKeptAmounts(
  ctx: KeptCtx,
  chainId: number,
  holders: readonly Address[],
  steps = 1,
  keep: KeepPart = (_holder, _part, load) => load(),
): Promise<KeptOfferAmounts | null> {
  const limit = steps * KEPT_LINES_STEP;
  const lists = await Promise.all(holders.map((h) => listFor(chainId, h, steps, keep)));
  const lines: { holder: Address; kept: IndexedKeptAmount; listed: boolean }[] = [];
  let truncated = false;
  for (const [i, list] of lists.entries()) {
    if (list === null) return null;
    truncated ||= list.nextBefore !== null;
    const seen = new Set<string>();
    for (const kept of list.kept) {
      if (seen.has(sameLine(kept))) continue;
      seen.add(sameLine(kept));
      lines.push({ holder: holders[i], kept, listed: isListedToken(chainId, kept.asset) });
    }
  }
  // Listed tokens first, each part in the list's own order, so no number of
  // other lines keeps one of them from being read.
  const ordered = [...lines.filter((l) => l.listed), ...lines.filter((l) => !l.listed)];
  const settled = await Promise.allSettled(
    ordered.slice(0, limit).map((l) => readKeptAmount(ctx, chainId, l.holder, l.kept)),
  );
  return {
    rows: settled.flatMap((r) => (r.status === 'fulfilled' && r.value ? [r.value] : [])),
    unread: settled.filter((r) => r.status === 'rejected').length,
    notRead: Math.max(0, ordered.length - limit),
    truncated,
  };
}

/**
 * The accounts to ask for beside the wallet, from the read of the accounts it
 * manages. `undefined` = not read yet. `null` = the last read failed: what an
 * earlier one found may lack an account moved to this wallet since, so it is
 * not used.
 */
export function managedToAsk(
  managed: Pick<ReturnType<typeof useRetiredAccountsOf>, 'data' | 'isError' | 'fetchStatus'>,
): readonly Address[] | null | undefined {
  if (managed.isError) return null;
  // Off a supported network the managed accounts are not read at all, and no
  // step can be taken there: the wallet's own list stands alone.
  if (managed.data === undefined && managed.fetchStatus === 'idle') return [];
  return managed.data;
}

/** What is kept for the connected wallet and the accounts it manages, as far
 *  back as `steps` goes. `null` = it could not be checked. */
export function useKeptOfferAmounts(steps = 1) {
  // The older parts read so far, for as long as the card is open: together
  // they are one unbroken list, so they are kept or dropped together.
  const [parts] = useState(() => new Map<string, KeptAmountsBlock>());
  const { readChain, address } = useActiveChain();
  const client = usePublicClient({ chainId: readChain.chainId });
  const managed = useRetiredAccountsOf();
  const accounts = managedToAsk(managed);
  return useQuery({
    queryKey: ['keptOfferAmounts', readChain.chainId, address?.toLowerCase(), accounts === null, accounts?.join(','), steps],
    enabled: Boolean(address) && Boolean(client) && accounts !== undefined,
    refetchInterval: signalAware(REFRESH_MS),
    // Asking for more lines keeps the ones shown; another wallet or network
    // starts a new card, which never shows them.
    placeholderData: steps > 1 ? keepPreviousData : undefined,
    queryFn: async (): Promise<KeptOfferAmounts | null> => {
      if (!address || !client || !accounts) {
        // Nothing else repeats a failed read of the managed accounts. Once it
        // works, the key above changes and the list is read.
        if (accounts === null) await managed.refetch();
        return null;
      }
      return readKeptAmounts(
        { client: client as PublicClient, diamond: readChain.diamondAddress as Address, wallet: address as Address },
        readChain.chainId,
        [address as Address, ...accounts],
        steps,
        async (holder, part, load) => {
          const key = `${readChain.chainId}|${holder.toLowerCase()}|${part}`;
          const had = parts.get(key);
          if (had) return had;
          const got = await load();
          if (got) parts.set(key, got);
          return got;
        },
      );
    },
  });
}

/** Whether the card shows anything, so the Claims page never says "nothing
 *  to claim" above a kept amount or a check that could not be made. */
export function useKeptOfferAmountsListed(): boolean {
  const q = useKeptOfferAmounts();
  if (q.isError || q.data === null) return true;
  return Boolean(q.data && (q.data.rows.length > 0 || q.data.unread > 0 || q.data.notRead > 0 || q.data.truncated));
}
