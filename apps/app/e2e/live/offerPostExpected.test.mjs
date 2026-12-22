/**
 * The live drives' OfferPost expectation (#3379 B3 part 2c) is held to the
 * contract's own EIP-712 type strings, read from source, and to the app's
 * builder, so neither the ABI-derived field list nor the header can drift.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { OFFER_POST_TYPES, TAKEOVER_POST_TYPES, predictVaultAddress } from '@vaipakam/lib/offerPostCommitment';
import { structMismatches } from './expectedPayload.mjs';
import {
  expectedOfferPostTypedData,
  creatorVaultAddress,
  offerPostTypes,
  predictedVaultAddress,
  proofFromSigned,
  PROOF_SIG,
} from './offerPostExpected.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ABI = JSON.parse(
  fs.readFileSync(path.join(HERE, '../../../../packages/contracts/src/diamondAbi.json'), 'utf8'),
);
const SOL = fs.readFileSync(
  path.join(HERE, '../../../../contracts/src/vault/LibVaultCommitmentTypes.sol'),
  'utf8',
);
const solString = (name) => {
  const m = SOL.match(new RegExp(`string internal constant ${name} =([\\s\\S]*?);`));
  return [...m[1].matchAll(/"([^"]*)"/g)].map((x) => x[1]).join('');
};
const encodeType = (name, fields) => `${name}(${fields.map((f) => `${f.type} ${f.name}`).join(',')})`;

describe('offerPostExpected', () => {
  it('derives the contract’s OfferPost and TakeoverPost types from the ABI', () => {
    const post = offerPostTypes(ABI);
    expect(encodeType('OfferPost', post.OfferPost)).toBe(solString('OFFER_POST_TYPE'));
    const takeover = offerPostTypes(ABI, true);
    expect(encodeType('TakeoverPost', takeover.TakeoverPost)).toBe(solString('TAKEOVER_POST_TYPE'));
    // And they are the app's own lists.
    expect(post.OfferPost).toEqual([...OFFER_POST_TYPES.OfferPost]);
    expect(takeover.TakeoverPost).toEqual([...TAKEOVER_POST_TYPES.TakeoverPost]);
  });

  it('refuses to judge while the vault is unknown', () => {
    const exp = expectedOfferPostTypedData({
      abi: ABI,
      chainId: 1,
      vault: () => null,
      signer: '0x01',
      params: {},
      stake: { asset: '0x02', tokenId: 0n, amount: 0n },
      deadline: 1n,
    });
    expect(exp).toBeNull();
  });

  it('wants a fresh nonce above zero', () => {
    const exp = expectedOfferPostTypedData({
      abi: ABI,
      chainId: 1,
      vault: () => '0x03',
      signer: '0x01',
      params: {},
      stake: { asset: '0x02', tokenId: 0n, amount: 0n },
      deadline: 9n,
    });
    expect(structMismatches(exp.typedData.message.nonce, '0')).toHaveLength(1);
    expect(structMismatches(exp.typedData.message.nonce, '5')).toEqual([]);
  });

  it('reads the proof back from exactly what was signed', () => {
    expect(proofFromSigned(null)).toBeNull();
    const signed = {
      signature: '0xabcd',
      params: ['0x01', JSON.stringify({ message: { nonce: '7', deadline: '99' } })],
    };
    expect(proofFromSigned(signed)).toEqual({ proof: PROOF_SIG, nonce: 7n, deadline: 99n, sig: '0xabcd' });
  });

  it('signs against the recorded vault, or the address the post creates it at', async () => {
    const diamond = '0x1111111111111111111111111111111111111111';
    const owner = '0x2222222222222222222222222222222222222222';
    const beacon = '0x3333333333333333333333333333333333333333';
    const hash = `0x${'ab'.repeat(32)}`;
    // The drive's prediction is the app's (one CREATE2 rule).
    expect(predictedVaultAddress(diamond, owner, hash)).toBe(predictVaultAddress(diamond, owner, hash));
    const reads = (recorded) => ({
      readContract: async ({ functionName }) =>
        ({ getUserVaultAddress: recorded, getVaultBeacon: beacon, PROXY_INIT_CODE_HASH: hash })[functionName],
    });
    const args = { diamond, diamondAbi: [], beaconAbi: [], owner };
    const existing = '0x4444444444444444444444444444444444444444';
    expect(await creatorVaultAddress({ ...args, pub: reads(existing) })).toBe(existing);
    expect(await creatorVaultAddress({ ...args, pub: reads(`0x${'0'.repeat(40)}`) })).toBe(
      predictVaultAddress(diamond, owner, hash),
    );
  });
});
