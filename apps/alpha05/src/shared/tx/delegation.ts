/**
 * #3434 — an EIP-7702 delegation on the signing wallet. A key wallet whose
 * code is a delegation designator (`0xef0100` and a 20-byte address) runs
 * the delegate's code for every call made to it, so that contract can act
 * for the wallet, on its vault too. One signature in some other app is
 * enough to set one.
 *
 * Before this app asks for any signature or sends anything, the wallet's
 * code is read on the step's network. A delegation the owner has not
 * confirmed in this browser stops the step with no prompt
 * (`UnknownDelegation`), and the wallet notice names the delegate. The owner
 * confirms a delegation they set themselves once per wallet, network and
 * delegate; a changed delegate asks again. A delegate listed as a wallet
 * provider's own smart account on that network (`chain/knownDelegators.ts`,
 * e.g. MetaMask's) is named calmly in the notice, and is confirmed once the
 * same way.
 *
 * The app never asks for an EIP-7702 authorization itself
 * (`delegation.test.ts` holds that over the source).
 */
import type { Config } from 'wagmi';
import { getPublicClient } from 'wagmi/actions';
import { copy } from '../../content/copy';
import { StatedRefusal } from '../eligibility/refusal';
import { blocksSigning, readDelegation, type DelegationStore } from '../../chain/delegation';

export { blocksSigning, confirmDelegate, confirmedDelegate, delegateFromCode, delegationState, onDelegationConfirmed, onDelegationRead, readDelegation, DELEGATION_KEY_PREFIX } from '../../chain/delegation';
export type { DelegationState, DelegationStore } from '../../chain/delegation';

type Hex = `0x${string}`;

/** Refused before a prompt: the wallet is delegated to a contract the owner
 *  has not confirmed. It carries its refusal, so every flow states it. */
export class UnknownDelegation extends StatedRefusal {
  readonly chainId: number;
  readonly account: Hex;
  readonly delegate: Hex;
  constructor(chainId: number, account: Hex, delegate: Hex) {
    super({ code: 'UnknownDelegation', reason: copy.delegation.refused.text.replace('{{account}}', account).replace('{{delegate}}', delegate), reopensAt: null, remedy: null });
    this.name = 'UnknownDelegation';
    this.chainId = chainId;
    this.account = account;
    this.delegate = delegate;
  }
}

/**
 * Before any signature or send: refuses with `UnknownDelegation` when the
 * wallet's code on `chainId` names a delegate not confirmed here. A code
 * read that fails does not stop the step: the read is a warning about the
 * wallet, not a check the step depends on. It answers `true` then, and the
 * caller states it (the wallet notice, or the passkey confirmation for a
 * wallet the notice does not cover).
 */
export async function requireKnownDelegation(
  getCode: (a: { address: Hex }) => Promise<Hex | undefined>,
  chainId: number,
  account: Hex,
  store?: DelegationStore | null,
): Promise<boolean> {
  const s = await readDelegation(getCode, chainId, account, store);
  if (blocksSigning(s)) throw new UnknownDelegation(chainId, account, s.delegate);
  return s.kind === 'unread';
}

/** The same, read through the app's own client for `chainId`, for the
 *  connected wallet. Its notice hears this read (`onDelegationRead`), so an
 *  unread code is stated there as the step goes on. With no client for
 *  that network nothing can be read, and the step goes on as on any unread
 *  code. */
export async function requireKnownDelegationFor(config: Config, chainId: number, account: Hex): Promise<void> {
  const client = getPublicClient(config, { chainId });
  if (!client) return;
  await requireKnownDelegation((a) => client.getCode(a), chainId, account);
}
