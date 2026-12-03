/**
 * #4203 — following an operation the passkey account signed, by its hash.
 *
 * The send returns the operation's hash, not a chain transaction: a relay or
 * any ordinary wallet puts it on chain inside a transaction of its own. So
 * the step is followed the same way whoever sends it: the EntryPoint's
 * `UserOperationEvent` for that hash and this account, read from the chain's
 * logs. Its transaction is the chain hash the step ran under, and its
 * `success` field says whether the account's call ran (an operation can be
 * included while its call failed, which changed nothing).
 *
 * An operation carries a short validity window (C7). Once the chain's time is
 * past it and no event was found, no one can put it on chain any more: the
 * step ended without running.
 */
import { decodeEventLog, type Hex, type PublicClient } from 'viem';
import { ENTRY_POINT_ABI, PINNED } from './published';

type Address = `0x${string}`;

/** What a sent operation is followed with. */
export interface SentOperation {
  chainId: number;
  account: Address;
  /** Seconds; after this, the operation can no longer be included. */
  validUntil: number;
  /** The block the search starts from (the block before it was signed). */
  fromBlock: bigint;
}

const KEPT = 256;
const sent = new Map<string, SentOperation>();

/** Recorded by the send, before the hash is returned to the caller. */
export function recordSentOperation(hash: Hex, op: SentOperation): void {
  sent.delete(hash.toLowerCase());
  sent.set(hash.toLowerCase(), op);
  while (sent.size > KEPT) {
    const oldest = sent.keys().next().value;
    if (oldest === undefined) break;
    sent.delete(oldest);
  }
}

export function sentOperationOf(hash: Hex): SentOperation | undefined {
  return sent.get(hash.toLowerCase());
}

/** `keccak256("UserOperationEvent(bytes32,address,address,uint256,bool,uint256,uint256)")`. */
export const USER_OPERATION_EVENT = '0x49628fd1471006c1482da88028e9ce4dbb080b815c9b0344d39e5a8e6ec1419f';

/** Where an operation stands on chain. */
export type OperationStatus =
  | { kind: 'included'; transactionHash: Hex; success: boolean }
  | { kind: 'waiting' }
  | { kind: 'expired' };

type Reader = Pick<PublicClient, 'getLogs' | 'getBlock'>;

/** One read: the operation's event if it is on chain, else whether its
 *  window has closed. A window is read as closed only from a block whose time
 *  is past it, and only after a search that reached that block found nothing. */
export async function operationStatus(c: Reader, hash: Hex, op: SentOperation): Promise<OperationStatus> {
  const head = await c.getBlock();
  const logs = await c.getLogs({
    address: PINNED.entryPoint.address,
    event: ENTRY_POINT_ABI.find((e) => e.type === 'event' && e.name === 'UserOperationEvent') as never,
    args: { userOpHash: hash, sender: op.account } as never,
    fromBlock: op.fromBlock,
    toBlock: head.number,
  });
  for (const l of logs as { data: Hex; topics: [Hex, ...Hex[]]; transactionHash: Hex | null }[]) {
    const ev = decodeEventLog({ abi: ENTRY_POINT_ABI, data: l.data, topics: l.topics });
    if (ev.eventName !== 'UserOperationEvent' || l.transactionHash === null) continue;
    const args = ev.args as { userOpHash: Hex; sender: Address; success: boolean };
    if (args.userOpHash.toLowerCase() !== hash.toLowerCase() || args.sender.toLowerCase() !== op.account.toLowerCase()) continue;
    return { kind: 'included', transactionHash: l.transactionHash, success: args.success };
  }
  return Number(head.timestamp) > op.validUntil ? { kind: 'expired' } : { kind: 'waiting' };
}

/**
 * What the EntryPoint's log in a mined transaction says about operation `id`
 * of `account`: `ran`, `failed` (included, its call failed, nothing changed),
 * or null when the transaction carries no such log.
 */
export function operationExecution(
  logs: readonly { address: string; topics: readonly string[]; data: string }[],
  account: Address,
  id: Hex,
): 'ran' | 'failed' | null {
  for (const l of logs) {
    if (l.address.toLowerCase() !== PINNED.entryPoint.address.toLowerCase()) continue;
    if (l.topics[0]?.toLowerCase() !== USER_OPERATION_EVENT) continue;
    if (l.topics[1]?.toLowerCase() !== id.toLowerCase()) continue;
    if (`0x${(l.topics[2] ?? '').slice(26)}`.toLowerCase() !== account.toLowerCase()) continue;
    // data: nonce, success, actualGasCost, actualGasUsed.
    const success = l.data.length >= 2 + 64 * 2 ? BigInt(`0x${l.data.slice(2 + 64, 2 + 128)}`) : 0n;
    return success === 1n ? 'ran' : 'failed';
  }
  return null;
}
