// apps/keeper/src/ownReceipt.ts
//
// #4320 — the one way the keeper waits for a transaction's receipt.
//
// viem's `waitForTransactionReceipt` follows a replacement: when the sent
// transaction is replaced at its nonce (sped up, or cancelled by a zero-value
// transfer, which is what a new lease holder sends to fill a nonce the old one
// left), it resolves with the REPLACEMENT's receipt, whose status is usually
// `success`. A pass reading only `status` would then record a step as landed
// that never ran. Here a receipt for any other hash is refused: the wait
// throws {@link TransactionReplaced}, which every caller already handles as a
// send whose outcome it does not know, never as a landed one.

import type { Hash, PublicClient, TransactionReceipt } from 'viem';

/** The sent transaction was replaced at its nonce; it did not run. */
export class TransactionReplaced extends Error {
  override readonly name = 'TransactionReplaced';
  constructor(
    readonly hash: Hash,
    readonly replacement: Hash,
  ) {
    super(`transaction ${hash} was replaced at its nonce by ${replacement}; it did not run`);
  }
}

type ReceiptClient = Pick<PublicClient, 'waitForTransactionReceipt'>;

/** Wait for `hash`'s own receipt; throws {@link TransactionReplaced} when
 *  the node reports a replacement's receipt instead. */
export async function ownReceipt(
  client: ReceiptClient,
  args: Parameters<PublicClient['waitForTransactionReceipt']>[0],
): Promise<TransactionReceipt> {
  const receipt = await client.waitForTransactionReceipt(args);
  if (receipt.transactionHash.toLowerCase() !== args.hash.toLowerCase()) {
    throw new TransactionReplaced(args.hash, receipt.transactionHash);
  }
  return receipt;
}
