/**
 * #4988 — an NFT a flow sets aside, as it stands before any prompt.
 *
 * An NFT comes into its owner's vault only by the owner's own send: nothing
 * is approved, and the protocol never moves it out of a wallet. A send may
 * name one commitment (an offer, or the acceptance of one) and so stands in
 * place of the signature for it. A token that already rests free in the
 * vault is committed by a signature, except on an account with protected
 * mode on, where only the send that brings an NFT from the wallet commits
 * it.
 *
 * So every flow first asks where the token is. This module reads that at
 * one block (who holds it, what is free in the wallet's own vault, the
 * account's protected mode) and names the one route it leaves.
 */
import type { Abi, PublicClient } from 'viem';
import { VaultDepositoryFacetABI } from '@vaipakam/contracts/abis';
import type { CopyAccess } from '../copy/useCopy';
import { readVault } from '../offers/reads';
import { protectionFrom, readProtectedAccountAnswer, type Protection } from '../protection/payout';
import { isContractAnswer } from '../reads/answer';
import { ASSET_TYPE, NFT_ABI } from './nft';

type Hex = `0x${string}`;
const DEPOSITORY = VaultDepositoryFacetABI as Abi;
const ZERO = /^0x0{40}$/i;

export type NftStandard = 'erc721' | 'erc1155';

/** One token and how many of it a flow sets aside (one for an ERC-721). */
export interface NftWanted {
  asset: Hex;
  standard: NftStandard;
  tokenId: bigint;
  quantity: bigint;
}

export interface NftStake extends NftWanted {
  account: Hex;
  /** False only for an ERC-721 id its collection says does not exist. */
  exists: boolean;
  /** How many the wallet itself holds (0 or 1 for an ERC-721). */
  inWallet: bigint;
  /** The wallet's own vault; null while it has none. */
  vault: Hex | null;
  /** How many rest in that vault free for the owner to use or withdraw. */
  inVault: bigint;
  /** The account's protected mode; null when it could not be read. */
  protection: Protection | null;
  blockNumber: bigint;
}

/** How many of the token `account` holds, and whether the token exists. */
async function readHeld(c: PublicClient, w: NftWanted, account: Hex, at: { blockNumber: bigint }): Promise<{ exists: boolean; inWallet: bigint }> {
  if (w.standard === 'erc1155') {
    return { exists: true, inWallet: (await c.readContract({ address: w.asset, abi: NFT_ABI, functionName: 'balanceOf', args: [account, w.tokenId], ...at })) as bigint };
  }
  try {
    const owner = (await c.readContract({ address: w.asset, abi: NFT_ABI, functionName: 'ownerOf', args: [w.tokenId], ...at })) as Hex;
    return { exists: true, inWallet: owner.toLowerCase() === account.toLowerCase() ? 1n : 0n };
  } catch (e) {
    // An ERC-721 reverts ownerOf for a token that does not exist; a read
    // that failed is not that answer and propagates.
    if (!isContractAnswer(e)) throw e;
    return { exists: false, inWallet: 0n };
  }
}

export async function readNftStake(c: PublicClient, diamond: Hex, account: Hex, w: NftWanted, blockNumber?: bigint): Promise<NftStake> {
  // A fresh head (cacheTime 0): a block number viem kept for a few seconds
  // would describe the token as it stood before a send that just mined.
  const block = blockNumber ?? (await c.getBlockNumber({ cacheTime: 0 }));
  const at = { blockNumber: block };
  const [held, vault, protection] = await Promise.all([
    readHeld(c, w, account, at),
    readVault(c, diamond, account, at),
    readProtectedAccountAnswer(c, diamond, account, block).then(protectionFrom, () => null),
  ]);
  const none = ZERO.test(vault);
  const inVault = none
    ? 0n
    : ((await c.readContract({ address: diamond, abi: DEPOSITORY, functionName: 'withdrawableNow', args: [account, ASSET_TYPE[w.standard], w.asset, w.tokenId], ...at })) as bigint);
  return { ...w, account, ...held, vault: none ? null : vault, inVault, protection, blockNumber: block };
}

/** The one way the stake can be set aside, or what stops it. */
export type NftRoute =
  /** The wallet sends it to its own vault, naming what it is for. */
  | { kind: 'send' }
  /** It rests in the vault already, and a signature sets it aside. */
  | { kind: 'in-vault' }
  | { kind: 'blocked'; why: NftBlock };

export type NftBlock =
  | 'no-token'
  | 'not-held'
  | 'units'
  /** It rests in the vault of an account with protected mode on, where only
   *  a send from the wallet sets an NFT aside. */
  | 'withdraw-first'
  /** It rests in the vault, and whether protected mode is on was not read. */
  | 'mode-unread'
  | 'locked'
  | 'retired';

export function nftRoute(s: NftStake): NftRoute {
  const blocked = (why: NftBlock): NftRoute => ({ kind: 'blocked', why });
  // Said before any send: a locked or replaced account opens nothing, and a
  // token sent for it would only come to rest in the vault.
  if (s.protection?.retired) return blocked('retired');
  if (s.protection?.enabled && s.protection.locked) return blocked('locked');
  if (!s.exists) return blocked('no-token');
  const vaultHas = s.inVault >= s.quantity;
  if (vaultHas && s.protection !== null && !s.protection.enabled) return { kind: 'in-vault' };
  // A send names its commitment whether or not protected mode is on, so the
  // wallet's own token needs no answer about the mode.
  if (s.inWallet >= s.quantity) return { kind: 'send' };
  if (vaultHas) return blocked(s.protection === null ? 'mode-unread' : 'withdraw-first');
  return blocked(s.standard === 'erc721' ? 'not-held' : 'units');
}

/** The route a plain deposit leaves: only what the wallet holds can be sent. */
export function depositRouteOf(s: NftStake): NftRoute {
  if (s.protection?.retired) return { kind: 'blocked', why: 'retired' };
  if (!s.exists) return { kind: 'blocked', why: 'no-token' };
  if (s.inWallet >= s.quantity) return { kind: 'send' };
  return { kind: 'blocked', why: s.standard === 'erc721' ? 'not-held' : 'units' };
}

/** The wallet prompts before the action itself: the vault's creation when
 *  the wallet has none and the send, or the one signature. */
export function nftPrompts(s: NftStake): number {
  const route = nftRoute(s);
  if (route.kind === 'send') return s.vault === null ? 2 : 1;
  return 1;
}

/** What the route and its prompts stand on, for the "what changed" of a
 *  re-check. A figure that moves without moving the route is not one. */
export function nftStakeKey(s: NftStake, routeOf: (s: NftStake) => NftRoute = nftRoute): string {
  const route = routeOf(s);
  return [route.kind, route.kind === 'blocked' ? route.why : '', s.vault === null].join(':');
}

/** Why the stake cannot be set aside, in words, or null when it can. */
export function nftBlockText(s: NftStake, copy: Pick<CopyAccess, 'text' | 'format'>): string | null {
  const route = nftRoute(s);
  return route.kind === 'blocked' ? blockWords(route.why, s, copy) : null;
}

export function blockWords(why: NftBlock, s: NftStake, copy: Pick<CopyAccess, 'text' | 'format'>): string {
  const id = String(s.tokenId);
  switch (why) {
    case 'no-token':
      return copy.format('nftSend.blockNoToken', { id });
    case 'not-held':
      return copy.format('nftSend.blockNotHeld', { id });
    case 'units':
      return copy.format('nftSend.blockUnits', { id, need: String(s.quantity), wallet: String(s.inWallet), vault: String(s.inVault) });
    case 'withdraw-first':
      return copy.format('nftSend.blockWithdrawFirst', { id });
    case 'mode-unread':
      return copy.format('nftSend.blockModeUnread', { id });
    case 'locked':
      return copy.text('nftSend.blockLocked');
    case 'retired':
      return copy.text('nftSend.blockRetired');
  }
}

/** The token as the pages name it: "NFT #7 of vRENT", or for several of one
 *  "3 of token #5 of vMULTI". */
export function nftName(w: Pick<NftWanted, 'standard' | 'tokenId' | 'quantity'>, asset: string, format: CopyAccess['format']): string {
  return w.standard === 'erc721' ? format('asset.nft', { asset, id: String(w.tokenId) }) : format('asset.nft1155', { asset, id: String(w.tokenId), amount: String(w.quantity) });
}

/** A test send the token or the vault refused, as the blocker states it. */
export function transferBlock(w: Pick<NftWanted, 'tokenId'>, t: { reason: string; blockNumber: bigint }, copy: Pick<CopyAccess, 'format'>): string {
  return copy.format('nftSend.blockTransfer', { id: String(w.tokenId), reason: t.reason, block: String(t.blockNumber) });
}

/** How the receipt says the token gets to the vault. */
export function nftRowText(s: NftStake, copy: Pick<CopyAccess, 'text'>): string {
  return copy.text(nftRoute(s).kind === 'in-vault' ? 'nftSend.rowInVault' : 'nftSend.row');
}

/** What the receipt says follows from sending it first: the vault made
 *  before it, and where it rests if the action after it stops. */
export function nftConsequences(s: NftStake, copy: Pick<CopyAccess, 'text'>): string[] {
  if (nftRoute(s).kind === 'in-vault') return [];
  return [...(s.vault === null ? [copy.text('nftSend.afterCreate')] : []), copy.text('nftSend.afterStop')];
}
