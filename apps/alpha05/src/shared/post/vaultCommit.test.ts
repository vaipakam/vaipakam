import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { concat, decodeFunctionResult, encodeAbiParameters, encodeFunctionData, hashStruct, keccak256, parseAbi, toBytes, toHex, type AbiParameter } from 'viem';
import { describe, expect, it } from 'vitest';
import type { UndatedCreateOfferParams } from './postModel';
import { assumedProof, assumeSignedOverride, OFFER_POST_TYPES, offerPostHash, offerPostMessage, offerPostTypedData, offerSetAside, proveOfferPost, PROOF_SIG } from './vaultCommit';

type Hex = `0x${string}`;

/** The protocol's own statement of the commitment types (#3379). */
const SOURCE = readFileSync(resolve(__dirname, '../../../../../contracts/src/vault/LibVaultCommitmentTypes.sol'), 'utf8');

/** A Solidity string constant, its concatenated literals joined. */
function solidityString(name: string): string {
  const at = SOURCE.indexOf(`${name} =`);
  if (at < 0) throw new Error(`${name} is missing from LibVaultCommitmentTypes.sol`);
  const body = SOURCE.slice(at, SOURCE.indexOf(';', at));
  return [...body.matchAll(/"([^"]*)"/g)].map((m) => m[1]).join('');
}

/** The EIP-712 type string the app's field list stands for. */
function typeString(): string {
  return `OfferPost(${OFFER_POST_TYPES.OfferPost.map((f) => `${f.type} ${f.name}`).join(',')})`;
}

const TOKEN: Hex = '0x00000000000000000000000000000000000000aa';
const NFT: Hex = '0x00000000000000000000000000000000000000bb';
const COLLATERAL: Hex = '0x00000000000000000000000000000000000000cc';
const VAULT: Hex = '0x00000000000000000000000000000000000000dd';
const ME: Hex = '0x00000000000000000000000000000000000000ee';

/** An offer with every field zero, then `over` applied. */
function offer(over: Record<string, unknown> = {}): UndatedCreateOfferParams {
  const zero = (t: string): unknown => (t === 'address' ? '0x0000000000000000000000000000000000000000' : t === 'bool' ? false : /^u?int(8|16)$/.test(t) ? 0 : 0n);
  const base = Object.fromEntries(OFFER_POST_TYPES.OfferPost.slice(5).map((f) => [f.name, zero(f.type)]));
  return { ...base, ...over, dueBy: 0n } as unknown as UndatedCreateOfferParams;
}

describe('OfferPost type', () => {
  it('is the protocol’s OFFER_POST_TYPE, field for field', () => {
    expect(typeString()).toBe(solidityString('OFFER_POST_TYPE'));
  });

  it('hashes as the protocol does: keccak(typehash ‖ abi.encode(header, offer))', () => {
    const p = offer({ offerType: 0, lendingAsset: TOKEN, amount: 5n, amountMax: 9n, interestRateBps: 700n, durationDays: 30n, creatorRiskAndTermsConsent: true, linkMarginBps: -12 });
    const setAside = offerSetAside(p, 0n);
    const message = offerPostMessage(p, setAside, 42n, 1_900n);
    const ours = hashStruct({ data: message, primaryType: 'OfferPost', types: OFFER_POST_TYPES });
    const fields = OFFER_POST_TYPES.OfferPost as readonly AbiParameter[];
    const values = fields.map((f) => (message as Record<string, unknown>)[f.name!]);
    const theirs = keccak256(concat([keccak256(toBytes(solidityString('OFFER_POST_TYPE'))), encodeAbiParameters(fields, values)]));
    expect(ours).toBe(theirs);
    // What a send names is this same hash.
    expect(offerPostHash(p, setAside, 42n, 1_900n)).toBe(theirs);
  });

  it('is signed in the creator’s vault domain', () => {
    const typed = offerPostTypedData(84532, VAULT, offer(), offerSetAside(offer(), 0n), 1n, 2n);
    expect(typed.domain).toEqual({ name: 'Vaipakam Vault', version: '1', chainId: 84532, verifyingContract: VAULT });
    expect(typed.primaryType).toBe('OfferPost');
  });
});

describe('offerSetAside', () => {
  it('sets aside a lender’s largest ERC-20 amount, or the amount when there is no range', () => {
    expect(offerSetAside(offer({ lendingAsset: TOKEN, amount: 5n, amountMax: 9n }), 0n)).toEqual({ asset: TOKEN, tokenId: 0n, amount: 9n });
    expect(offerSetAside(offer({ lendingAsset: TOKEN, amount: 5n }), 0n)).toEqual({ asset: TOKEN, tokenId: 0n, amount: 5n });
  });

  it('sets aside a lent NFT: one ERC-721 token, or the ERC-1155 quantity', () => {
    expect(offerSetAside(offer({ lendingAsset: NFT, assetType: 1, tokenId: 7n }), 0n)).toEqual({ asset: NFT, tokenId: 7n, amount: 1n });
    expect(offerSetAside(offer({ lendingAsset: NFT, assetType: 2, tokenId: 7n, quantity: 3n }), 0n)).toEqual({ asset: NFT, tokenId: 7n, amount: 3n });
  });

  it('sets aside a rental request’s rent for the whole term plus the buffer', () => {
    const p = offer({ offerType: 1, assetType: 1, lendingAsset: NFT, prepayAsset: TOKEN, amount: 100n, durationDays: 10n });
    expect(offerSetAside(p, 500n)).toEqual({ asset: TOKEN, tokenId: 0n, amount: 1_050n });
  });

  it('sets aside a borrower’s collateral: the NFT, or the largest ERC-20 amount', () => {
    expect(offerSetAside(offer({ offerType: 1, collateralAsset: NFT, collateralAssetType: 1, collateralTokenId: 4n }), 0n)).toEqual({ asset: NFT, tokenId: 4n, amount: 1n });
    expect(offerSetAside(offer({ offerType: 1, collateralAsset: COLLATERAL, collateralAmount: 8n, collateralAmountMax: 11n }), 0n)).toEqual({ asset: COLLATERAL, tokenId: 0n, amount: 11n });
    expect(offerSetAside(offer({ offerType: 1, collateralAsset: COLLATERAL, collateralAmount: 8n }), 0n)).toEqual({ asset: COLLATERAL, tokenId: 0n, amount: 8n });
  });
});

/**
 * Runs the override's runtime code on one call's data, with only the six
 * opcodes it is allowed to use; any other opcode fails the test, so the
 * stub cannot grow behaviour this check does not model.
 */
function runStub(code: Hex, calldata: Hex): Hex {
  const c = toBytes(code);
  const data = toBytes(calldata);
  const stack: bigint[] = [];
  const memory = new Uint8Array(64);
  const word = (at: number) => {
    let v = 0n;
    for (let i = 0; i < 32; i++) v = (v << 8n) | BigInt(data[at + i] ?? 0);
    return v;
  };
  for (let pc = 0; pc < c.length; ) {
    const op = c[pc]!;
    if (op === 0x60) { stack.push(BigInt(c[pc + 1]!)); pc += 2; continue; }
    const a = stack.pop()!;
    if (op === 0x35) stack.push(word(Number(a)));
    else if (op === 0x1c) stack.push(stack.pop()! >> a);
    else if (op === 0x1b) stack.push((stack.pop()! << a) & ((1n << 256n) - 1n));
    else if (op === 0x52) { const v = stack.pop()!; for (let i = 0; i < 32; i++) memory[Number(a) + i] = Number((v >> BigInt(8 * (31 - i))) & 0xffn); }
    else if (op === 0xf3) { const len = Number(stack.pop()!); return toHex(memory.slice(Number(a), Number(a) + len)); }
    else throw new Error(`unexpected opcode 0x${op.toString(16)}`);
    pc += 1;
  }
  throw new Error('the stub did not return');
}

describe('the review’s assumed signature', () => {
  it('assumes the signer’s answer only for this wallet, with an empty proof', () => {
    expect(assumedProof(1_900n)).toEqual({ proof: PROOF_SIG, nonce: 0n, deadline: 1_900n, sig: '0x' });
    const [o] = assumeSignedOverride(ME);
    expect(o?.address).toBe(ME);
  });

  // The post reaches the creator's address for the signature and again when
  // it mints the creator's position token with `_safeMint`; each hook passes
  // only when its own selector comes back (Codex #4558 r1).
  it.each([
    ['isValidSignature', 'function isValidSignature(bytes32,bytes) returns (bytes4)', [`0x${'11'.repeat(32)}`, '0x'], '0x1626ba7e'],
    ['onERC721Received', 'function onERC721Received(address,address,uint256,bytes) returns (bytes4)', [ME, ME, 7n, '0x'], '0x150b7a02'],
    ['onERC1155Received', 'function onERC1155Received(address,address,uint256,uint256,bytes) returns (bytes4)', [ME, ME, 7n, 1n, '0x'], '0xf23a6e61'],
  ] as const)('answers %s with its own selector', (name, signature, args, selector) => {
    const [o] = assumeSignedOverride(ME);
    const abi = parseAbi([signature]);
    const out = runStub(o!.code as Hex, encodeFunctionData({ abi, functionName: name, args } as never));
    expect(out.length).toBe(2 + 64);
    expect(decodeFunctionResult({ abi, functionName: name, data: out } as never)).toBe(selector);
  });
});

describe('proveOfferPost', () => {
  const p = offer({ lendingAsset: TOKEN, amount: 5n });

  it('signs in the vault’s domain and returns the signature proof', async () => {
    let signed: ReturnType<typeof offerPostTypedData> | null = null;
    const said: string[] = [];
    const out = await proveOfferPost(
      { chainId: 1, readVault: async () => VAULT, say: () => said.push('sign'), sign: async (t) => ((signed = t), '0xbeef') },
      p,
      0n,
      1_900n,
    );
    expect(out.kind).toBe('proved');
    if (out.kind !== 'proved') return;
    expect(out.proof).toMatchObject({ proof: PROOF_SIG, deadline: 1_900n, sig: '0xbeef' });
    expect(signed!.domain.verifyingContract).toBe(VAULT);
    expect(signed!.message.nonce).toBe(out.proof.nonce);
    expect(signed!.message.setAsideAmount).toBe(5n);
    expect(said).toEqual(['sign']);
  });

  it('stops before any prompt when the vault cannot be read', async () => {
    const said: string[] = [];
    const out = await proveOfferPost({ chainId: 1, readVault: async () => Promise.reject(new Error('down')), say: () => said.push('sign'), sign: async () => '0x' }, p, 0n, 1n);
    expect(out.kind).toBe('no-vault');
    expect(said).toEqual([]);
  });

  it('reports a refused signature as not signed', async () => {
    const out = await proveOfferPost({ chainId: 1, readVault: async () => VAULT, say: () => {}, sign: async () => Promise.reject(new Error('rejected')) }, p, 0n, 1n);
    expect(out.kind).toBe('not-signed');
  });

  it('uses a fresh nonce each time', async () => {
    const io = { chainId: 1, readVault: async () => VAULT, say: () => {}, sign: async () => '0x' as Hex };
    const a = await proveOfferPost(io, p, 0n, 1n);
    const b = await proveOfferPost(io, p, 0n, 1n);
    if (a.kind !== 'proved' || b.kind !== 'proved') throw new Error('not proved');
    expect(a.proof.nonce).not.toBe(b.proof.nonce);
  });
});
