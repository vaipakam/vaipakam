/**
 * A Terms version in force that none of the suite's wallets has accepted
 * (#4242), for the specs that prove a step never asks for the Terms. The
 * text is fixed so every spec publishes the same version; the suite's
 * per-test revert takes it away again.
 */
import { keccak256, toHex } from 'viem';
import { scenario } from './chain';

export async function publishTermsNoneAccepted(): Promise<void> {
  await scenario().diamondWrite('admin', 'publishTos', [1, keccak256(toHex('alpha05 e2e Terms v1'))]);
}
