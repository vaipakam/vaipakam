/**
 * The per-network gas pricing readiness check (#4855):
 * `keeper-host.mjs --gas-readiness`, with the keeper's own env file.
 *
 * Every keeper step that weighs its own transaction fee (the Auto-lend roll,
 * the discounted liquidation, the flash-loan discount path, the safety
 * relayer's quote, the fee balance alert) values that fee in the network's
 * wrapped gas token, through the Diamond's own pricing rule. This command
 * answers, for each network the keeper runs, whether that works now, using
 * the same rule the steps ask before they scan (`gasPricingReadiness`,
 * src/txFee.ts):
 *
 *   - the deployment record names a wrapped gas token and a fee model
 *     (`contracts/deployments/network-gas.json`);
 *   - the node answers a gas price;
 *   - the Diamond values one whole gas coin above zero;
 *   - and, as a check on the configured fee model against the network
 *     itself, a recent transaction's receipt carries an L1 data fee exactly
 *     when the model says the network charges one.
 *
 * It prints READY or NOT READY per network, by the public named reason, and
 * exits non-zero when any network is not ready. Run it on the primary and on
 * the standby before arming a fee-weighing pass (docs/ops/KeeperMachine.md):
 * both run the same bundle, so both read the same record, and a network that
 * fails here is one where those steps decline with the same reason on their
 * keeper steps row. It signs nothing, sends nothing and writes nothing.
 */

import { type Address, type PublicClient } from 'viem';
import { redactedError } from '@vaipakam/lib/errorDescription';
import { getChainConfigs, resolveEnv } from '../src/env';
import { readClient, type ProviderList } from '../src/providers';
import { gasPricingReadiness, txFeeModel, type GasPricingRefusal } from '../src/txFee';
import { buildHostEnv } from './hostEnv';

type ReceiptReader = Pick<PublicClient, 'getBlock' | 'getTransactionReceipt'>;
type GasClient = Pick<PublicClient, 'readContract' | 'getGasPrice'> & ReceiptReader;

export interface GasReadinessDeps {
  vars: () => NodeJS.ProcessEnv;
  log: (line: string) => void;
  /** Test seam: the client for one network's RPC. */
  clientFor?: (providers: ProviderList) => GasClient;
}

/** How many recent blocks the fee-model check looks back for a transaction. */
const RECEIPT_LOOKBACK_BLOCKS = 5n;

/** Whether a recent receipt agrees with the configured fee model: null when
 *  it does, or when no recent transaction was found (said in `note`), else
 *  the disagreement as FEE_MODEL_UNSUPPORTED. Never throws. */
export async function checkFeeModelAgainstReceipt(
  client: ReceiptReader,
  chainId: number,
): Promise<{ refusal: GasPricingRefusal | null; note: string }> {
  const model = txFeeModel(chainId);
  if (model === null) return { refusal: null, note: 'no fee model to compare' };
  try {
    const latest = await client.getBlock({ blockTag: 'latest' });
    for (let back = 0n; back < RECEIPT_LOOKBACK_BLOCKS && latest.number !== null && latest.number >= back; back += 1n) {
      const block = back === 0n ? latest : await client.getBlock({ blockNumber: latest.number - back });
      // The last transaction: an OP-stack block opens with its system deposit,
      // whose receipt carries no L1 data fee, so that one is skipped.
      const hash = block.transactions[block.transactions.length - 1];
      if (hash === undefined) continue;
      const receipt = (await client.getTransactionReceipt({ hash: hash as `0x${string}` })) as unknown as Record<string, unknown>;
      if (receipt.type === 'deposit' || receipt.type === '0x7e') continue;
      const chargesL1 = receipt.l1Fee !== undefined && receipt.l1Fee !== null;
      if (chargesL1 !== (model === 'opStack')) {
        return {
          refusal: {
            code: 'FEE_MODEL_UNSUPPORTED',
            detail: `the record says ${model}, but a recent receipt ${chargesL1 ? 'carries' : 'carries no'} L1 data fee`,
          },
          note: '',
        };
      }
      return { refusal: null, note: `a recent receipt agrees with ${model}` };
    }
    return { refusal: null, note: `no transaction in the last ${RECEIPT_LOOKBACK_BLOCKS} blocks, fee model not compared` };
  } catch (err) {
    return { refusal: null, note: `fee model not compared (${redactedError(err, { stack: false }).slice(0, 120)})` };
  }
}

/** One run over every network the keeper is configured for. */
export async function runGasReadiness(deps: GasReadinessDeps): Promise<number> {
  const { env } = buildHostEnv(deps.vars());
  const resolved = await resolveEnv(env);
  const chains = getChainConfigs(resolved);
  if (chains.length === 0) {
    deps.log('[gas-readiness] no network is configured (no RPC with a deployment); nothing checked');
    return 1;
  }
  const clientFor = deps.clientFor ?? ((providers: ProviderList) => readClient(providers) as GasClient);
  const results = await Promise.all(
    chains.map(async (chain) => {
      const client = clientFor(chain.providers);
      const [refusal, model] = await Promise.all([
        gasPricingReadiness(client, chain.diamond as Address, chain.id),
        checkFeeModelAgainstReceipt(client, chain.id),
      ]);
      return { chain, refusal: refusal ?? model.refusal, note: model.note };
    }),
  );
  let failed = 0;
  for (const { chain, refusal, note } of results) {
    if (refusal) {
      failed += 1;
      deps.log(`[gas-readiness] ${chain.name} (chain ${chain.id}): NOT READY: ${refusal.code} (${refusal.detail})`);
    } else {
      deps.log(`[gas-readiness] ${chain.name} (chain ${chain.id}): READY (${note})`);
    }
  }
  return failed === 0 ? 0 : 1;
}
