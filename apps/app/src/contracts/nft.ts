/**
 * Minimal NFT surface for the rental flows: ownership checks (so the
 * checklist can say "you own this NFT" before any gas is spent) and
 * the collection-level approval the Diamond needs to pull the NFT
 * into vault custody at offer creation.
 */
import { parseAbi, zeroAddress } from 'viem';
import { ownerHasPendingTx, settled, TxNotSettledError, type SettledTx } from './ownReceipt';
import type { PublicClient, TransactionReceipt, WalletClient } from 'viem';
import { useQuery } from '@tanstack/react-query';
import { usePublicClient, useReadContract } from 'wagmi';
import { useActiveChain } from '../chain/useActiveChain';
import { AssetType } from '../lib/types';
import { isAddressLike } from './erc20';
import {
  assertFiguresReadThroughWallet,
  isStaleFlow,
  runInFlow,
  type ReadGeneration,
} from '../chainOnly/walletReads';
import {
  flowApprovalSettled,
  noteFlowApproval,
  noteStandingApproval,
  type ApprovalWhat,
} from '../chainOnly/standingApprovals';
import { holdApproval, type ApprovalFlow } from './approvalFlow';
import { isChainOnlyBuild } from '../lib/endpoints';
import { publishReceiptInvalidationGlobal } from '../chain/receiptSync';

const NFT_ABI = parseAbi([
  'function ownerOf(uint256 tokenId) view returns (address)',
  'function balanceOf(address account, uint256 id) view returns (uint256)',
  'function isApprovedForAll(address owner, address operator) view returns (bool)',
  'function setApprovalForAll(address operator, bool approved)',
  'function getApproved(uint256 tokenId) view returns (address)',
  'function approve(address to, uint256 tokenId)',
  'function supportsInterface(bytes4 interfaceId) view returns (bool)',
]);

/** ERC-165 interface id for IERC4907 (rentable-NFT user rights). */
const IERC4907_INTERFACE_ID = '0xad092b5c' as const;

export type NftStandard = typeof AssetType.ERC721 | typeof AssetType.ERC1155;

/** Does the connected wallet own (enough of) this NFT? `undefined`
 *  while loading, `null` when the contract/token can't be read (wrong
 *  address, wrong standard — the checklist reports that plainly). */
export function useNftOwnership(
  contract: string,
  standard: NftStandard,
  tokenId: string,
  quantity: string,
) {
  const { address, walletChain } = useActiveChain();
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const idValid = tokenId !== '' && /^\d+$/.test(tokenId);
  const enabled =
    isAddressLike(contract) && idValid && Boolean(address) && Boolean(publicClient);

  return useQuery({
    queryKey: [
      'nftOwnership',
      walletChain?.chainId,
      contract.toLowerCase(),
      standard,
      tokenId,
      quantity,
      address?.toLowerCase(),
    ],
    enabled,
    queryFn: async (): Promise<boolean | null> => {
      try {
        if (standard === AssetType.ERC721) {
          const owner = await publicClient!.readContract({
            address: contract as `0x${string}`,
            abi: NFT_ABI,
            functionName: 'ownerOf',
            args: [BigInt(tokenId)],
          });
          return owner.toLowerCase() === address!.toLowerCase();
        }
        const balance = await publicClient!.readContract({
          address: contract as `0x${string}`,
          abi: NFT_ABI,
          functionName: 'balanceOf',
          args: [address!, BigInt(tokenId)],
        });
        const needed = BigInt(quantity || '1');
        return balance >= (needed > 0n ? needed : 1n);
      } catch {
        return null;
      }
    },
  });
}

/** Does this ERC-721 collection implement IERC4907 (on-chain renter
 *  rights)? The vault rents non-4907 NFTs too — it keeps its own renter
 *  registry and only FORWARDS setUser when the collection supports it
 *  (VaipakamVaultImplementation.setUser) — so `false` is a heads-up,
 *  not a blocker: apps outside Vaipakam won't see the renter.
 *  `undefined` while loading, `null` when the read failed. */
export function useNftRentalSupport(contract: string, standard: NftStandard) {
  const { walletChain } = useActiveChain();
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const enabled =
    standard === AssetType.ERC721 && isAddressLike(contract) && Boolean(publicClient);

  return useQuery({
    queryKey: ['nftRentalSupport', walletChain?.chainId, contract.toLowerCase()],
    enabled,
    queryFn: async (): Promise<boolean | null> => {
      try {
        return await publicClient!.readContract({
          address: contract as `0x${string}`,
          abi: NFT_ABI,
          functionName: 'supportsInterface',
          args: [IERC4907_INTERFACE_ID],
        });
      } catch {
        // ERC-721 mandates ERC-165, so a revert usually means "no such
        // method" → effectively unsupported; transport failures land
        // here too, so report "couldn't check" rather than a hard no.
        return null;
      }
    },
  });
}

/** LIVE ownership re-read for submit paths — the checklist's cached
 *  query can be stale if the NFT was transferred/sold after review.
 *  Throws on transport failure (fail closed: nothing has been sent
 *  yet, so blocking on an unreadable chain is free). */
export async function readNftOwnershipLive(opts: {
  publicClient: PublicClient;
  contract: `0x${string}`;
  standard: NftStandard;
  tokenId: string;
  quantity: string;
  owner: `0x${string}`;
}): Promise<boolean> {
  const { publicClient, contract, standard, tokenId, quantity, owner } = opts;
  if (standard === AssetType.ERC721) {
    const current = await publicClient.readContract({
      address: contract,
      abi: NFT_ABI,
      functionName: 'ownerOf',
      args: [BigInt(tokenId)],
    });
    return current.toLowerCase() === owner.toLowerCase();
  }
  const balance = await publicClient.readContract({
    address: contract,
    abi: NFT_ABI,
    functionName: 'balanceOf',
    args: [owner, BigInt(tokenId)],
  });
  const needed = BigInt(quantity || '1');
  return balance >= (needed > 0n ? needed : 1n);
}

/** Grant the Diamond collection-level transfer approval when it
 *  doesn't already have it (both 721 and 1155 use the same surface). */
/**
 * The step's approval runs inside its flow (Codex #4636 r13): refused at once
 * when the step started before a read-again.
 */
export async function ensureNftApproval(
  opts: Parameters<typeof ensureNftApprovalInFlow>[0],
): ReturnType<typeof ensureNftApprovalInFlow> {
  return runInFlow(opts.flow, () => ensureNftApprovalInFlow(opts));
}

async function ensureNftApprovalInFlow(opts: {
  /** The user's step (`withApprovals`): the approval is recorded on it, and
   *  every send this helper makes is refused once its figures are stale. */
  flow: ApprovalFlow;
  publicClient: PublicClient;
  walletClient: WalletClient;
  contract: `0x${string}`;
  owner: `0x${string}`;
  operator: `0x${string}`;
  /** Called immediately before the setApprovalForAll prompt (skipped
   *  entirely when the collection is already approved) — drives the
   *  "step x of y" submit-progress label (#1037). */
  onPrompt?: () => void;
  /** AWAITED right before the prompt, and may THROW to stop the step: the
   *  checks the opening makes, asked again before the wallet is. */
  beforeEachApprove?: () => Promise<void>;
}): Promise<void> {
  const { publicClient, walletClient, contract, owner, operator, onPrompt } = opts;
  const already = await publicClient.readContract({
    address: contract,
    abi: NFT_ABI,
    functionName: 'isApprovedForAll',
    args: [owner, operator],
  });
  if (already) return;
  await opts.beforeEachApprove?.();
  onPrompt?.();
  assertFiguresReadThroughWallet(walletClient, opts.flow);
  const hash = await walletClient.writeContract({
    address: contract,
    abi: NFT_ABI,
    functionName: 'setApprovalForAll',
    args: [operator, true],
    account: owner,
    chain: walletClient.chain,
  });
  noteNftApproval(opts.flow, publicClient, walletClient, { kind: 'nftOperator' }, contract, owner, operator);
  await holdNftApproval(opts.flow, publicClient, walletClient, { what: { kind: 'nftOperator' }, contract, owner, spender: operator }, zeroAddress, hash)();
}

/**
 * #4730 — in the chain-only copy, remember an NFT approval against the step
 * that sent it, as `ensureAllowance` does for an ERC-20 one: if the fence
 * refuses the step's next send, the approval stays in force and the new
 * screen must say so (`StandingApprovalNotice`). Called as soon as the
 * approval is submitted, before its receipt.
 */
function noteNftApproval(
  flow: ReadGeneration,
  publicClient: PublicClient,
  walletClient: WalletClient,
  what: Exclude<ApprovalWhat, { kind: 'erc20' }>,
  contract: `0x${string}`,
  owner: `0x${string}`,
  spender: `0x${string}`,
): void {
  if (!isChainOnlyBuild(import.meta.env)) return;
  const chainId = walletClient.chain?.id ?? publicClient.chain?.id;
  if (chainId === undefined) return;
  noteFlowApproval(flow, { ...what, chainId, token: contract, owner, spender }, isStaleFlow(flow));
}

/**
 * Records a submitted NFT approval on its step: how to put it back if nothing
 * used it. Returns the wait for the approval, which throws unless it ran.
 *
 * One outcome serves that wait and the put-back: viem follows a speed-up only
 * while the first transaction is still known, so an outcome once established
 * is kept and never asked for again.
 *
 * An operator approval goes back to off (it was off, or none was sent). A
 * token's approval goes back to `previous`, the address it named before: a
 * token names one address at a time, so approving it replaced that one.
 */
function holdNftApproval(
  flow: ApprovalFlow,
  publicClient: PublicClient,
  walletClient: WalletClient,
  approval: NftApprovalAt,
  previous: `0x${string}`,
  hash: `0x${string}`,
): () => Promise<void> {
  let mined: bigint | null = null;
  let known: SettledTx | null = null;
  const outcome = async (): Promise<SettledTx> => (known ??= await settled(publicClient, hash));
  const at = { ...approval.what, token: approval.contract, owner: approval.owner, spender: approval.spender };
  holdApproval(flow, {
    changed: () => true,
    lastMinedBlock: () => mined,
    putBack: async () => {
      const chainId = walletClient.chain?.id ?? publicClient.chain?.id;
      try {
        // Never assumed: the step may have stopped because the approval
        // itself did not run, or its result never arrived.
        const own = await outcome();
        if (own.ok) {
          mined = own.receipt.blockNumber;
          if (await ownerHasPendingTx(publicClient, approval.owner)) {
            throw new Error('Another transaction of this wallet is in flight.');
          }
          // Someone else's since, or already gone: nothing of ours is left.
          if (await nftApprovalInForceNotBefore(publicClient, approval, mined)) {
            mined = (await sendNftApprovalChange({ flow, publicClient, walletClient, approval, previous })).blockNumber;
          }
        }
        if (chainId !== undefined) flowApprovalSettled(flow, { ...at, chainId });
        return true;
      } catch {
        if (chainId !== undefined && isChainOnlyBuild(import.meta.env)) noteStandingApproval({ ...at, chainId });
        return false;
      }
    },
  });
  return async () => {
    const own = await outcome();
    if (!own.ok) throw new TxNotSettledError(own.reason, hash, 'The NFT approval');
    mined = own.receipt.blockNumber;
  };
}

/**
 * One ERC-721 token approved for `spender` (the deposit's approval): skipped
 * when the token is already approved for it, or the collection is. Runs
 * inside the step's flow, like `ensureNftApproval`.
 */
export async function ensureNftTokenApproval(opts: {
  flow: ApprovalFlow;
  publicClient: PublicClient;
  walletClient: WalletClient;
  contract: `0x${string}`;
  owner: `0x${string}`;
  spender: `0x${string}`;
  tokenId: bigint;
}): Promise<void> {
  return runInFlow(opts.flow, async () => {
    const { publicClient, walletClient, contract, owner, spender, tokenId } = opts;
    const approved = await publicClient.readContract({
      address: contract,
      abi: NFT_ABI,
      functionName: 'getApproved',
      args: [tokenId],
    });
    if (approved.toLowerCase() === spender.toLowerCase()) return;
    const all = await publicClient.readContract({
      address: contract,
      abi: NFT_ABI,
      functionName: 'isApprovedForAll',
      args: [owner, spender],
    });
    if (all) return;
    assertFiguresReadThroughWallet(walletClient, opts.flow);
    const hash = await walletClient.writeContract({
      address: contract,
      abi: NFT_ABI,
      functionName: 'approve',
      args: [spender, tokenId],
      account: owner,
      chain: walletClient.chain,
    });
    noteNftApproval(opts.flow, publicClient, walletClient, { kind: 'nftToken', tokenId }, contract, owner, spender);
    const approvalRan = holdNftApproval(opts.flow, publicClient, walletClient, { what: { kind: 'nftToken', tokenId }, contract, owner, spender }, approved, hash);
    // Only a successful run of this approval lets the step go on.
    await approvalRan();
  });
}

/** An NFT approval the standing-approval notice reads and removes (#4730). */
export interface NftApprovalAt {
  what: Exclude<ApprovalWhat, { kind: 'erc20' }>;
  contract: `0x${string}`;
  owner: `0x${string}`;
  spender: `0x${string}`;
}

/**
 * Is this NFT approval in force, read from the chain (at `blockNumber` when
 * given)? The operator approval reads `isApprovedForAll`; the token approval
 * reads `getApproved` and is in force only while it names the spender (a
 * transfer of the token clears it). Throws when the read fails.
 */
export async function readNftApprovalInForce(
  publicClient: PublicClient,
  a: NftApprovalAt,
  blockNumber?: bigint,
): Promise<boolean> {
  if (a.what.kind === 'nftOperator') {
    return publicClient.readContract({
      address: a.contract,
      abi: NFT_ABI,
      functionName: 'isApprovedForAll',
      args: [a.owner, a.spender],
      blockNumber,
    });
  }
  const approved = await publicClient.readContract({
    address: a.contract,
    abi: NFT_ABI,
    functionName: 'getApproved',
    args: [a.what.tokenId],
    blockNumber,
  });
  return approved.toLowerCase() === a.spender.toLowerCase();
}

/**
 * Removes an NFT approval (#4730): `setApprovalForAll(spender, false)` for an
 * operator approval, `approve(0x0, tokenId)` for a token approval. Sends
 * nothing and returns null when the approval reads as not in force. A send
 * whose own call did not run (cancelled, replaced, reverted), or whose
 * result the chain contradicts at the block it mined in, throws: the
 * approval is still standing. Returns the mined hash.
 */
export async function revokeNftApproval(opts: {
  flow: ReadGeneration;
  publicClient: PublicClient;
  walletClient: WalletClient;
  approval: NftApprovalAt;
}): Promise<`0x${string}` | null> {
  const { publicClient, approval } = opts;
  if (!(await readNftApprovalInForce(publicClient, approval))) return null;
  return (await sendNftApprovalChange({ ...opts, previous: zeroAddress })).transactionHash;
}

/**
 * Is it in force now, asked of a node that has reached `notBefore`, the block
 * the approval mined in? A node behind it would answer about the time before
 * the approval. Throws when none answers.
 */
async function nftApprovalInForceNotBefore(
  publicClient: PublicClient,
  approval: NftApprovalAt,
  notBefore: bigint,
): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const head = await publicClient.getBlockNumber();
      if (head >= notBefore) return await readNftApprovalInForce(publicClient, approval, head);
    } catch {
      /* ask again below */
    }
    await new Promise((r) => setTimeout(r, 250 * 2 ** attempt));
  }
  throw new Error('The NFT approval could not be read.');
}

/** Sends the removal (an operator) or the change back to `previous` (one
 *  token; the zero address clears it), and returns its receipt once the chain
 *  shows it took effect. */
async function sendNftApprovalChange(opts: {
  flow: ReadGeneration;
  publicClient: PublicClient;
  walletClient: WalletClient;
  approval: NftApprovalAt;
  previous: `0x${string}`;
}): Promise<TransactionReceipt> {
  const { publicClient, walletClient, approval, previous } = opts;
  let hash: `0x${string}`;
  if (approval.what.kind === 'nftOperator') {
    assertFiguresReadThroughWallet(walletClient, opts.flow);
    hash = await walletClient.writeContract({
      address: approval.contract,
      abi: NFT_ABI,
      functionName: 'setApprovalForAll',
      args: [approval.spender, false],
      account: approval.owner,
      chain: walletClient.chain,
    });
  } else {
    assertFiguresReadThroughWallet(walletClient, opts.flow);
    hash = await walletClient.writeContract({
      address: approval.contract,
      abi: NFT_ABI,
      functionName: 'approve',
      args: [previous, approval.what.tokenId],
      account: approval.owner,
      chain: walletClient.chain,
    });
  }
  const r = await settled(publicClient, hash);
  if (!r.ok) {
    throw new Error(
      r.reason === 'reverted'
        ? `The NFT approval removal reverted (${hash}).`
        : `The NFT approval removal was cancelled or replaced before it took` +
          ` effect (${hash}). The approval is still standing.`,
    );
  }
  if (await readNftApprovalInForce(publicClient, approval, r.receipt.blockNumber)) {
    throw new Error(`The NFT approval removal did not take effect (${hash}).`);
  }
  publishReceiptInvalidationGlobal();
  return r.receipt;
}


/** One-shot operator-approval read for runtime prompt planning
 *  (#1037). `undefined` = read failed → callers plan the prompt in. */
export async function readNftOperatorApproval(opts: {
  publicClient: PublicClient;
  contract: `0x${string}`;
  owner: `0x${string}`;
  operator: `0x${string}`;
}): Promise<boolean | undefined> {
  try {
    return await opts.publicClient.readContract({
      address: opts.contract,
      abi: NFT_ABI,
      functionName: 'isApprovedForAll',
      args: [opts.owner, opts.operator],
    });
  } catch {
    return undefined;
  }
}

/** Reactive operator-approval read for the review-screen prompt
 *  roadmap (#1037). */
export function useNftOperatorApproval(opts: {
  chainId: number | undefined;
  contract: `0x${string}` | undefined;
  owner: `0x${string}` | undefined;
  operator: `0x${string}` | undefined;
}) {
  return useReadContract({
    chainId: opts.chainId,
    address: opts.contract,
    abi: NFT_ABI,
    functionName: 'isApprovedForAll',
    args: opts.owner && opts.operator ? [opts.owner, opts.operator] : undefined,
    query: {
      enabled: Boolean(opts.chainId && opts.contract && opts.owner && opts.operator),
    },
  });
}
