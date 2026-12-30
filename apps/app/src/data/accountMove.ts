/**
 * Moving an account to a new wallet: what the page at /vault/recover-account
 * reads and decides once the account's signers (or its own wallet) name one.
 *
 * The rules are the contracts' own (`VaultReplacement.replacement`,
 * `VaultReplacement.requestPositionMove`, `PositionNFT.recover`):
 *   - the named wallet completes the move after the wait, and then waits one
 *     more before it may ask for anything;
 *   - the account's positions stay in it until the new wallet asks for them;
 *     that waits too, a lock stops it, and it is open for a limited time;
 *   - the positions go only to the wallet the vault's record names, whoever
 *     sends the transaction;
 *   - the positions of an account sent to its recovery address never move.
 *
 * A read that fails is reported as unknown and keeps its step off.
 */
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import type { PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM, VaipakamVaultImplementationABI } from '@vaipakam/contracts/abis';
import { REPLACEMENT_DELAY_READ, replacementDelayOf } from '@vaipakam/lib/protectedAccountView';
import { useActiveChain } from '../chain/useActiveChain';
import { signalAware } from '../chain/railHealth';
import { readAggregate, type AggregateRead } from '../contracts/aggregate';
import { POSITION_NFT_ABI, type PositionNftSurface } from '../contracts/positionNft';
import { submitErrorText } from '../lib/errors';
import {
  changeStatus,
  hasReplacement,
  type ProtectedAccountRecord,
  type ProtectedAccountSnapshot,
  type ReplacementStage,
  type ReplacementState,
} from './protectedAccount';
import { checkWalletOnNetwork, type WalletPosition } from './walletPositions';

type Address = `0x${string}`;
const ROOT = 'protectedAccount';
const REFRESH_MS = 30_000;

/** The most positions one signature moves. */
export const MAX_POSITIONS_PER_MOVE = 20;

export interface MoveState {
  paused: boolean;
  /** The wait of a move the signers name, in seconds: the account's own
   *  delay, or a longer one it set for this. */
  signersWait: bigint;
  /** The positions may move now. */
  open: boolean;
  /** When the request still alive can be carried out; 0 = none asked. */
  readyAt: bigint;
}

/** One read at one block: a failed part fails the whole. */
export async function readMoveState(client: PublicClient, diamond: Address, vault: Address): Promise<MoveState> {
  const slots = await readAggregate(client, [
    { address: diamond, abi: DIAMOND_ABI_VIEM, functionName: 'paused', args: [] },
    { address: vault, abi: VaipakamVaultImplementationABI, functionName: 'positionMoveState', args: [] },
    { address: vault, ...REPLACEMENT_DELAY_READ },
  ] as AggregateRead[]);
  const [paused, move, wait] = slots.map((s) => {
    if (s.status === 'failure') throw new Error('account move state unread');
    return s.result;
  });
  const [open, readyAt] = move as readonly [boolean, bigint];
  return { paused: paused as boolean, open, readyAt: BigInt(readyAt), signersWait: replacementDelayOf(wait).wait };
}

export function useMoveState(vault: Address | null) {
  const { walletChain } = useActiveChain();
  const client = usePublicClient({ chainId: walletChain?.chainId });
  return useQuery({
    queryKey: [ROOT, 'moveState', walletChain?.chainId, vault?.toLowerCase()],
    enabled: Boolean(client && walletChain && vault),
    refetchInterval: signalAware(REFRESH_MS),
    queryFn: () => readMoveState(client!, walletChain!.diamondAddress, vault!),
  });
}

// ─── The dates before the first signature ────────────────────────────────

export interface MovePlan {
  /** The new wallet can complete the move. */
  complete: bigint;
  /** Its first wait is over, so it can ask for the next step. */
  settled: bigint;
  /** The positions can move, when the account is not locked then. */
  positions: bigint;
  /** The same, when it is still locked and has to be unlocked first. */
  positionsAfterUnlock: bigint;
}

/** The first moment the new wallet can complete the move. A proposal whose
 *  wait has begun keeps its own date, also while signers have to approve it
 *  again; without one, or when it has lapsed or its nominee has become a
 *  signer, the move has to be asked for and waits in full from now. */
function firstCompletion(now: bigint, signersWait: bigint, repl: ReplacementState | null, stage: ReplacementStage | null): bigint {
  const stands = repl !== null && hasReplacement(repl) && repl.readyAt > 0n && stage !== 'nomineeIsSigner' && changeStatus(repl, now) !== 'lapsed';
  if (!stands) return now + signersWait;
  return repl.readyAt > now ? repl.readyAt : now;
}

/** The earliest dates, if every step is taken on its first possible day.
 *  `proposal` is the move already asked for, if any, and where it stands. */
export function movePlan(
  now: bigint,
  signersWait: bigint,
  delaySeconds: number,
  proposal: { repl: ReplacementState; stage: ReplacementStage | null } | null,
): MovePlan {
  const delay = BigInt(delaySeconds);
  const complete = firstCompletion(now, signersWait, proposal?.repl ?? null, proposal?.stage ?? null);
  const settled = complete + delay;
  return { complete, settled, positions: settled + delay, positionsAfterUnlock: settled + 2n * delay };
}

// ─── After the move ──────────────────────────────────────────────────────

/** Where a moved account's positions stand:
 *  `stay`: sent to the recovery address, so they never leave it;
 *  `settling`: the new wallet's first wait still runs;
 *  `locked`: it has to ask for the unlock; `unlocking`: that waits;
 *  `unlockDue`: it can apply the unlock now;
 *  `ask`: it can ask for the positions; `lapsed`: the same, after a request
 *  that was not carried out in time; `waiting`; `open`: they can move now.
 *  Null when the account is locked and its waiting changes could not be read. */
export type PositionStage =
  | 'stay'
  | 'settling'
  | 'locked'
  | 'unlocking'
  | 'unlockDue'
  | 'ask'
  | 'lapsed'
  | 'waiting'
  | 'open';

export function positionStage(
  record: Pick<ProtectedAccountRecord, 'cooldownUntil' | 'locked' | 'delaySeconds'>,
  waiting: ProtectedAccountSnapshot['waiting'],
  recovered: boolean,
  move: Pick<MoveState, 'open' | 'readyAt'>,
  now: bigint,
): PositionStage | null {
  if (recovered) return 'stay';
  if (now < record.cooldownUntil) return 'settling';
  if (record.locked) {
    if (waiting === null) return null;
    const unlock = waiting.unlock ? changeStatus(waiting.unlock, now) : 'lapsed';
    return unlock === 'waiting' ? 'unlocking' : unlock === 'ready' ? 'unlockDue' : 'locked';
  }
  if (move.open) return 'open';
  if (move.readyAt === 0n) return 'ask';
  // The contract's own answer opens the step; the clock here only tells a
  // request that ran out from one still waiting.
  return now > move.readyAt + BigInt(record.delaySeconds) ? 'lapsed' : 'waiting';
}

export interface MovablePosition extends WalletPosition {
  /** Why it can't move now, in words; null when it can. */
  refused: string | null;
}

export interface AccountPositions {
  rows: MovablePosition[];
  /** Some positions could not be checked or listed. */
  incomplete: boolean;
}

/** The positions the old wallet still holds: found by the indexer, confirmed
 *  on chain, and each asked of the token contract whether it can move now. */
export async function readAccountPositions(
  client: PublicClient,
  chain: { chainId: number; diamondAddress: Address; positionNft: PositionNftSurface },
  account: Address,
): Promise<AccountPositions> {
  const found = await checkWalletOnNetwork(client, chain, account);
  if (found.state !== 'checked') throw new Error('account positions unread');
  const answers = await readAggregate(
    client,
    found.positions.map((r) => ({
      address: chain.positionNft.nft,
      abi: POSITION_NFT_ABI,
      functionName: 'recover',
      args: [[BigInt(r.tokenId)]],
    })) as AggregateRead[],
  );
  return {
    rows: found.positions.map((r, i) => {
      const a = answers[i];
      return { ...r, refused: a.status === 'success' ? null : submitErrorText({ data: a.error }) };
    }),
    incomplete: found.truncated || found.unverified > 0,
  };
}

/** Read only while the positions may move. */
export function useAccountPositions(account: Address, open: boolean) {
  const { walletChain } = useActiveChain();
  const client = usePublicClient({ chainId: walletChain?.chainId });
  return useQuery({
    queryKey: [ROOT, 'accountPositions', walletChain?.chainId, account.toLowerCase()],
    enabled: Boolean(client && walletChain && open),
    refetchInterval: signalAware(REFRESH_MS),
    queryFn: () => readAccountPositions(client!, walletChain!, account),
  });
}
