/**
 * #4321 — reads what {@link networkFeeView} needs for one prepared step:
 * the step's gas estimate from the connected wallet, the network's current
 * gas price, and the protocol's unit-of-account values of the fee and of the
 * loan amount. Each read that fails is null, never a guess; the view decides
 * what that means. A refused estimate (the step would fail if sent now) is
 * reported with its decoded reason and no fee. Re-read every 30 seconds while
 * the card is open, since the fee level moves.
 */
import { useQuery } from '@tanstack/react-query';
import type { Abi } from 'viem';
import { usePublicClient } from 'wagmi';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { getDeployment } from '@vaipakam/contracts/deployments';
import { useActiveChain } from '../chain/useActiveChain';
import { submitErrorText } from '../lib/errors';
import { feeWeiOf, networkFeeView, valuesCoinThroughWeth, type NetworkFeeView } from './networkFee';

/** The step whose fee is estimated: the same call the step's button sends. */
export interface NetworkFeeStep {
  functionName: string;
  args: readonly unknown[];
  /** Another contract than the Diamond, as `useDiamondWrite` takes it. */
  target?: { address: `0x${string}`; abi: Abi };
  /** The loan amount the share is taken of: its asset and raw amount. */
  loan: { asset: `0x${string}`; amount: bigint } | null;
  /** An accept carries the acceptor's signed terms: the time (unix
   *  seconds) after which that signature no longer works. */
  signedUntil?: bigint;
  /** One send that changes several loans: how many (the amount is then
   *  their outstanding principal together). */
  loanCount?: number;
}

const REFRESH_MS = 30_000;

function stepKey(step: NetworkFeeStep): string {
  return JSON.stringify(step, (_k, v) => (typeof v === 'bigint' ? `${v}n` : v));
}

/**
 * `undefined` while the first reading is in flight; otherwise the view.
 * `step` null (the step is not ready to send) reads nothing.
 */
export function useNetworkFee(step: NetworkFeeStep | null): NetworkFeeView | undefined {
  const { walletChain, address } = useActiveChain();
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const q = useQuery({
    queryKey: ['networkFee', walletChain?.chainId, address, step ? stepKey(step) : null],
    enabled: step !== null && publicClient !== undefined && walletChain !== undefined && !!address,
    refetchInterval: REFRESH_MS,
    staleTime: REFRESH_MS,
    queryFn: async (): Promise<NetworkFeeView> => {
      const client = publicClient!;
      const chain = walletChain!;
      const s = step!;
      const [estimate, gasPriceWei] = await Promise.all([
        client
          .estimateContractGas({
            address: s.target?.address ?? chain.diamondAddress,
            abi: s.target?.abi ?? DIAMOND_ABI_VIEM,
            functionName: s.functionName,
            args: s.args as unknown[],
            account: address!,
          })
          .then(
            (gas) => ({ ok: true as const, gas }),
            (err: unknown) => ({ ok: false as const, err }),
          ),
        client.getGasPrice().catch(() => null),
      ]);
      if (!estimate.ok) return { kind: 'refused', reason: submitErrorText(estimate.err) };
      const gasUnits = estimate.gas;
      const feeWei = feeWeiOf(gasUnits, gasPriceWei);
      const weth = getDeployment(chain.chainId)?.weth;
      const value = (asset: `0x${string}`, amount: bigint, roundUp: boolean) =>
        client
          .readContract({
            address: chain.diamondAddress,
            abi: DIAMOND_ABI_VIEM,
            functionName: 'getNumeraireValue',
            args: [asset, amount, roundUp],
          })
          .then((v) => (typeof v === 'bigint' ? v : null))
          .catch(() => null);
      const [feeValueWad, loanValueWad] = await Promise.all([
        feeWei !== null && valuesCoinThroughWeth(chain.nativeGasSymbol, weth)
          ? value(weth as `0x${string}`, feeWei, true)
          : Promise.resolve(null),
        s.loan ? value(s.loan.asset, s.loan.amount, false) : Promise.resolve(null),
      ]);
      return networkFeeView({ gasUnits, gasPriceWei, feeValueWad, loanValueWad });
    },
  });
  if (step === null) return undefined;
  return q.isLoading ? undefined : (q.data ?? { kind: 'unknown' });
}
