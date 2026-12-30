/**
 * An NFT enters a vault only by its owner's own send (`VaultNftArrival`).
 *
 * There is no approval and no pull: the wallet that holds the NFT transfers
 * it to its own vault, and the vault books it in that same transfer. The
 * send's data says what it is for:
 *
 * - nothing named: the NFT is simply added and stays free in the vault;
 * - one commitment named: the send is also the owner's proof of that one
 *   commitment (a rental listing), so the post needs no signature. On a
 *   protected account it is the only way to list an NFT;
 * - and, in either case, the version of the vault's settings the owner was
 *   shown, once those were ever loosened.
 *
 * The vault must exist first: an NFT sent to an address without the vault's
 * code would arrive there without being booked. {@link ensureOwnVault} is
 * asked before every send, and {@link sendNftToVault} refuses an address that
 * is not the wallet's recorded vault with code.
 *
 * A step that lists an NFT is two transactions, so the second may fail after
 * the first ran. The NFT is then free in the owner's vault, never lost and
 * never committed to anything else; the screen says so.
 */
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import { parseAbi, type Abi, type Address, type PublicClient } from 'viem';
import { VaipakamVaultImplementationABI, VaultNftArrivalABI } from '@vaipakam/contracts/abis';
import { nftSendData, type VaultCommitment } from '@vaipakam/lib/offerPostCommitment';
import { AssetType } from '../lib/types';
import { copy } from '../content/copy';
import { useActiveChain } from '../chain/useActiveChain';
import type { ReadGeneration } from '../chainOnly/walletReads';
import { DIAMOND_ABI_VIEM, type useDiamondWrite } from './diamond';
import { isAddressLike } from './erc20';
import { readNftOwnershipLive, type NftStandard } from './nft';
import { readNotBefore } from './readNotBefore';
import { shownSettingsVersion } from './settingsVersion';

const ZERO = '0x0000000000000000000000000000000000000000';

type Write = ReturnType<typeof useDiamondWrite>['write'];

const ERC721_SEND = parseAbi(['function safeTransferFrom(address from, address to, uint256 tokenId, bytes data)']);
const ERC1155_SEND = parseAbi([
  'function safeTransferFrom(address from, address to, uint256 id, uint256 amount, bytes data)',
]);

/** One NFT, or a number of one ERC-1155 id. */
export interface NftUnits {
  contract: Address;
  standard: NftStandard;
  tokenId: bigint;
  quantity: bigint;
}

/** Where the NFT is, as far as adding or listing it goes. */
export type NftPlace =
  /** In the wallet: it can be sent to the vault. */
  | 'wallet'
  /** Free in the owner's vault: a signature can commit it. */
  | 'vault'
  /** Free in the vault of a protected account, which commits an NFT only by
   *  the send that brings it from the wallet. */
  | 'vault-protected'
  /** Neither the wallet nor the vault's free balance holds it. */
  | 'none';

export interface NftWhere {
  place: NftPlace;
  /** The wallet's own vault, or null when it has none yet. */
  vault: Address | null;
}

/** The vault the Diamond records for `owner`, or null. */
export async function readOwnVault(
  publicClient: PublicClient,
  diamond: Address,
  owner: Address,
  blockNumber?: bigint,
): Promise<Address | null> {
  const vault = (await publicClient.readContract({
    address: diamond,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'getUserVaultAddress',
    args: [owner],
    blockNumber,
  })) as Address;
  return vault.toLowerCase() === ZERO ? null : vault;
}

/** Where `nft` is now. Throws when a read it needs fails. */
export async function readNftWhere(
  publicClient: PublicClient,
  diamond: Address,
  owner: Address,
  nft: NftUnits,
): Promise<NftWhere> {
  const [inWallet, vault] = await Promise.all([
    readNftOwnershipLive({
      publicClient,
      contract: nft.contract,
      standard: nft.standard,
      tokenId: nft.tokenId.toString(),
      quantity: nft.quantity.toString(),
      owner,
    }),
    readOwnVault(publicClient, diamond, owner),
  ]);
  if (inWallet) return { place: 'wallet', vault };
  if (vault === null) return { place: 'none', vault };
  const free = (await publicClient.readContract({
    address: diamond,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'withdrawableNow',
    args: [owner, nft.standard, nft.contract, nft.tokenId],
  })) as bigint;
  if (free < nft.quantity) return { place: 'none', vault };
  const [enabled] = (await publicClient.readContract({
    address: vault,
    abi: VaipakamVaultImplementationABI as Abi,
    functionName: 'protectionState',
  })) as readonly [boolean];
  return { place: enabled ? 'vault-protected' : 'vault', vault };
}

/** {@link readNftWhere} for a form. `undefined` while loading; an address or
 *  a token that cannot be read is an error. */
export function useNftWhere(contract: string, standard: NftStandard, tokenId: string, quantity: string) {
  const { address, walletChain } = useActiveChain();
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const units = quantity === '' ? '1' : quantity;
  const formOk = isAddressLike(contract) && /^\d+$/.test(tokenId) && /^\d+$/.test(units);
  return useQuery({
    queryKey: [
      'nftWhere',
      walletChain?.chainId,
      contract.toLowerCase(),
      standard,
      tokenId,
      units,
      address?.toLowerCase(),
    ],
    enabled: formOk && Boolean(address && publicClient && walletChain),
    queryFn: () =>
      readNftWhere(publicClient!, walletChain!.diamondAddress, address as Address, {
        contract: contract as Address,
        standard,
        tokenId: BigInt(tokenId),
        quantity: standard === AssetType.ERC721 || BigInt(units) === 0n ? 1n : BigInt(units),
      }),
  });
}

/**
 * The wallet's own vault, created first when it has none (one transaction).
 * Read again at the block the creation mined in, so a node behind it never
 * answers for the time before.
 */
export async function ensureOwnVault(opts: {
  flow: ReadGeneration;
  write: Write;
  publicClient: PublicClient;
  diamond: Address;
  owner: Address;
  /** Called immediately before the creation is asked for. */
  onPrompt?: () => void;
}): Promise<Address> {
  const { flow, write, publicClient, diamond, owner } = opts;
  const known = await readOwnVault(publicClient, diamond, owner);
  if (known) return known;
  opts.onPrompt?.();
  const { receipt } = await write(flow, 'getOrCreateUserVault', [owner]);
  const read = await readNotBefore(publicClient, receipt.blockNumber, (head) =>
    readOwnVault(publicClient, diamond, owner, head),
  );
  if (!read?.value) throw new Error(copy.nftSend.vaultUnread);
  return read.value;
}

/**
 * The owner's own send of `nft` from its wallet to its vault, naming
 * `commitment` when the send is also the proof of one. Returns the mined
 * hash. Anything the vault or the platform refuses undoes the whole transfer,
 * so the NFT stays in the wallet.
 */
export async function sendNftToVault(opts: {
  flow: ReadGeneration;
  write: Write;
  publicClient: PublicClient;
  chainId: number;
  diamond: Address;
  owner: Address;
  vault: Address;
  nft: NftUnits;
  commitment: VaultCommitment | null;
  /** Called immediately before the send is asked for. */
  onPrompt?: () => void;
}): Promise<`0x${string}`> {
  const { flow, write, publicClient, chainId, diamond, owner, vault, nft, commitment } = opts;
  const [recorded, code, version] = await Promise.all([
    readOwnVault(publicClient, diamond, owner),
    publicClient.getCode({ address: vault }),
    shownSettingsVersion({ reader: publicClient, diamond, chainId, account: owner }),
  ]);
  if (recorded?.toLowerCase() !== vault.toLowerCase() || !code || code === '0x') {
    throw new Error(copy.nftSend.vaultUnread);
  }
  const data = nftSendData(commitment, version);
  opts.onPrompt?.();
  const { hash } =
    nft.standard === AssetType.ERC721
      ? await write(flow, 'safeTransferFrom', [owner, vault, nft.tokenId, data], {
          target: { address: nft.contract, abi: ERC721_SEND },
        })
      : await write(flow, 'safeTransferFrom', [owner, vault, nft.tokenId, nft.quantity, data], {
          target: { address: nft.contract, abi: ERC1155_SEND },
        });
  return hash;
}

/** Whether the send that named `commitment` still stands for it: the vault
 *  has it unused, and the NFT has not left since. */
export async function nftSendCounts(
  publicClient: PublicClient,
  vault: Address,
  commitment: `0x${string}`,
  contract: Address,
): Promise<boolean> {
  const [, , counts] = (await publicClient.readContract({
    address: vault,
    abi: VaultNftArrivalABI as Abi,
    functionName: 'nftSendOf',
    args: [commitment, contract],
  })) as readonly [bigint, bigint, boolean];
  return counts;
}
