/**
 * NFT-13 / OFF-02 — what the app reads about an NFT, from the token contract
 * itself (a chain read, RB-RAILS). Which standard a collection follows is
 * the contract's own answer (ERC-165), never assumed from a list; what moved
 * is read from a transaction's own logs. Where a token stands before a flow
 * sets it aside is `nftStake`. The approval entries here are for reading and
 * taking back approvals a wallet gave before: no flow asks for one.
 */
import { parseAbi, parseEventLogs, type Log, type PublicClient } from 'viem';
import { isContractAnswer } from '../reads/answer';

type Hex = `0x${string}`;

/** ERC-165 interface ids. */
const IFACE_721 = '0x80ac58cd';
const IFACE_1155 = '0xd9b67a26';
/** ERC-4907: the collection keeps its own record of a token's user. */
const IFACE_4907 = '0xad092b5c';

/** The protocol's `AssetType` positions. */
export const ASSET_TYPE = { erc20: 0, erc721: 1, erc1155: 2 } as const;

export type Standard = 'erc20' | 'erc721' | 'erc1155';

export const NFT_ABI = [
  { type: 'function', name: 'supportsInterface', stateMutability: 'view', inputs: [{ type: 'bytes4' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'ownerOf', stateMutability: 'view', inputs: [{ type: 'uint256' }], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'getApproved', stateMutability: 'view', inputs: [{ type: 'uint256' }], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'isApprovedForAll', stateMutability: 'view', inputs: [{ type: 'address' }, { type: 'address' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'approve', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [] },
  { type: 'function', name: 'name', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] },
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'setApprovalForAll', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'bool' }], outputs: [] },
] as const;

export { isContractAnswer };

async function supports(c: PublicClient, asset: Hex, iface: Hex): Promise<boolean> {
  try {
    return (await c.readContract({ address: asset, abi: NFT_ABI, functionName: 'supportsInterface', args: [iface] })) === true;
  } catch (e) {
    // A contract without ERC-165 (every plain ERC-20) does not claim either
    // NFT standard; that is an answer. A read that failed is not one, and
    // propagates, so the page says the standard is unknown instead of
    // treating the asset as a fungible token.
    if (isContractAnswer(e)) return false;
    throw e;
  }
}

/** The standard a collection claims: ERC-721, ERC-1155, or neither (read
 *  as a fungible token, whose own reads then say whether it is one). */
export async function readStandard(c: PublicClient, asset: Hex): Promise<Standard> {
  const [is721, is1155] = await Promise.all([supports(c, asset, IFACE_721), supports(c, asset, IFACE_1155)]);
  if (is721) return 'erc721';
  if (is1155) return 'erc1155';
  return 'erc20';
}

/** Whether a collection says it keeps its own record of a token's user
 *  (ERC-4907): the question the vault asks before it copies a renter there.
 *  A refusal is "no"; a read that failed is thrown. */
export function readKeepsUser(c: PublicClient, asset: Hex): Promise<boolean> {
  return supports(c, asset, IFACE_4907);
}

/** A token id as typed: whole digits only, any size the chain takes. */
export function parseTokenId(text: string): bigint | null {
  const t = text.trim();
  if (!/^\d+$/.test(t)) return null;
  const v = BigInt(t);
  return v < 2n ** 256n ? v : null;
}

const TRANSFER_721 = parseAbi(['event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)']);

/** Whether the transaction's own logs record `asset` moving token `tokenId`
 *  from `from` to `to`. ERC-20 and ERC-721 share the Transfer signature, so
 *  only a log whose token id is indexed (four topics) is read as one. */
export function tokenMoved(logs: readonly Log[], asset: Hex, tokenId: bigint, from: Hex, to: Hex): boolean {
  return logs.some((l) => {
    if (l.address.toLowerCase() !== asset.toLowerCase() || l.topics.length !== 4) return false;
    try {
      const [ev] = parseEventLogs({ abi: TRANSFER_721, logs: [l], strict: true });
      return ev !== undefined && ev.args.tokenId === tokenId && ev.args.from.toLowerCase() === from.toLowerCase() && ev.args.to.toLowerCase() === to.toLowerCase();
    } catch {
      return false;
    }
  });
}

/** The largest quantity the protocol's vault records for one ERC-1155 leg. */
export const MAX_1155_QUANTITY = 2n ** 128n - 1n;

/** A quantity as typed: whole digits, at least one, within the vault's range. */
export function parseQuantity(text: string): bigint | null {
  const t = text.trim();
  if (!/^\d+$/.test(t)) return null;
  const v = BigInt(t);
  return v >= 1n && v <= MAX_1155_QUANTITY ? v : null;
}

const TRANSFER_1155 = parseAbi([
  'event TransferSingle(address indexed operator, address indexed from, address indexed to, uint256 id, uint256 value)',
  'event TransferBatch(address indexed operator, address indexed from, address indexed to, uint256[] ids, uint256[] values)',
]);

/** How many of `asset`'s token `tokenId` the transaction's own logs record
 *  moving from `from` to `to`, single and batch transfers together. */
export function quantityMoved(logs: readonly Log[], asset: Hex, tokenId: bigint, from: Hex, to: Hex): bigint {
  let moved = 0n;
  for (const l of logs) {
    if (l.address.toLowerCase() !== asset.toLowerCase()) continue;
    let ev;
    try {
      [ev] = parseEventLogs({ abi: TRANSFER_1155, logs: [l], strict: true });
    } catch {
      continue;
    }
    if (ev === undefined || ev.args.from.toLowerCase() !== from.toLowerCase() || ev.args.to.toLowerCase() !== to.toLowerCase()) continue;
    if (ev.eventName === 'TransferSingle') {
      if (ev.args.id === tokenId) moved += ev.args.value;
    } else {
      ev.args.ids.forEach((id, i) => {
        if (id === tokenId) moved += ev.args.values[i] ?? 0n;
      });
    }
  }
  return moved;
}
