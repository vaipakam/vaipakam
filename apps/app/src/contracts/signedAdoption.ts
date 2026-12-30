/**
 * The one call that adds an untracked balance to the vault's record, with the
 * owner's signature in it. It is built once, and both the network's check of
 * the signature and the transaction use that same call, so the check cannot
 * be about anything but what is sent.
 */
import type { Abi, Hex } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { isNodeFailure } from '../lib/errors';
import { withSettingsVersion, type DiamondStep } from './settingsVersion';

export interface SignedAdoption {
  account: Hex;
  kind: number;
  token: Hex;
  tokenId: bigint;
  amount: bigint;
  declaredSource: Hex;
  deadline: bigint;
  signature: Hex;
}

export function signedAdoptionStep(a: SignedAdoption, settingsVersion: bigint): DiamondStep {
  return withSettingsVersion(
    {
      functionName: 'adoptUntracked',
      args: [
        a.account, // this wallet's own vault
        a.kind,
        a.token,
        a.tokenId,
        a.amount,
        a.declaredSource,
        a.deadline,
        a.signature,
      ],
    },
    a.account,
    settingsVersion,
  );
}

/** The part of a viem client the check needs. */
export interface SignedStepClient {
  simulateContract(args: {
    address: Hex;
    abi: Abi;
    functionName: string;
    args: readonly unknown[];
    account: Hex;
  }): Promise<unknown>;
}

/**
 * Asks the network whether it would take `step` from `account`. Throws the
 * network's refusal, and any failure to build the call. Only a node that
 * could not be reached passes: the wallet's own check decides then.
 */
export async function checkSignedStep(
  client: SignedStepClient,
  diamond: Hex,
  step: DiamondStep,
  account: Hex,
): Promise<void> {
  try {
    await client.simulateContract({
      address: diamond,
      abi: DIAMOND_ABI_VIEM as Abi,
      functionName: step.functionName,
      args: step.args,
      account,
    });
  } catch (err) {
    if (!isNodeFailure(err)) throw err;
  }
}
