import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  concat,
  encodeAbiParameters,
  hashStruct,
  hashTypedData,
  keccak256,
  pad,
  toHex,
  type Address,
} from 'viem';
import {
  CREATE_OFFER_PARAMS_FIELDS,
  DRY_RUN_SIGNER_CODE,
  OFFER_POST_TYPES,
  PERMIT2,
  PROOF_PERMIT,
  PROOF_SEND,
  PROOF_SIG,
  TAKEOVER_POST_TYPES,
  commitmentHash,
  nftSendData,
  offerPostCommitment,
  offerStake,
  permitCanCarry,
  permitProofTypedData,
  predictVaultAddress,
  signatureProofTypedData,
  vaultProof,
  type CreateOfferParamsLike,
} from './offerPostCommitment';

/** The Solidity type strings, read from the contract source so a change on
 *  either side fails here rather than at the vault. */
const SOL = readFileSync(
  fileURLToPath(new URL('../../../contracts/src/vault/LibVaultCommitmentTypes.sol', import.meta.url)),
  'utf8',
);
function solString(name: string): string {
  const m = SOL.match(new RegExp(`string internal constant ${name} =([\\s\\S]*?);`));
  if (!m) throw new Error(`no ${name} in LibVaultCommitmentTypes.sol`);
  return [...m[1]!.matchAll(/"([^"]*)"/g)].map((x) => x[1]).join('');
}

/** The vault's Permit2 witness string for one kind: the header fields, then
 *  the kind's own list (`witnessOf` in LibVaultCommitmentTypes.sol). */
function witnessString(name: string, fields: string): string {
  return `${name} witness)${name}(${solString('HEADER_TEXT')}${fields})TokenPermissions(address token,uint256 amount)`;
}

function encodeType(primary: string, fields: readonly { name: string; type: string }[]): string {
  return `${primary}(${fields.map((f) => `${f.type} ${f.name}`).join(',')})`;
}

const VAULT = '0x1111111111111111111111111111111111111111' as Address;
const USDC = '0x2222222222222222222222222222222222222222' as Address;
const WETH = '0x3333333333333333333333333333333333333333' as Address;
const NFT = '0x4444444444444444444444444444444444444444' as Address;

function params(over: Partial<CreateOfferParamsLike> = {}): CreateOfferParamsLike {
  return {
    offerType: 0,
    lendingAsset: USDC,
    amount: 1_000n,
    interestRateBps: 500n,
    collateralAsset: WETH,
    collateralAmount: 2n,
    durationDays: 30n,
    assetType: 0,
    tokenId: 0n,
    quantity: 0n,
    creatorRiskAndTermsConsent: true,
    prepayAsset: '0x0000000000000000000000000000000000000000',
    collateralAssetType: 0,
    collateralTokenId: 0n,
    collateralQuantity: 0n,
    allowsPartialRepay: false,
    amountMax: 0n,
    interestRateBpsMax: 0n,
    collateralAmountMax: 0n,
    periodicInterestCadence: 0,
    expiresAt: 1_900_000_000n,
    fillMode: 0,
    allowsPrepayListing: false,
    allowsParallelSale: false,
    refinanceTargetLoanId: 0n,
    useFullTermInterest: false,
    lifecycleFlex: 0,
    integrator: '0x0000000000000000000000000000000000000000',
    linkKind: 0,
    linkMarginBps: -25,
    rateFarFromAverageAcknowledged: false,
    minLiquidationLtvBps: 0,
    maxLiqDiscountBps: 0,
    dueBy: 1_800_000_000n, // #4734: carried into the signed post
    ...over,
  } as CreateOfferParamsLike;
}

describe('type strings match the contract', () => {
  it('OfferPost and TakeoverPost', () => {
    expect(encodeType('OfferPost', OFFER_POST_TYPES.OfferPost)).toBe(solString('OFFER_POST_TYPE'));
    expect(encodeType('TakeoverPost', TAKEOVER_POST_TYPES.TakeoverPost)).toBe(solString('TAKEOVER_POST_TYPE'));
  });

  it('carries every CreateOfferParams field the contract counts', () => {
    const count = Number(SOL.match(/OFFER_FIELDS = (\d+);/)![1]);
    expect(CREATE_OFFER_PARAMS_FIELDS.length).toBe(count);
  });

  it('the Permit2 witness strings', () => {
    const tp = 'TokenPermissions(address token,uint256 amount)';
    expect(`OfferPost witness)${encodeType('OfferPost', OFFER_POST_TYPES.OfferPost)}${tp}`).toBe(
      witnessString('OfferPost', solString('OFFER_TEXT')),
    );
    expect(`TakeoverPost witness)${encodeType('TakeoverPost', TAKEOVER_POST_TYPES.TakeoverPost)}${tp}`).toBe(
      witnessString('TakeoverPost', `,uint256 loanId${solString('OFFER_TEXT')}`),
    );
  });
});

describe('struct hash equals the vault rebuild', () => {
  // The vault hashes keccak(typeHash ‖ abi.encode(header…, params)); the
  // app signs viem's EIP-712 struct hash. One static-word encoding, so the
  // two must agree, signed fields (int16) included.
  it('OfferPost', () => {
    const p = params({ amountMax: 5_000n });
    const c = offerPostCommitment(p, offerStake(p), { nonce: 7n, deadline: 99n });
    const words = encodeAbiParameters(
      [
        { type: 'uint256' },
        { type: 'uint256' },
        { type: 'address' },
        { type: 'uint256' },
        { type: 'uint256' },
        ...CREATE_OFFER_PARAMS_FIELDS.map((f) => ({ type: f.type })),
      ],
      [7n, 99n, USDC, 0n, 5_000n, ...CREATE_OFFER_PARAMS_FIELDS.map((f) => p[f.name])] as never,
    );
    const expected = keccak256(concat([keccak256(toHex(solString('OFFER_POST_TYPE'))), words]));
    expect(hashStruct({ data: c.message, primaryType: 'OfferPost', types: c.types })).toBe(expected);
    expect(commitmentHash(c)).toBe(expected);
  });

  it('TakeoverPost names the loan after the header', () => {
    const p = params({ offerType: 1 });
    const c = offerPostCommitment(p, offerStake(p), { nonce: 1n, deadline: 2n }, 42n);
    expect(c.primaryType).toBe('TakeoverPost');
    const words = encodeAbiParameters(
      [
        { type: 'uint256' },
        { type: 'uint256' },
        { type: 'address' },
        { type: 'uint256' },
        { type: 'uint256' },
        { type: 'uint256' },
        ...CREATE_OFFER_PARAMS_FIELDS.map((f) => ({ type: f.type })),
      ],
      [1n, 2n, WETH, 0n, 2n, 42n, ...CREATE_OFFER_PARAMS_FIELDS.map((f) => p[f.name])] as never,
    );
    const expected = keccak256(concat([keccak256(toHex(solString('TAKEOVER_POST_TYPE'))), words]));
    expect(hashStruct({ data: c.message, primaryType: 'TakeoverPost', types: c.types })).toBe(expected);
  });
});

describe('the data of an NFT sent to its owner\'s vault', () => {
  const arrival = readFileSync(
    fileURLToPath(new URL('../../../contracts/src/vault/VaultNftArrival.sol', import.meta.url)),
    'utf8',
  );
  const p = params();
  const c = offerPostCommitment(p, offerStake(p), { nonce: 7n, deadline: 99n });
  const word = (n: number) => n.toString(16).padStart(64, '0');

  it('is empty, or the one commitment, while the settings were never loosened', () => {
    expect(nftSendData(null, 0n)).toBe('0x');
    expect(nftSendData(c, 0n)).toBe(commitmentHash(c));
  });

  it('states the settings version after the commitment, or after zero for none', () => {
    expect(nftSendData(null, 3n)).toBe(`0x${word(0)}${word(3)}`);
    expect(nftSendData(c, 3n)).toBe(`${commitmentHash(c)}${word(3)}`);
  });

  it('has the two lengths the vault takes, and the proof kind it knows', () => {
    expect(arrival).toMatch(/length == 32/);
    expect(arrival).toMatch(/length == 64/);
    expect(SOL + arrival).toMatch(new RegExp(`PROOF_SEND = ${PROOF_SEND};`));
  });
});

describe('offerStake mirrors LibOfferCreate.creatorStake', () => {
  it('lender ERC-20: amountMax, else amount', () => {
    expect(offerStake(params())).toEqual({ asset: USDC, erc20: true, tokenId: 0n, amount: 1_000n });
    expect(offerStake(params({ amountMax: 3_000n })).amount).toBe(3_000n);
  });
  it('lender NFT: one ERC-721, or the ERC-1155 quantity', () => {
    expect(offerStake(params({ lendingAsset: NFT, assetType: 1, tokenId: 9n, quantity: 0n }))).toEqual({
      asset: NFT,
      erc20: false,
      tokenId: 9n,
      amount: 1n,
    });
    expect(offerStake(params({ lendingAsset: NFT, assetType: 2, tokenId: 9n, quantity: 4n })).amount).toBe(4n);
  });
  it('rental request: prepay total plus the buffer in force', () => {
    const p = params({ offerType: 1, lendingAsset: NFT, assetType: 1, prepayAsset: USDC, amount: 10n, durationDays: 7n });
    expect(offerStake(p, { rentalBufferBps: 500n })).toEqual({ asset: USDC, erc20: true, tokenId: 0n, amount: 73n });
    expect(() => offerStake(p)).toThrow(/rental buffer/);
  });
  it('borrower NFT collateral', () => {
    expect(
      offerStake(params({ offerType: 1, collateralAsset: NFT, collateralAssetType: 2, collateralTokenId: 3n, collateralQuantity: 5n })),
    ).toEqual({ asset: NFT, erc20: false, tokenId: 3n, amount: 5n });
  });
  it('borrower NFT collateral kept by a refinance request sets nothing aside', () => {
    const refi = params({
      offerType: 1, refinanceTargetLoanId: 5n,
      collateralAsset: NFT, collateralAssetType: 2, collateralTokenId: 3n, collateralQuantity: 5n,
    });
    expect(() => offerStake(refi)).toThrow(/carry-over/);
    expect(offerStake(refi, { carryOver: true })).toEqual({ asset: NFT, erc20: false, tokenId: 3n, amount: 0n });
    expect(offerStake(refi, { carryOver: false }).amount).toBe(5n);
  });
  it('borrower ERC-20 collateral: collateralAmountMax, else collateralAmount; carry-over sets nothing aside', () => {
    expect(offerStake(params({ offerType: 1 })).amount).toBe(2n);
    expect(offerStake(params({ offerType: 1, collateralAmountMax: 6n })).amount).toBe(6n);
    const refi = params({ offerType: 1, refinanceTargetLoanId: 5n });
    expect(() => offerStake(refi)).toThrow(/carry-over/);
    expect(offerStake(refi, { carryOver: true }).amount).toBe(0n);
    expect(offerStake(refi, { carryOver: false }).amount).toBe(2n);
  });
});

describe('proof typed data', () => {
  const p = params();
  const c = offerPostCommitment(p, offerStake(p), { nonce: 11n, deadline: 12n });

  it('signature proof signs in the vault domain', () => {
    const td = signatureProofTypedData(c, 8453, VAULT);
    expect(td.domain).toEqual({ name: 'Vaipakam Vault', version: '1', chainId: 8453, verifyingContract: VAULT });
    expect(vaultProof(c, PROOF_SIG, '0xab')).toEqual({ proof: 1, nonce: 11n, deadline: 12n, sig: '0xab' });
  });

  it('Permit2 proof: the vault is the spender, the commitment the witness', () => {
    const td = permitProofTypedData(c, 8453, VAULT);
    expect(td.domain.verifyingContract).toBe(PERMIT2);
    expect(td.message.spender).toBe(VAULT);
    expect(td.message.permitted).toEqual({ token: USDC, amount: 1_000n });
    expect(vaultProof(c, PROOF_PERMIT, '0xcd').proof).toBe(3);
    // Permit2's own hash: typehash over the witness string, then the fields.
    const typeHash = keccak256(
      toHex(
        `PermitWitnessTransferFrom(TokenPermissions permitted,address spender,uint256 nonce,uint256 deadline,${witnessString(
          'OfferPost',
          solString('OFFER_TEXT'),
        )}`,
      ),
    );
    const tokenPerms = keccak256(
      encodeAbiParameters(
        [{ type: 'bytes32' }, { type: 'address' }, { type: 'uint256' }],
        [keccak256(toHex('TokenPermissions(address token,uint256 amount)')), USDC, 1_000n],
      ),
    );
    const witness = hashStruct({ data: c.message, primaryType: 'OfferPost', types: c.types });
    const structHash = keccak256(
      concat([typeHash, tokenPerms, pad(VAULT), pad(toHex(11n)), pad(toHex(12n)), witness]),
    );
    expect(hashStruct({ data: td.message, primaryType: td.primaryType, types: td.types })).toBe(structHash);
    expect(() => hashTypedData(td)).not.toThrow();
  });

  it('refuses a Permit2 proof of an NFT whose token id is 0', () => {
    for (const assetType of [1, 2]) {
      const nft = params({ lendingAsset: NFT, assetType, tokenId: 0n, quantity: 1n });
      const stake = offerStake(nft);
      expect(stake).toMatchObject({ asset: NFT, erc20: false, tokenId: 0n, amount: 1n });
      expect(permitCanCarry(stake)).toBe(false);
      expect(() => permitProofTypedData(offerPostCommitment(nft, stake, { nonce: 1n, deadline: 1n }), 1, VAULT)).toThrow();
    }
    expect(permitCanCarry(offerStake(p))).toBe(true);
  });

  it('refuses a Permit2 proof of an NFT or of nothing', () => {
    const nft = params({ lendingAsset: NFT, assetType: 1, tokenId: 1n });
    expect(() => permitProofTypedData(offerPostCommitment(nft, offerStake(nft), { nonce: 1n, deadline: 1n }), 1, VAULT)).toThrow();
    const refi = params({ offerType: 1, refinanceTargetLoanId: 3n });
    const zero = offerPostCommitment(refi, offerStake(refi, { carryOver: true }), { nonce: 1n, deadline: 1n });
    expect(() => permitProofTypedData(zero, 1, VAULT)).toThrow();
  });
});

describe('dry-run stand-in signer', () => {
  /** Runs the stand-in's code on `calldata`: an interpreter of exactly the
   *  opcodes it uses (any other opcode fails the test). */
  function run(code: string, calldata: string): string {
    const bytes = code.slice(2).match(/../g)!.map((h) => parseInt(h, 16));
    const data = calldata.slice(2);
    const word = (off: number) => BigInt(`0x${data.slice(off * 2, off * 2 + 64).padEnd(64, '0')}`);
    const M = (1n << 256n) - 1n;
    const stack: bigint[] = [];
    let mem = 0n;
    for (let pc = 0; pc < bytes.length; ) {
      const op = bytes[pc];
      if (op === 0x60) {
        stack.push(BigInt(bytes[pc + 1]));
        pc += 2;
        continue;
      }
      pc += 1;
      if (op === 0x35) stack.push(word(Number(stack.pop()!)));
      else if (op === 0x1c) {
        const shift = stack.pop()!;
        stack.push(stack.pop()! >> shift);
      } else if (op === 0x1b) {
        const shift = stack.pop()!;
        stack.push((stack.pop()! << shift) & M);
      } else if (op === 0x52) {
        expect(stack.pop()).toBe(0n);
        mem = stack.pop()!;
      } else if (op === 0xf3) {
        expect(stack.pop()).toBe(0n);
        expect(stack.pop()).toBe(32n);
        return `0x${mem.toString(16).padStart(64, '0')}`;
      } else throw new Error(`unexpected opcode 0x${op.toString(16)}`);
    }
    throw new Error('no RETURN');
  }
  const left = (sel: string) => `${sel}${'0'.repeat(56)}`;

  it('answers each callback a post makes to the creator with its own selector', () => {
    expect(DRY_RUN_SIGNER_CODE).toBe('0x60003560e01c60e01b60005260206000f3');
    // ERC-1271 isValidSignature(bytes32,bytes): the vault's signature check.
    const sigCheck = `0x1626ba7e${'11'.repeat(32)}${'0'.repeat(62)}40${'0'.repeat(64)}`;
    expect(run(DRY_RUN_SIGNER_CODE, sigCheck)).toBe(left('0x1626ba7e'));
    // onERC721Received / onERC1155Received: the position token's safe mint.
    expect(run(DRY_RUN_SIGNER_CODE, `0x150b7a02${'22'.repeat(128)}`)).toBe(left('0x150b7a02'));
    expect(run(DRY_RUN_SIGNER_CODE, `0xf23a6e61${'33'.repeat(160)}`)).toBe(left('0xf23a6e61'));
  });
});

describe('predictVaultAddress', () => {
  it('is the CREATE2 address the vault states (Diamond, owner as salt, beacon proxy init-code hash)', async () => {
    const { getAddress } = await import('viem');
    const diamond = '0x1111111111111111111111111111111111111111' as const;
    const owner = '0x00000000000000000000000000000000000000aB' as const;
    const hash = keccak256('0x1234');
    // The contract's own formula, written out: keccak256(0xff ++ diamond ++ bytes32(owner) ++ hash)[12:].
    const raw = keccak256(
      concat(['0xff', diamond, `0x${'0'.repeat(24)}${owner.slice(2)}`, hash]),
    );
    const expected = getAddress(`0x${raw.slice(26)}`);
    expect(predictVaultAddress(diamond, owner, hash)).toBe(expected);
  });
});
