/**
 * The fee relayer's chain side for one network (#4201): balance, the
 * simulated call, the send and the receipt, from the relayer's own key.
 *
 * The call itself is SafetyStepFacet's `runSafetyRepay` /
 * `runSafetyAddCollateral` / `runSafetyClaim`, and the nonce read its
 * `isSafetyStepNonceUsed`. Their ABI comes from the compiled facet once it
 * exists, never typed by hand, so they arrive through {@link SafetyStepCalls}.
 * This build carries none ({@link BOUND_SAFETY_STEP_CALLS} is null): the
 * client reports itself unbound and the relayer sends nothing.
 */
import {
  TransactionReceiptNotFoundError,
  createPublicClient,
  keccak256,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { summarizeFailure } from '@vaipakam/lib/errorDescription';
import { isRevertError } from '@vaipakam/lib/swapRoutes';
import type { SafetyStep } from '@vaipakam/lib/safetyStep';
import { ACCOUNT_SIGNATURE_RPC_TIMEOUT_MS } from '@vaipakam/lib/hashSignature';
import { rpcSafetyStepReader } from '@vaipakam/lib/safetyStepAdmission';
import { sendSessionOf, sendTransport, type ProviderList } from '../src/providers';
import { broadcastPublic, nextPublicNonce } from '../src/publicSends';
import type { RelayerChain, RelayerQuote } from '../src/safetyRelayer';
import { estimateNonGasFeeWei, receiptNonGasFeeWei, txFeeModel } from '../src/txFee';

/** The facet calls the relayer needs, bound from the compiled ABI. */
export interface SafetyStepCalls {
  /** The calldata of the step's entry, with its signature. */
  calldata(step: SafetyStep): Hex;
  /** `isSafetyStepNonceUsed(signer, nonce)`. */
  nonceUsed(client: PublicClient, diamond: Address, signer: Address, nonce: bigint): Promise<boolean>;
}

/** Null until SafetyStepFacet's ABI is exported (#4201: bound last). */
export const BOUND_SAFETY_STEP_CALLS: SafetyStepCalls | null = null;

/** Gas headroom over the estimate, in percent. */
const GAS_HEADROOM_PCT = 20n;

export function safetyRelayerChain(opts: {
  chainId: number;
  providers: ProviderList;
  diamond: Address;
  privateKey: Hex;
  /** The run's lease, renewed: asked before signed bytes go to one more provider. */
  holdLease: () => Promise<boolean>;
  calls?: SafetyStepCalls | null;
}): RelayerChain {
  const calls = opts.calls === undefined ? BOUND_SAFETY_STEP_CALLS : opts.calls;
  const account = privateKeyToAccount(opts.privateKey);
  const transport = sendTransport(opts.providers, { timeout: 15_000, retryCount: 1 });
  const client = createPublicClient({ transport }) as PublicClient;
  const reader = rpcSafetyStepReader(
    sendTransport(opts.providers, { timeout: ACCOUNT_SIGNATURE_RPC_TIMEOUT_MS, retryCount: 0 }),
    opts.chainId,
    calls ? (c, signer, nonce) => calls.nonceUsed(c as PublicClient, opts.diamond, signer, nonce) : undefined,
  );
  /** One provider for the whole of `fn`, or an error (#4921). */
  const onOneProvider = async <T>(fn: (position: number) => Promise<T>): Promise<T> => {
    const span = sendSessionOf(client).hold();
    try {
      return await fn(span.position);
    } finally {
      span.release();
    }
  };
  /** The provider the finalized nonce was read from, or null before it is. */
  let finalizedFrom: number | null = null;
  const guard = async () => {
    if (!(await opts.holdLease())) throw new Error('the lease is held by another runner; this run sends nothing more');
  };
  const unboundReason = 'this build carries no SafetyStepFacet binding, so the relayer cannot send yet';

  return {
    chainId: opts.chainId,
    diamond: opts.diamond,
    relayer: account.address,
    reader,
    unbound: calls ? null : unboundReason,
    balance: () => client.getBalance({ address: account.address }),
    async quote(step): Promise<RelayerQuote> {
      if (!calls) return { ok: false, reason: unboundReason };
      if (txFeeModel(opts.chainId) === null) return { ok: false, reason: "this network's transaction fee model is not known to the relayer, so it cannot bound the fee" };
      if ((await client.getChainId()) !== opts.chainId) throw new Error('rpc endpoint serves a different network than configured');
      const data = calls.calldata(step);
      let gas: bigint;
      try {
        gas = await client.estimateGas({ account: account.address, to: opts.diamond, data });
      } catch (err) {
        // Only the chain executing the call and answering no is a refusal of
        // the step. Anything else (a timeout, a rate limit, a node that did
        // not answer) says nothing about the step, so it throws and the row
        // stays queued for the next run (Codex #4260 r3).
        if (!isRevertError(err)) throw err;
        return { ok: false, reason: summarizeFailure(err) };
      }
      const capped = (gas * (100n + GAS_HEADROOM_PCT)) / 100n;
      const fees = await client.estimateFeesPerGas();
      // The fee parts outside gas x price (an OP-stack network's L1 data fee
      // and operator fee), by the keeper's one fee rule, sized for the capped
      // gas and given the same headroom: the reservation is the most the send
      // can cost. A part that cannot be read throws, so the row stays queued
      // rather than being sent on a fee that leaves it out.
      const other = await estimateNonGasFeeWei(client, opts.chainId, { account: account.address, to: opts.diamond, data, gas: capped });
      return { ok: true, gas: capped, maxFeePerGas: fees.maxFeePerGas, otherFeeWei: (other * (100n + GAS_HEADROOM_PCT)) / 100n };
    },
    async sign(step, gas, maxFeePerGas) {
      if (!calls) throw new Error(unboundReason);
      // Signed here, sent separately, so the hash is known (and recorded)
      // before anything reaches the network.
      const { fees, nonce } = await onOneProvider(async () => {
        const fees = await client.estimateFeesPerGas();
        const pending = await client.getTransactionCount({ address: account.address, blockTag: 'pending' });
        // Past every send of this account a provider may not show yet.
        return { fees, nonce: await nextPublicNonce({ client, chainId: opts.chainId, address: account.address, pending, guard }) };
      });
      const maxPriorityFeePerGas = fees.maxPriorityFeePerGas < maxFeePerGas ? fees.maxPriorityFeePerGas : maxFeePerGas;
      const raw = await account.signTransaction({
        type: 'eip1559',
        chainId: opts.chainId,
        nonce,
        to: opts.diamond,
        data: calls.calldata(step),
        value: 0n,
        gas,
        maxFeePerGas,
        maxPriorityFeePerGas,
      });
      return { hash: keccak256(raw), raw, nonce };
    },
    async finalizedNonce() {
      // The relayer account's nonce at the finalized block: every transaction
      // of this account below it is final, mined or replaced, so a send at a
      // lower nonce with no receipt can never be mined.
      return onOneProvider(async (position) => {
        const nonce = await client.getTransactionCount({ address: account.address, blockTag: 'finalized' });
        finalizedFrom = position;
        return nonce;
      });
    },
    async broadcast(raw) {
      await broadcastPublic({ client, chainId: opts.chainId, address: account.address, serialized: raw, guard });
    },
    async receipt(hash) {
      return onOneProvider(async (position) => {
        try {
          const r = await client.getTransactionReceipt({ hash });
          return { status: r.status, feeWei: r.gasUsed * r.effectiveGasPrice + (await receiptNonGasFeeWei(client, opts.chainId, r)) };
        } catch (err) {
          if (!(err instanceof TransactionReceiptNotFoundError)) throw err;
          // "No receipt" beside a final nonce proves a send dropped only when
          // both come from one provider: another may simply lack the receipt.
          if (finalizedFrom !== null && finalizedFrom !== position) {
            throw new Error('the provider that answered "no receipt" is not the one the finalized nonce came from, so it proves nothing');
          }
          return 'pending';
        }
      });
    },
  };
}
