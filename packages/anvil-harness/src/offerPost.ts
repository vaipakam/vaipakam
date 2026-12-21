/**
 * Posting an offer under the vault commitment (#3379 B3 part 2).
 *
 * `createOffer` takes the creator's `VaultProof` as its last argument: the
 * creator signs an `OfferPost` in its own vault's EIP-712 domain ("Vaipakam
 * Vault", version "1", the vault as verifying contract), naming exactly what
 * the post sets aside, and the vault checks that signature before the post
 * may lien anything. This module is the harness's one copy of that step, so
 * every scenario posts the way a wallet does.
 *
 * The set-aside rule mirrors `LibOfferCreate.creatorStake` (and its script
 * copy, `contracts/script/lib/OfferPostCommit.stake`). A carry-over
 * refinance request is not covered; no harness scenario posts one.
 *
 * The typed fields are derived from the compiled `createOffer` ABI, never
 * typed by hand, so a struct change reaches the signature with the ABI.
 */
import fs from 'node:fs';
import type { Abi, Address, Hex, TransactionReceipt, TypedDataParameter } from 'viem';
import type { Party, ScenarioChain } from './scenarioChain';

/** The vault proof kind for an owner's EIP-712 signature (`PROOF_SIG`). */
export const PROOF_SIG = 1;

/** The `VaultProof` argument `createOffer` takes. */
export interface VaultProof {
  proof: number;
  nonce: bigint;
  deadline: bigint;
  sig: Hex;
}

/** The combined Diamond ABI, read the way `scenarioChain.ts` reads it. */
const DIAMOND_ABI = JSON.parse(fs.readFileSync(new URL('../../contracts/src/diamondAbi.json', import.meta.url), 'utf8')) as Abi;

const HEADER: readonly TypedDataParameter[] = [
  { name: 'nonce', type: 'uint256' },
  { name: 'deadline', type: 'uint256' },
  { name: 'setAsideAsset', type: 'address' },
  { name: 'setAsideTokenId', type: 'uint256' },
  { name: 'setAsideAmount', type: 'uint256' },
];

function offerFields(): TypedDataParameter[] {
  const fn = DIAMOND_ABI.find((i) => i.type === 'function' && i.name === 'createOffer');
  if (!fn || fn.type !== 'function') throw new Error('createOffer is missing from the Diamond ABI');
  const params = fn.inputs[0] as { components?: readonly { name: string; type: string }[] };
  if (!params.components) throw new Error('createOffer takes no offer struct');
  return params.components.map((c) => ({ name: c.name, type: c.type }));
}

/** `OfferPost` = the set-aside header, then every offer field in ABI order. */
export const OFFER_POST_TYPES = { OfferPost: [...HEADER, ...offerFields()] } as const;

/** The offer as `createOffer` takes it (field names as in the ABI). */
export type OfferParams = Record<string, unknown>;

/** What the post sets aside in the creator's vault. */
export function offerSetAside(p: OfferParams, rentalBufferBps: bigint): { asset: Address; tokenId: bigint; amount: bigint } {
  const n = (k: string) => BigInt(p[k] as bigint | number);
  const lender = Number(p.offerType) === 0;
  const erc20Loan = Number(p.assetType) === 0;
  if (lender) {
    if (erc20Loan) return { asset: p.lendingAsset as Address, tokenId: 0n, amount: n('amountMax') === 0n ? n('amount') : n('amountMax') };
    return { asset: p.lendingAsset as Address, tokenId: n('tokenId'), amount: Number(p.assetType) === 1 ? 1n : n('quantity') };
  }
  if (!erc20Loan) {
    const rent = n('amount') * n('durationDays');
    return { asset: p.prepayAsset as Address, tokenId: 0n, amount: rent + (rent * rentalBufferBps) / 10_000n };
  }
  if (Number(p.collateralAssetType) !== 0) {
    return { asset: p.collateralAsset as Address, tokenId: n('collateralTokenId'), amount: Number(p.collateralAssetType) === 1 ? 1n : n('collateralQuantity') };
  }
  return { asset: p.collateralAsset as Address, tokenId: 0n, amount: n('collateralAmountMax') === 0n ? n('collateralAmount') : n('collateralAmountMax') };
}

/** `who`'s vault, created first when it has none (the address is part of
 *  the signed domain, so it must be known before the post). */
export async function vaultOf(sc: ScenarioChain, who: Party): Promise<Address> {
  const account = sc.address(who);
  const known = await sc.read<Address>('getUserVaultAddress', [account]);
  if (!/^0x0{40}$/i.test(known)) return known;
  await sc.diamondWrite(who, 'getOrCreateUserVault', [account]);
  return sc.read<Address>('getUserVaultAddress', [account]);
}

/** The proof for `who` posting `p` with deadline `validUntil`. */
export async function offerPostProof(sc: ScenarioChain, who: Party, p: OfferParams, validUntil: bigint): Promise<VaultProof> {
  const vault = await vaultOf(sc, who);
  const needsBuffer = Number(p.offerType) !== 0 && Number(p.assetType) !== 0;
  const bufferBps = needsBuffer ? (await sc.read<readonly [bigint, bigint]>('getRiskConfig'))[1] : 0n;
  const setAside = offerSetAside(p, bufferBps);
  // A nonce no other post of this run uses.
  const nonce = BigInt(Date.now()) * 1_000_000n + BigInt(Math.floor(Math.random() * 1_000_000));
  const w = sc.wallet(who);
  const sig = await w.signTypedData({
    account: w.account!,
    domain: { name: 'Vaipakam Vault', version: '1', chainId: sc.chain.id, verifyingContract: vault },
    types: OFFER_POST_TYPES,
    primaryType: 'OfferPost',
    message: { nonce, deadline: validUntil, setAsideAsset: setAside.asset, setAsideTokenId: setAside.tokenId, setAsideAmount: setAside.amount, ...p } as never,
  });
  return { proof: PROOF_SIG, nonce, deadline: validUntil, sig };
}

/** `who` posts `p`, signed under the vault commitment. */
export async function createOfferSigned(sc: ScenarioChain, who: Party, p: OfferParams, validUntil: bigint): Promise<TransactionReceipt> {
  const proof = await offerPostProof(sc, who, p, validUntil);
  return sc.diamondWrite(who, 'createOffer', [p, validUntil, proof]);
}
