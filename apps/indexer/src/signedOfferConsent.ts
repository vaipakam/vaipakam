/**
 * #4810 ("Scheduled publication: formats and status") — the one check of a
 * maker's publication message: the consent to list a reserved order
 * (`PublishSignedOffer`) and the final withdrawal (`WithdrawSignedOfferPublication`),
 * both typed data over the order hash under the deployment's signing domain
 * (`@vaipakam/lib/signedOfferPublication`).
 *
 * The signer is the ORDER's signer, read from the order itself (intake) or
 * from the stored row (withdrawal), never from the request. A plain wallet's
 * signature is checked locally; anything else takes one read-only call on
 * that chain, where a contract account answers by its own signature check
 * (EIP-1271). An EIP-6492 wrapper (an account not set up yet) is unwrapped
 * only once the account has code there, as for the order's own signature;
 * before that the message cannot be checked and is refused with that reason.
 * The book stores the checked (inner) signature, never a wrapper.
 */
import { type Address, type Hex } from 'viem';
import {
  approvesOnChain,
  hasDeployedCode,
  isAccountSignatureShape,
  isErc6492Wrapped,
  unwrapErc6492,
  verifyHashSignature,
  type AccountCodeReader,
  type HashSignatureChecker,
} from '@vaipakam/lib/hashSignature';
import {
  signedOfferPublicationDigest,
  type SignedOfferPublicationKind,
} from '@vaipakam/lib/signedOfferPublication';

/** The outcome, as the HTTP status and named reason the route answers with. */
export type PublicationSignatureVerdict =
  | { ok: true; signature: Hex }
  | { ok: false; status: 400 | 409 | 503; error: string; message?: string };

/** The refusal names, per message kind: a missing or malformed signature and
 *  one that does not check against the order's signer. */
const NAMES: Readonly<Record<SignedOfferPublicationKind, { bad: string; shape: string }>> = {
  PublishSignedOffer: { bad: 'bad-publication-signature', shape: 'invalid-publication-signature-shape' },
  WithdrawSignedOfferPublication: { bad: 'bad-withdrawal-signature', shape: 'invalid-withdrawal-signature-shape' },
};

/** Check `posted` as `kind` over `orderHash`, signed by `signer`, on
 *  `chainId`'s deployment. */
export async function checkPublicationSignature(
  kind: SignedOfferPublicationKind,
  posted: unknown,
  rpcUrl: string,
  chainId: number,
  diamond: Address,
  signer: Address,
  orderHash: Hex,
  checker: HashSignatureChecker = approvesOnChain,
  codeReader: AccountCodeReader = hasDeployedCode,
): Promise<PublicationSignatureVerdict> {
  const names = NAMES[kind];
  if (!isAccountSignatureShape(posted)) return { ok: false, status: 400, error: names.shape };
  let signature: Hex = posted;
  if (isErc6492Wrapped(posted)) {
    const inner = unwrapErc6492(posted);
    if (inner === null || isErc6492Wrapped(inner)) return { ok: false, status: 400, error: names.shape };
    let deployed: boolean;
    try {
      deployed = await codeReader(rpcUrl, chainId, signer);
    } catch {
      return { ok: false, status: 503, error: 'signature-check-unavailable' };
    }
    if (!deployed) {
      return {
        ok: false,
        status: 409,
        error: 'account-not-deployed',
        message: 'This account is not set up on this network yet, so its signature cannot be checked. Set it up, then try again.',
      };
    }
    signature = inner;
  }
  const verdict = await verifyHashSignature(
    rpcUrl,
    chainId,
    signer,
    signedOfferPublicationDigest(kind, chainId, diamond as Hex, orderHash),
    signature,
    checker,
  );
  if (verdict.ok) return { ok: true, signature };
  return verdict.reason === 'mismatch'
    ? { ok: false, status: 400, error: names.bad }
    : { ok: false, status: 503, error: 'signature-check-unavailable' };
}
