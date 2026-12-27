/**
 * THE OFFER-POST COMMITMENT A LIVE DRIVE EXPECTS (#3379 B3 part 2c).
 *
 * Since B3 part 2c, `createOffer` / `createTakeoverOffer` carry a trailing
 * VaultProof: the creator's commitment to exactly that offer, signed in
 * the creator's own vault's EIP-712 domain ("Vaipakam Vault", version 1,
 * verifyingContract = the vault). The app takes it as a separate wallet
 * step right before the send, so a live drive's write plan gains:
 *
 *   - a typed-data step: the OfferPost (or TakeoverPost) commitment, every
 *     field closed (`expectedPayload.mjs`), its deadline the transaction
 *     deadline and its nonce a fresh random word;
 *   - and the send itself carries `proof` = { SIG, that nonce, that
 *     deadline, that signature }, with `validUntil` equal to the signed
 *     deadline.
 *
 * The field list is read from the Diamond ABI's own `CreateOfferParams`,
 * never typed by hand: `offerPostExpected.test.mjs` checks that list
 * against the contract's type string, so the two cannot drift.
 *
 * The domain names the creator's vault, which need not exist yet: its
 * address is the Diamond's CREATE2 of the beacon proxy salted by the owner
 * ({@link creatorVaultAddress}), and `createOffer` creates it in the same
 * transaction. So there is no separate vault-creation step to expect.
 *
 * Pure apart from viem's address helpers and the one read
 * {@link creatorVaultAddress} makes through the caller's client.
 */
import { getContractAddress, pad } from 'viem';
import { is, optional } from './expectedPayload.mjs';

/** VaultProof kind for a signature (LibVaultCommitment PROOF_SIG). */
export const PROOF_SIG = 1;

/** The vault commitment header every kind starts with (LibVaultCommitmentTypes). */
export const VAULT_HEADER_FIELDS = [
  { name: 'nonce', type: 'uint256' },
  { name: 'deadline', type: 'uint256' },
  { name: 'setAsideAsset', type: 'address' },
  { name: 'setAsideTokenId', type: 'uint256' },
  { name: 'setAsideAmount', type: 'uint256' },
];

/** The 33 `CreateOfferParams` fields as EIP-712 members, from the ABI. */
export function offerParamsFields(abi) {
  const fn = abi.find((x) => x.type === 'function' && x.name === 'createOffer');
  const params = fn?.inputs?.find((i) => i.name === 'params');
  if (!params?.components) throw new Error('the Diamond ABI has no createOffer(params, …)');
  return params.components.map((c) => ({ name: c.name, type: c.type }));
}

/** The OfferPost / TakeoverPost member lists, header first (the contract's order). */
export function offerPostTypes(abi, takeover = false) {
  const fields = offerParamsFields(abi);
  return takeover
    ? { TakeoverPost: [...VAULT_HEADER_FIELDS, { name: 'loanId', type: 'uint256' }, ...fields] }
    : { OfferPost: [...VAULT_HEADER_FIELDS, ...fields] };
}

/**
 * The typed data the creator signs for one offer post.
 *
 * @param {object} a
 * @param {readonly unknown[]} a.abi       the Diamond ABI
 * @param {number} a.chainId
 * @param {() => string | null} a.vault    the creator's vault, read by the
 *        drive (null while unknown: the step then matches nothing)
 * @param {string} a.signer                the creator's wallet
 * @param {Record<string, unknown>} a.params the expected CreateOfferParams
 * @param {{asset: string, tokenId: bigint, amount: bigint}} a.stake what the
 *        offer sets aside (a carried-over refinance request: amount 0)
 * @param {unknown} a.deadline             a matcher for the transaction deadline
 * @param {bigint} [a.takeoverLoanId]      a TakeoverPost for this loan
 */
export function expectedOfferPostTypedData({ abi, chainId, vault, signer, params, stake, deadline, takeoverLoanId }) {
  const v = vault();
  if (v == null) return null;
  const takeover = takeoverLoanId !== undefined;
  const types = offerPostTypes(abi, takeover);
  const primaryType = takeover ? 'TakeoverPost' : 'OfferPost';
  return {
    signer,
    typedData: {
      domain: { name: 'Vaipakam Vault', version: '1', chainId, verifyingContract: v },
      types: {
        EIP712Domain: optional([
          { name: 'name', type: 'string' },
          { name: 'version', type: 'string' },
          { name: 'chainId', type: 'uint256' },
          { name: 'verifyingContract', type: 'address' },
        ]),
        ...types,
      },
      primaryType,
      message: {
        nonce: is('a fresh random nonce above zero', (x) => BigInt(x) > 0n),
        deadline,
        setAsideAsset: stake.asset,
        setAsideTokenId: stake.tokenId,
        setAsideAmount: stake.amount,
        ...(takeover ? { loanId: takeoverLoanId } : {}),
        ...params,
      },
    },
  };
}

/**
 * The `proof` argument carrying exactly what the consumed typed-data step
 * signed, or null while that step has no signature on record.
 *
 * @param {{ signature?: string, params?: unknown[] } | null} signed the
 *        consumed sign step's record
 */
export function proofFromSigned(signed) {
  if (!signed?.signature || !signed?.params) return null;
  const message = JSON.parse(String(signed.params[1])).message;
  return {
    proof: PROOF_SIG,
    nonce: BigInt(message.nonce),
    deadline: BigInt(message.deadline),
    sig: signed.signature,
  };
}

/**
 * The offer terms the consumed typed-data step signed: every field of its
 * message but the vault header. The contract hashes the whole offer into the
 * commitment, so the transaction must carry these values and no others, a
 * window that would accept a neighbouring one included.
 *
 * @param {{ params?: unknown[] } | null} signed the consumed sign step's record
 */
export function signedOfferParams(signed) {
  if (!signed?.params) return null;
  const { message } = JSON.parse(String(signed.params[1]));
  const header = new Set(VAULT_HEADER_FIELDS.map((f) => f.name));
  return Object.fromEntries(
    Object.entries(message)
      .filter(([name]) => !header.has(name))
      // JSON carries every integer as a decimal string.
      .map(([name, v]) => [name, typeof v === 'string' && /^\d+$/.test(v) ? BigInt(v) : v]),
  );
}

/**
 * `owner`'s vault address whether or not it exists yet (#3393): the
 * Diamond's CREATE2, salted by the owner, of the beacon proxy whose
 * init-code hash the beacon states (`PROXY_INIT_CODE_HASH`). The same rule
 * as the app's `predictVaultAddress` and the vault's `vaultAddressOf`.
 */
export function predictedVaultAddress(diamond, owner, proxyInitCodeHash) {
  return getContractAddress({
    opcode: 'CREATE2',
    from: diamond,
    salt: pad(owner, { size: 32 }),
    bytecodeHash: proxyInitCodeHash,
  });
}

/**
 * The vault a creator's post is signed against, read as the app reads it:
 * the vault the Diamond records, or, for a wallet without one, the address
 * the post will create it at. Throws when a read fails.
 */
export async function creatorVaultAddress({ pub, diamond, diamondAbi, beaconAbi, owner }) {
  const recorded = await pub.readContract({
    address: diamond,
    abi: diamondAbi,
    functionName: 'getUserVaultAddress',
    args: [owner],
  });
  if (recorded && !/^0x0{40}$/i.test(recorded)) return recorded;
  const beacon = await pub.readContract({ address: diamond, abi: diamondAbi, functionName: 'getVaultBeacon' });
  if (!beacon || /^0x0{40}$/i.test(beacon)) throw new Error('the Diamond names no vault beacon');
  const hash = await pub.readContract({ address: beacon, abi: beaconAbi, functionName: 'PROXY_INIT_CODE_HASH' });
  return predictedVaultAddress(diamond, owner, hash);
}
