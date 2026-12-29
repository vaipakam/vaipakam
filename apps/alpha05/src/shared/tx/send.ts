/**
 * The one way this app sends a contract write (RB-GAS). Every write is sent
 * with a gas limit taken from a fresh estimate plus the margin every sender in
 * the repository uses (`@vaipakam/lib/gasLimit`), never with the node's bare
 * estimate.
 *
 * Why: an estimate is the LOWEST limit that works in the latest block, and
 * the write mines in a later one. A call whose cost moves with the clock (an
 * oracle read, a rate limiter that refills with time) then needs a little
 * more, and at a zero-margin limit a nested call runs out of gas and the
 * whole write reverts with no reason. The connected app met exactly that on
 * an accept a block after its estimate. Unused gas is not charged, so the
 * margin costs nothing when it is not needed.
 *
 * The estimate is asked of the wallet's own provider first (the node the
 * write is sent through), then of the app's own endpoints. When the call
 * reverts on estimation, or no source can estimate it, no limit is set and
 * the wallet estimates as it always did: it then reports the same refusal,
 * which is what the error surfaces read. A limit the caller set on purpose
 * (a batch whose estimate is taken on a stricter form) is kept as given.
 *
 * A step that adds to the sender's own vault goes out with the version of
 * the vault's settings stated before it (`./settingsVersion`).
 */
import type { Abi, ContractFunctionArgs, ContractFunctionName } from 'viem';
import { estimateContractGas, readContract } from 'viem/actions';
import type { Config } from 'wagmi';
import { getConnectorClient, writeContract, type WriteContractParameters, type WriteContractReturnType } from 'wagmi/actions';
import { gasLimitFromEstimate } from '@vaipakam/lib/gasLimit';
import { isRevert } from './simulate';
import { assertLiveWallet } from './walletGuard';
import { recordSentKind, requireAccountCode, sendsAccountTxIds } from './accountWallet';
import { requireKnownDelegationFor } from './delegation';
import { provesNotSent, SubmissionUnknown } from './submission';
import { copy } from '../../content/copy';
import { refusalFromError } from '../eligibility/refusal';
import { settingsNamed, settingsStepKind, type SettingsReader } from './settingsVersion';

/** One way of asking for the estimate, tried in order. */
export type GasEstimator = () => Promise<bigint>;

/**
 * The gas limit to send with: the first estimate any source gives, plus the
 * margin. `undefined` (the wallet estimates) when the call reverts on
 * estimation, since every later source would say the same, or when no
 * source could estimate it at all. `onRevert` is told the revert.
 */
export async function gasLimitThrough(estimators: readonly GasEstimator[], onRevert?: (e: unknown) => void): Promise<bigint | undefined> {
  for (const estimate of estimators) {
    try {
      return gasLimitFromEstimate(await estimate());
    } catch (e) {
      if (isRevert(e)) {
        onRevert?.(e);
        return undefined;
      }
    }
  }
  return undefined;
}

/**
 * The gas limit for a call whose settings version is stated. When the vault
 * was loosened between that read and the estimate (`SettingsChanged`),
 * `rename` states the live version and the limit is asked for once more.
 * Null for a step the user must be told about first, which is not repeated.
 */
export async function limitNamed<C>(
  call: C,
  estimate: (call: C, onRevert?: (e: unknown) => void) => Promise<bigint | undefined>,
  rename: (() => Promise<C>) | null,
): Promise<{ call: C; gas: bigint | undefined }> {
  let moved = false;
  const gas = await estimate(call, (e) => {
    moved = refusalFromError(e).code === 'SettingsChanged';
  });
  if (!moved || rename === null) return { call, gas };
  const again = await rename();
  return { call: again, gas: await estimate(again) };
}

type Mutability = 'nonpayable' | 'payable';

/**
 * Send a contract write with a margined gas limit. Same parameters and
 * result as wagmi's `writeContract`; it is the only caller of it outside
 * the held protection files (eslint `no-restricted-imports`).
 */
export async function sendWrite<
  config extends Config,
  const abi extends Abi | readonly unknown[],
  functionName extends ContractFunctionName<abi, Mutability>,
  args extends ContractFunctionArgs<abi, Mutability, functionName>,
  chainId extends config['chains'][number]['id'],
>(config: config, parameters: WriteContractParameters<abi, functionName, args, config, chainId>): Promise<WriteContractReturnType> {
  // A loose view of the request for the estimate; the call itself keeps
  // wagmi's typing.
  const asked = parameters as unknown as {
    gas?: bigint;
    address: `0x${string}`;
    abi: Abi;
    functionName: string;
    args?: readonly unknown[];
    value?: bigint;
    account?: `0x${string}`;
    chainId?: number;
  };
  // #1691: never prompt for a wallet or network other than the one named.
  let p = asked;
  let renamed: (() => Promise<typeof asked>) | null = null;
  if (asked.account !== undefined && asked.chainId !== undefined) {
    const { chainId, account } = asked;
    assertLiveWallet(config, chainId, account);
    await requireAccountCode(config, chainId, account);
    // #3434: no prompt for a wallet delegated to a contract not confirmed here.
    await requireKnownDelegationFor(config, chainId, account);
    // A step that adds to the wallet's own vault states its settings version.
    const readerOf = (client: Parameters<typeof readContract>[0]) => ({ readContract: (args: Parameters<typeof readContract>[1]) => readContract(client, args) }) as SettingsReader;
    const where = {
      diamond: asked.address,
      chainId,
      account,
      readers: [async () => readerOf(await getConnectorClient(config, { chainId, assertChainId: false })), async () => readerOf(config.getClient({ chainId }))],
    };
    const withNamed = async () => {
      const named = await settingsNamed(asked, where);
      return named === asked ? asked : { ...asked, ...named };
    };
    p = await withNamed();
    if (settingsStepKind(asked) === 'names') renamed = withNamed;
  }
  // The kind of id the wallet returns, read before its prompt opens, so the
  // step is followed by the wallet that sent it whatever happens to the
  // connection while the prompt is open.
  const kind = { viaAccount: sendsAccountTxIds(config), account: p.account };
  const sent = (hash: WriteContractReturnType) => {
    recordSentKind(hash, kind);
    return hash;
  };
  // Everything before this point ends with nothing sent. From here the wallet
  // has the step, and only an error that proves it was not sent says so.
  const ask = (params: typeof parameters) =>
    writeContract(config, params).then(sent, (e: unknown) => {
      if (provesNotSent(e)) throw e;
      throw new SubmissionUnknown(copy.flow.submissionUnknown.text.replace('{{detail}}', shortDetail(e)), e);
    });
  if (p.gas !== undefined) return ask(p as unknown as typeof parameters);
  type Estimate = Parameters<typeof estimateContractGas>[1];
  const estimate = (q: typeof asked, onRevert?: (e: unknown) => void) => {
    const request = { address: q.address, abi: q.abi, functionName: q.functionName, args: q.args, value: q.value };
    return gasLimitThrough(
      [
        async () => {
          const wallet = await getConnectorClient(config, { chainId: q.chainId, assertChainId: false });
          return estimateContractGas(wallet, { ...request, account: q.account ?? wallet.account } as Estimate);
        },
        async () => {
          if (!q.account) throw new Error('no account to estimate as');
          return estimateContractGas(config.getClient({ chainId: q.chainId }), { ...request, account: q.account } as Estimate);
        },
      ],
      onRevert,
    );
  };
  const { call, gas } = await limitNamed(p, estimate, renamed);
  p = call;
  return ask({ ...p, gas } as unknown as typeof parameters);
}

/** The wallet's own words, first line only. */
function shortDetail(e: unknown): string {
  const said = e as { shortMessage?: unknown; message?: unknown } | null;
  const words = typeof said?.shortMessage === 'string' ? said.shortMessage : typeof said?.message === 'string' ? said.message : String(e);
  return (words.split('\n')[0] ?? '').slice(0, 160).replace(/\.$/, '');
}
