/**
 * Whether the reader's own wallet may send a step anyone may otherwise take.
 *
 * The protocol refuses a default, a period settlement and an exit run (every
 * step here that takes a sale route) from a wallet the sanctions screen
 * flags. The rest stay open to every wallet: the standing-instruction
 * payments, the collateral top-up, a rental's daily deduction and the
 * fallback finish.
 * While the screen cannot be read, the first three are refused only from a
 * wallet the protocol had already confirmed as flagged (PLT-065). A standing
 * that could not be read bars nobody, and the protocol's own dry run then
 * decides.
 *
 * The one place that rule is stated: the cards and both reviews ask here.
 */
import type { PublicClient } from 'viem';
import type { CopyAccess } from '../copy/useCopy';
import { frozenState, readSanctionsPosture, type FrozenState } from '../sanctions/posture';

type Hex = `0x${string}`;

/** Why this wallet may not send: the screen flags it, or the screen cannot be
 *  read and the wallet was confirmed flagged before. null: it may. */
export type SenderBar = 'flagged' | 'outage' | null;

export function senderBar(state: FrozenState | undefined): SenderBar {
  return state === 'flagged' || state === 'outage' ? state : null;
}

/** The bar at one block, so it is judged with the rest of the review. */
export async function readSenderBar(c: PublicClient, diamond: Hex, account: Hex, blockNumber: bigint): Promise<SenderBar> {
  return senderBar(frozenState(await readSanctionsPosture(c, diamond, account, blockNumber)));
}

export function senderBarText(bar: Exclude<SenderBar, null>, copy: Pick<CopyAccess, 'text'>): string {
  return copy.text(bar === 'flagged' ? 'runYourself.senderFlagged' : 'runYourself.senderOutage');
}
