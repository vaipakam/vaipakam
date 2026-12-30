/**
 * #4988 — the send half of a flow that sets an NFT aside, or deposits one
 * (RB-FUNDS): the owner sends its own token to its own vault, and nothing is
 * approved. A send that names a commitment stands in place of the signature
 * for it, so the action that follows needs no other proof.
 *
 * The vault is there before the token leaves the wallet. A vault's address
 * is known before the vault exists, and a token sent to an address with no
 * contract runs no check at all, so the vault is created first, and both
 * the protocol's record of it and its code are read back at or after the
 * block it was created in.
 *
 * Where the token goes is not the node's word alone: the address is worked
 * out from the app's own record of the network too, and any difference stops
 * the flow before the wallet is asked.
 *
 * What the send did is read from its own receipt. One that could not be
 * read is stated with its hash, and nothing is sent after it.
 */
import { parseEventLogs, type Abi, type Log } from 'viem';
import type { Config } from 'wagmi';
import { VaultCommitmentsABI } from '@vaipakam/contracts/abis';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess } from '../copy/useCopy';
import { refusalFromError, StatedRefusal } from '../eligibility/refusal';
import { quantityMoved, tokenMoved } from '../nft/nft';
import { nftRoute, nftStakeKey, readNftStake, type NftRoute, type NftStake } from '../nft/nftStake';
import { nftSendCall, nftSendData } from '../nft/nftSendCall';
import { readVault } from '../offers/reads';
import { createVaultCall } from '../vault/createVault';
import { checkOwnVault } from '../vault/ownVault';
import { waitForSentReceipt } from './accountWallet';
import { missing, type LegOutcome } from './outcome';
import { sendWrite } from './send';
import { shownSettingsVersion } from './settingsVersion';

type Hex = `0x${string}`;

export interface NftSendDeps {
  own: OwnStateClient;
  config: Config;
  chainId: number;
  diamond: Hex;
  copy: Pick<CopyAccess, 'text' | 'format'>;
  /** The token as the page names it ("Test NFT #7"). */
  tokenName: string;
  /** Names the next wallet prompt, in the flow's own step count. */
  say: (what: string) => void;
}

export interface NftSend {
  /** Reads the token again and stops when what the review stood on moved;
   *  then makes sure the vault exists, creating it when the review said it
   *  would. Resolves with the vault, on chain, and the block it was read at
   *  or created in. */
  ready: (reviewed: NftStake, route?: (s: NftStake) => NftRoute) => Promise<{ vault: Hex; since: bigint }>;
  /** Asks the wallet for the send, naming `commitment` when it is for one,
   *  and resolves with its hash. */
  submit: (s: NftStake, vault: Hex, commitment: Hex | null) => Promise<Hex>;
  /** The send, waited for and proven by its own logs. Resolves with the
   *  block it landed in. */
  sendAndWait: (s: NftStake, vault: Hex, commitment: Hex) => Promise<bigint>;
}

const ZERO = /^0x0{40}$/i;

const refuse = (code: string, reason: string) => new StatedRefusal({ code, reason, reopensAt: null, remedy: null });

export function nftSend(d: NftSendDeps): NftSend {
  const { own, config, chainId, diamond, copy } = d;
  const { text, format } = copy;
  const account = own.account;

  /** The vault the protocol records for the wallet, once its contract is on
   *  chain, read no earlier than block `since`; null otherwise. */
  const liveVault = (since: bigint) =>
    own
      .read(async (c) => {
        const head = await c.getBlockNumber({ cacheTime: 0 });
        const blockNumber = head < since ? since : head;
        const vault = await readVault(c, diamond, account, { blockNumber });
        if (ZERO.test(vault)) return null;
        const code = await c.getCode({ address: vault, blockNumber });
        return code !== undefined && code !== '0x' ? vault : null;
      })
      .then((x) => x.value);

  /** Stops unless the address is this wallet's own vault, by the app's own
   *  record of the network. */
  function mustBeOwn(vault: Hex): Hex {
    const check = checkOwnVault(chainId, diamond, account, vault);
    if (check === 'other') throw refuse('VaultAddressDiffers', text('nftSend.vaultDiffers'));
    if (check === 'unknown') throw refuse('VaultAddressUnknown', text('nftSend.vaultUnchecked'));
    return vault;
  }

  /** Waits for a step that must land before the next one is asked. */
  async function landed(hash: Hex, unread: 'nftSend.unread' | 'nftSend.vaultUnread', failed: 'nftSend.failed' | 'nftSend.vaultFailed') {
    let receipt;
    try {
      receipt = await waitForSentReceipt(config, hash, chainId);
    } catch (e) {
      throw refuse('StepUnread', `${format(unread, { hash, token: d.tokenName })} ${refusalFromError(e).reason}`);
    }
    if (receipt.status !== 'success') throw refuse('StepFailed', format(failed, { token: d.tokenName }));
    return receipt;
  }

  async function ready(reviewed: NftStake, route: (s: NftStake) => NftRoute = nftRoute): Promise<{ vault: Hex; since: bigint }> {
    const now = await own.read((c) => readNftStake(c, diamond, account, reviewed)).then((x) => x.value);
    if (nftStakeKey(now, route) !== nftStakeKey(reviewed, route)) throw refuse('NftMoved', text('nftSend.moved'));
    if (now.vault !== null) mustBeOwn(now.vault);
    // Asked before the first prompt, not between two.
    await shownSettingsVersion(own, diamond);
    if (now.vault !== null) {
      const vault = await liveVault(now.blockNumber);
      if (vault === null) throw refuse('VaultUnread', text('nftSend.vaultMissing'));
      return { vault: mustBeOwn(vault), since: now.blockNumber };
    }
    d.say(text('nftSend.stepVault'));
    const hash = await sendWrite(config, { address: diamond, ...createVaultCall(account), chainId, account });
    const receipt = await landed(hash, 'nftSend.vaultUnread', 'nftSend.vaultFailed');
    const vault = await liveVault(receipt.blockNumber);
    if (vault === null) throw refuse('VaultUnread', text('nftSend.vaultMissing'));
    return { vault: mustBeOwn(vault), since: receipt.blockNumber };
  }

  /** The send adds to the vault, so it states the version of the settings the
   *  user was shown, and one they weren't told about stops it once. */
  async function submit(s: NftStake, vault: Hex, commitment: Hex | null): Promise<Hex> {
    mustBeOwn(vault);
    const version = await shownSettingsVersion(own, diamond);
    const { to, ...call } = nftSendCall(s, account, vault, nftSendData(commitment, version));
    d.say(format('nftSend.step', { token: d.tokenName }));
    return sendWrite(config, { address: to, ...call, chainId, account });
  }

  async function sendAndWait(s: NftStake, vault: Hex, commitment: Hex): Promise<bigint> {
    const hash = await submit(s, vault, commitment);
    const receipt = await landed(hash, 'nftSend.unread', 'nftSend.failed');
    if (!nftArrived(receipt.logs, s, account, vault)) throw refuse('NftNotArrived', format('nftSend.notArrived', { token: d.tokenName, hash }));
    return receipt.blockNumber;
  }

  return { ready, submit, sendAndWait };
}

/** Whether a receipt's own logs show the whole stake moving from `from` to
 *  the vault. */
export function nftArrived(logs: Parameters<typeof tokenMoved>[0], s: Pick<NftStake, 'standard' | 'asset' | 'tokenId' | 'quantity'>, from: Hex, vault: Hex): boolean {
  return s.standard === 'erc721' ? tokenMoved(logs, s.asset, s.tokenId, from, vault) : quantityMoved(logs, s.asset, s.tokenId, from, vault) === s.quantity;
}

/** What the finish card says of a send that landed before an action that
 *  did not: the token is in the vault, set aside for nothing. */
export function nftRestingLegs(tokenName: string | null, copy: Pick<CopyAccess, 'format'>): LegOutcome[] {
  return tokenName === null ? [] : [{ status: 'done', label: copy.format('nftSend.legResting', { token: tokenName }) }];
}

/** A stop's reason, with where the NFT is when its send had landed. */
export function nftStopReason(reason: string, tokenName: string | null, copy: Pick<CopyAccess, 'format'>): string {
  return tokenName === null ? reason : `${reason} ${copy.format('nftSend.resting', { token: tokenName })}`;
}

/** Whether a receipt's logs show `vault` using a commitment: the set-aside
 *  the action itself made. The token's own move is in the send's receipt,
 *  or happened before this flow. */
export function commitmentUsed(logs: readonly Log[], vault: Hex): boolean {
  return parseEventLogs({ abi: VaultCommitmentsABI as Abi, eventName: 'CommitmentUsed', logs: logs as Log[] }).some((l) => l.address.toLowerCase() === vault.toLowerCase());
}

/** What the finish card says of the NFT once the action confirmed: the send
 *  (the action could not have passed without it) and the set-aside, read
 *  from the action's own logs. `vault` is null when it could not be read. */
export function nftAsideLegs(reviewed: NftStake, logs: readonly Log[], vault: Hex | null, label: string, tokenName: string, copy: Pick<CopyAccess, 'text' | 'format'>): LegOutcome[] {
  if (vault === null) return [{ status: 'unknown', label, reason: copy.text('accept.vaultUnknown') }];
  if (!commitmentUsed(logs, vault)) return [missing(label, copy.format('nftSend.notSetAside', { token: tokenName }))];
  const sent: LegOutcome[] = nftRoute(reviewed).kind === 'send' ? [{ status: 'done', label: copy.format('nftSend.legSent', { token: tokenName }) }] : [];
  return [...sent, { status: 'done', label }];
}
