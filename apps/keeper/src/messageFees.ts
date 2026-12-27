// apps/keeper/src/messageFees.ts
//
// Every cross-chain message the keeper key pays for, and the ceiling each one
// is held to.
//
// A message's fee travels as the transaction's own value, quoted by a
// messenger this keeper does not control. The rule is one list and one check:
// the signing guard (`signingGuard.ts`), which every keeper signature passes,
// refuses a transaction that carries value unless its function is listed here
// and the value is at or under that function's ceiling. A new paid call is
// therefore refused until it is listed with a ceiling, whichever pass makes it
// and however it sends.
//
// Each paying pass keeps its own variable (`feeCeiling.ts`), so raising one
// pass's ceiling never raises another's. A pass asks `messageFeeHeld`
// (`signingGuard.ts`) or gives `StepSender` its ceiling before it sends, so a
// held message costs no simulation and takes no place in a run's budget; the
// guard is the check that cannot be passed by.

import { feeCeiling } from './feeCeiling';
import type { SendFeeCeiling } from './stepSender';

/** Diamond function -> the variable that sets the most one call may pay. */
export const MESSAGE_FEE_VARS = {
  closeDay: 'REWARD_DAY_CLOSE_MAX_FEE_WEI',
  broadcastGlobal: 'REWARD_DAY_CLOSE_MAX_FEE_WEI',
  broadcastGlobalTo: 'REWARD_DAY_CLOSE_MAX_FEE_WEI',
  quoteZeroedDayCompensation: 'REWARD_ZEROED_DAY_MAX_FEE_WEI',
  sendRepatriationInstruction: 'REWARD_RETURN_TRANSPORT_MAX_FEE_WEI',
  executeRepatriation: 'REWARD_RETURN_TRANSPORT_MAX_FEE_WEI',
  sendRepatriationCancelAck: 'REWARD_RETURN_TRANSPORT_MAX_FEE_WEI',
  sendStrandedReturn: 'REWARD_RETURN_TRANSPORT_MAX_FEE_WEI',
  sendRetiredSurplusReturn: 'REWARD_RETURN_TRANSPORT_MAX_FEE_WEI',
  returnClosedDayRemainder: 'REWARD_RETURN_TRANSPORT_MAX_FEE_WEI',
  sendCommitmentReport: 'REWARD_COMMIT_MAX_FEE_WEI',
  remitRewardBudget: 'REWARD_REMIT_MAX_FEE_WEI',
  sendRemitAck: 'REWARD_REMIT_ACK_MAX_FEE_WEI',
} as const;

export type PaidFunction = keyof typeof MESSAGE_FEE_VARS;
export type MessageFeeVars = Partial<Record<(typeof MESSAGE_FEE_VARS)[PaidFunction], string>>;

/** The ceilings' variables alone, out of a keeper env. */
export function messageFeeVars(env: MessageFeeVars): MessageFeeVars {
  const out: MessageFeeVars = {};
  for (const name of new Set(Object.values(MESSAGE_FEE_VARS))) out[name] = env[name];
  return out;
}

/** The most one call of `functionName` may pay on `chainId`, or why that is
 *  unknown: malformed text, or a function no ceiling is listed for. */
export function messageFeeCeiling(vars: MessageFeeVars, chainId: number, functionName: string | null): SendFeeCeiling {
  const varName = functionName !== null && Object.hasOwn(MESSAGE_FEE_VARS, functionName) ? MESSAGE_FEE_VARS[functionName as PaidFunction] : null;
  if (varName === null) return { unread: 'a ceiling, none being listed for this call' };
  return feeCeiling(vars[varName], chainId, varName);
}

/** Why `value` must not be paid by a call of `functionName`, or null when it
 *  may. A call that pays nothing is never refused. */
export function messageFeeRefusal(vars: MessageFeeVars, chainId: number, functionName: string | null, value: bigint): string | null {
  if (value === 0n) return null;
  const cap = messageFeeCeiling(vars, chainId, functionName);
  if ('unread' in cap) return `it would pay ${value} wei and its fee ceiling cannot be read: ${cap.unread}`;
  if (value > cap.wei) return `its message fee of ${value} wei is above the ceiling of ${cap.wei} wei (${cap.from})`;
  return null;
}
