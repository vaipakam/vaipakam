/**
 * The auto-pause watcher's check of collateral sold to a buyer.
 *
 * Three steps sell a loan's collateral to the person who calls them: the
 * discounted liquidation, the last sale and the grace-period NFT sale. Each
 * takes the buyer's whole payment first and only then lets the collateral
 * leave the vault. The chain records both halves: `BuyerPaymentReceived` for
 * the payment, and one `VaultOutflow` of class `LiquidationBuyer` for every
 * asset that leaves. This module sets them beside each other: collateral that
 * left for a buyer with no payment for the same loan, earlier in the same
 * transaction, is what the operators must hear of.
 *
 * It alerts only. Whether it may also open a pause window is not decided.
 */
import type { Address, Hex } from 'viem';

/** Where one movement stands on chain, and the loan it belongs to. */
interface Placed {
  hash: Hex;
  block: bigint;
  logIndex: number;
  loanId: bigint;
  asset: Address;
  amount: bigint;
}

/** A buyer's payment, as it arrived in full at the Diamond. */
export interface BuyerPayment extends Placed {
  kind: 'payment';
  payer: Address;
}

/** Collateral that left a vault for a buyer. `amount` is what arrived. */
export interface BuyerCollateral extends Placed {
  kind: 'collateral';
  tokenId: bigint;
  vault: Address;
  to: Address;
}

export type BuyerMovement = BuyerPayment | BuyerCollateral;

/** One purchase: a loan's collateral that left for a buyer in one transaction, and what paid for it first. */
export interface Purchase {
  hash: Hex;
  block: bigint;
  loanId: bigint;
  collateral: BuyerCollateral[];
  /** The part of the collateral with no payment before it; one of nothing is none. Empty when all of it was paid for. */
  unpaid: BuyerCollateral[];
  payments: BuyerPayment[];
}

/**
 * The purchases among the movements read. A payment covers every asset of its
 * loan that leaves AFTER it in the same transaction (one payment can buy
 * several assets), and nothing that left before it. A payment with no
 * collateral is no purchase: the chain refuses nothing there that a holder
 * could lose by.
 */
export function purchases(moves: readonly BuyerMovement[]): Purchase[] {
  const groups = new Map<string, BuyerMovement[]>();
  for (const m of moves) {
    const key = `${m.hash.toLowerCase()}:${m.loanId}`;
    groups.set(key, [...(groups.get(key) ?? []), m]);
  }
  const out: Purchase[] = [];
  for (const group of groups.values()) {
    const collateral = group.filter((m): m is BuyerCollateral => m.kind === 'collateral');
    if (collateral.length === 0) continue;
    const payments = group.filter((m): m is BuyerPayment => m.kind === 'payment');
    out.push({
      hash: group[0].hash,
      block: group[0].block,
      loanId: group[0].loanId,
      collateral,
      unpaid: collateral.filter((c) => !payments.some((p) => p.amount > 0n && p.logIndex < c.logIndex)),
      payments,
    });
  }
  return out;
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** An amount in the token's smallest units, or the NFT's id beside it. */
const amountOf = (c: BuyerCollateral) => (c.tokenId === 0n ? `${c.amount}` : `${c.amount} of token ${c.tokenId}`);

/** One line per collateral asset: what went to buyers, and the payments received for it. */
export function buyerLines(list: readonly Purchase[]): string[] {
  const byAsset = new Map<string, { moved: BuyerCollateral[]; payments: Map<string, bigint>; unpaid: number }>();
  for (const p of list) {
    for (const asset of new Set(p.collateral.map((c) => c.asset.toLowerCase()))) {
      const line = byAsset.get(asset) ?? { moved: [], payments: new Map<string, bigint>(), unpaid: 0 };
      line.moved.push(...p.collateral.filter((c) => c.asset.toLowerCase() === asset));
      line.unpaid += p.unpaid.filter((c) => c.asset.toLowerCase() === asset).length;
      for (const pay of p.payments) {
        const paidIn = pay.asset.toLowerCase();
        line.payments.set(paidIn, (line.payments.get(paidIn) ?? 0n) + pay.amount);
      }
      byAsset.set(asset, line);
    }
  }
  return [...byAsset].map(([asset, l]) => {
    const paid = [...l.payments].map(([a, n]) => `${n} of ${a}`).join(', ');
    return `collateral ${asset}: ${l.moved.map(amountOf).join(' + ')} to buyers in ${plural(l.moved.length, 'movement')}; received for the loans it came from: ${paid || 'nothing'}${l.unpaid > 0 ? `; ${plural(l.unpaid, 'movement')} WITHOUT a payment before it` : ''}`;
  });
}

/** What the operators are told of a purchase whose collateral left unpaid. */
export function unpaidNotice(network: string, p: Purchase): string {
  const left = p.unpaid.map((c) => `${amountOf(c)} of ${c.asset} from vault ${c.vault} to ${c.to}`).join('; ');
  const paid = p.payments.length === 0
    ? 'No payment for the loan was recorded in that transaction.'
    : `A payment for the loan was recorded only after it: ${p.payments.map((x) => `${x.amount} of ${x.asset} from ${x.payer}`).join('; ')}.`;
  return `COLLATERAL WITHOUT PAYMENT on ${network}: loan ${p.loanId}'s collateral left for a buyer at block ${p.block} with no payment before it: ${left} (tx ${p.hash}). ${paid} Check the transaction at once. This check alerts only; the Pauser Safe can pause by hand.`;
}
