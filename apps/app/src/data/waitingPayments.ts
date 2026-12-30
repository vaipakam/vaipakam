/**
 * Payments to a loan's lender side that the lending token refused when they
 * were made, still set aside in their payer's vault.
 *
 * The chain keeps one record per payer (`getParkedHeldLeg(loanId, payer)`) and
 * says how many there are, but not who the payers are. The payers are looked
 * up in the indexer's activity (`HeldLegParked`), with the loan's borrower
 * always tried too, and every one is confirmed by the chain's own record. When
 * fewer are found than the chain counts, the difference is stated, never
 * dropped.
 */
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import { getAddress, isAddress, type PublicClient } from 'viem';
import { useActiveChain } from '../chain/useActiveChain';
import { fetchActivity } from './indexer';
import { readWaitingLeg, type WaitingLeg } from './claimParts';

const PAGE = 100;

export interface WaitingPayments {
  /** How many the chain counts. */
  count: number;
  /** The ones found, confirmed by the chain. */
  legs: WaitingLeg[];
}

/** The wallets the indexer says had a payment set aside on the loan. Empty
 *  when it could not answer: the count then says some were not found. */
async function payersFromActivity(chainId: number, loanId: number): Promise<string[]> {
  const page = await fetchActivity(chainId, { loanId, kinds: ['HeldLegParked'], limit: PAGE }).catch(() => null);
  if (!page) return [];
  const out: string[] = [];
  for (const e of page.events) {
    try {
      const args = typeof e.args === 'string' ? (JSON.parse(e.args) as Record<string, unknown>) : e.args;
      if (typeof args?.payer === 'string') out.push(args.payer);
    } catch {
      // An event that cannot be read names nobody.
    }
  }
  return out;
}

export async function readWaitingPayments(
  client: Pick<PublicClient, 'readContract'>,
  diamond: `0x${string}`,
  loanId: number,
  payers: () => Promise<string[]>,
): Promise<WaitingPayments | 'unconfirmed'> {
  const first = await readWaitingLeg(client, diamond, loanId);
  if (first === 'unconfirmed') return first;
  if (first.count === 0) return { count: 0, legs: [] };
  const known = [
    ...new Set((await payers()).filter((p) => isAddress(p, { strict: false })).map((p) => getAddress(p))),
  ];
  const reads = await Promise.all(known.map((payer) => readWaitingLeg(client, diamond, loanId, payer)));
  if (reads.some((r) => r === 'unconfirmed')) return 'unconfirmed';
  const legs = reads.flatMap((r) => (r !== 'unconfirmed' && r.leg ? [r.leg] : []));
  return { count: Math.max(first.count, legs.length), legs };
}

export function useWaitingPayments(loanId: number, borrower: string, enabled: boolean) {
  const { readChain } = useActiveChain();
  const client = usePublicClient({ chainId: readChain.chainId });
  return useQuery({
    queryKey: ['waitingPayments', readChain.chainId, loanId, borrower],
    enabled: enabled && Boolean(client) && loanId > 0,
    queryFn: () =>
      readWaitingPayments(client!, readChain.diamondAddress, loanId, async () => [
        borrower,
        ...(await payersFromActivity(readChain.chainId, loanId)),
      ]),
    // Asked again while one waits (anyone may release it) or was not read.
    refetchInterval: (q) => (q.state.data === 'unconfirmed' || (q.state.data?.count ?? 0) > 0 ? 30_000 : false),
  });
}
