/**
 * #4988 — the owner's own send of an NFT to its own vault: the call, and
 * the checks of it that ask no prompt.
 *
 * What the send carries is `nftSendData`: nothing for a plain deposit into
 * a vault that was never loosened, the hash of the one commitment the send
 * authorizes (32 bytes), or that hash (zero for none) with the version of
 * the account's settings (64 bytes). The vault takes the token only from its
 * owner, sent by the owner.
 */
import { concat, numberToHex, parseAbi, zeroHash, type Abi } from 'viem';
import type { OwnStateClient } from '../../chain/ownRail';
import { refusalFromError } from '../eligibility/refusal';
import { simulateSteps, type StepCall } from '../tx/simulateSteps';
import { askAfter, type Asked } from '../tx/simulate';
import { readSettingsVersion, withSettingsVersion } from '../tx/settingsVersion';
import { createVaultCall } from '../vault/createVault';
import type { NftStake, NftWanted } from './nftStake';

type Hex = `0x${string}`;

const SEND_721 = parseAbi(['function safeTransferFrom(address from, address to, uint256 tokenId, bytes data)']) as Abi;
const SEND_1155 = parseAbi(['function safeTransferFrom(address from, address to, uint256 id, uint256 value, bytes data)']) as Abi;

/** What the send carries: the commitment it names (null for a plain deposit)
 *  and the version of the account's settings its owner was shown. Version 0
 *  is what a send that names none counts as, so it isn't written. */
export function nftSendData(commitment: Hex | null, version: bigint): Hex {
  if (version === 0n) return commitment ?? '0x';
  return concat([commitment ?? zeroHash, numberToHex(version, { size: 32 })]);
}

export function nftSendCall(w: NftWanted, from: Hex, vault: Hex, data: Hex): StepCall {
  return w.standard === 'erc721'
    ? { to: w.asset, abi: SEND_721, functionName: 'safeTransferFrom', args: [from, vault, w.tokenId, data] }
    : { to: w.asset, abi: SEND_1155, functionName: 'safeTransferFrom', args: [from, vault, w.tokenId, w.quantity, data] };
}

/** Whether the token itself lets its holder send it to the vault now. */
export type TransferProbe =
  | { kind: 'moves'; blockNumber: bigint }
  | { kind: 'refused'; reason: string; blockNumber: bigint }
  | { kind: 'unread'; reason: string }
  /** Nothing is sent: the token rests in the vault, or the wallet lacks it. */
  | { kind: 'not-asked' };

export interface SendCheck {
  transfer: TransferProbe;
  /** The protocol's answer to the action after the send; null when it was
   *  not reached (the send was refused) or could not be asked in sequence,
   *  in which case the caller's own dry run stands in for it. */
  action: Asked<unknown> | null;
}

/**
 * The send and what follows it, asked in one dry run before any prompt: the
 * vault's creation when there is none, the send, and the action the send
 * names. `vault` is the wallet's vault, or the address creating one gives.
 * Where the node cannot run steps in a row, the send alone is asked.
 */
export async function checkSend(own: OwnStateClient, diamond: Hex, s: NftStake, vault: Hex, commitment: Hex | null, action: StepCall | null): Promise<SendCheck> {
  // As the send states it. One that can't be read counts as 0: the vault
  // then refuses by name if it was ever loosened.
  const version = await own.read((c) => readSettingsVersion(c, diamond, own.account)).then((x) => x.value, () => 0n);
  const create: StepCall[] = s.vault === null ? [{ to: diamond, ...createVaultCall(own.account), args: [own.account] }] : [];
  const send = nftSendCall(s, own.account, vault, nftSendData(commitment, version));
  const named = action === null ? null : withSettingsVersion(action, own.account, version);
  const steps = [...create, send, ...(action !== null && named !== null ? [{ to: action.to, abi: named.abi, functionName: named.functionName, args: named.args ?? [] }] : [])];
  const sendAt = create.length;
  const answer = await simulateSteps(own, steps, { blockNumber: s.blockNumber });
  const moves: TransferProbe = { kind: 'moves', blockNumber: s.blockNumber };
  if (answer.kind === 'passes') return { transfer: moves, action: action ? { kind: 'answered', value: answer.logs[sendAt + 1] } : null };
  if (answer.kind === 'reverted') {
    if (answer.step > sendAt) return { transfer: moves, action: { kind: 'reverted', error: answer.error } };
    return { transfer: { kind: 'refused', reason: refusalFromError(answer.error).reason, blockNumber: s.blockNumber }, action: null };
  }
  const alone = await askAfter(own, s.blockNumber, (c) =>
    c.simulateContract({ address: send.to, abi: send.abi, functionName: send.functionName, args: send.args, account: own.account, blockNumber: s.blockNumber }),
  );
  if (alone.kind === 'answered') return { transfer: moves, action: null };
  if (alone.kind === 'reverted') return { transfer: { kind: 'refused', reason: refusalFromError(alone.error).reason, blockNumber: s.blockNumber }, action: null };
  return { transfer: { kind: 'unread', reason: alone.reason }, action: null };
}
