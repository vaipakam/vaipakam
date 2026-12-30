import type { Abi, PublicClient } from 'viem';
import { AdminFacetABI, VaultPayoutFacetABI } from '@vaipakam/contracts/abis';
import type { SupportedChain } from '../../chain/chains';
import { useCopy } from '../copy/useCopy';
import { WhyLink } from '../help/WhyLink';
import { escapeRecovery, ownWithdrawRoute, readWithdrawExit, type WithdrawExit } from '../protection/ownWithdrawal';
import { payoutRoute, readProtection, type Protection } from '../protection/payout';
import { answerOrNull } from '../reads/answer';
import { useOwnRead } from '../reads/useOwnRead';
import { formatSpan, formatUtc } from '../ui/format';
import { useNow } from '../ui/useNow';

type Hex = `0x${string}`;

const ADMIN = AdminFacetABI as Abi;
const PAYOUT = VaultPayoutFacetABI as Abi;
const ZERO = '0x0000000000000000000000000000000000000000';

/** The pause and its escape route, as the Vault page states them. */
export interface EscapeFacts {
  paused: boolean | null;
  escapeOpen: boolean | null;
  /** Unix seconds the escape route opens under the pause in force; 0 when
   *  none is scheduled; null when unread. */
  opensAt: number | null;
  protection: Protection | null;
  /** What the open route makes of a withdrawal, the recovery address it
   *  pays included. */
  exit: WithdrawExit;
  /** The block's time in unix seconds. */
  chainNow: number;
  readAt: number;
}

export async function readEscapeFacts(c: PublicClient, diamond: Hex, account: Hex): Promise<EscapeFacts> {
  const block = await c.getBlock({ blockTag: 'latest' });
  const at = { blockNumber: block.number };
  const read = <T,>(abi: Abi, functionName: string) => answerOrNull(c.readContract({ address: diamond, abi, functionName, ...at }) as Promise<T>);
  const [paused, escapeOpen, opensAt, protection] = await Promise.all([
    read<boolean>(ADMIN, 'paused'),
    read<boolean>(PAYOUT, 'isEscapeOpen'),
    read<bigint>(PAYOUT, 'escapeOpensAt'),
    readProtection(c, diamond, account, block.number),
  ]);
  const exit = await readWithdrawExit(c, diamond, account, null, { paused, escapeOpen }, block.number);
  return { paused, escapeOpen, opensAt: opensAt === null ? null : Number(opensAt), protection, exit, chainNow: Number(block.timestamp), readAt: Date.now() };
}

/** Which sentence the notice states; null when the protocol is not paused. */
export type EscapeState = 'unread' | 'routeUnread' | 'noRoute' | 'opensAt' | 'opening' | 'openPlain' | 'openRecovery' | 'openProtected' | 'openLocked' | 'openModeUnread' | 'openRecoveryUnread';

export function escapeState(f: EscapeFacts | null, now: number | null): EscapeState | null {
  if (f === null) return 'unread';
  if (f.paused === false) return null;
  if (f.paused === null) return 'unread';
  if (f.escapeOpen === null) return 'routeUnread';
  if (f.escapeOpen) {
    if (f.protection === null) return 'openModeUnread';
    const route = ownWithdrawRoute(f.protection, ZERO, f.exit);
    if (route === 'held') return 'openLocked';
    if (f.exit.recovery === 'unread') return 'openRecoveryUnread';
    return route === 'recovery' ? 'openRecovery' : route === 'queued' ? 'openProtected' : 'openPlain';
  }
  if (f.opensAt === null) return 'routeUnread';
  if (f.opensAt === 0) return 'noRoute';
  return now !== null && now >= f.opensAt ? 'opening' : 'opensAt';
}

/** Whether a withdrawal can still join the account's payout queue before the
 *  escape route opens: a protected, unlocked account's can. */
export const canQueue = (f: EscapeFacts | null): boolean =>
  f !== null && f.paused === true && f.escapeOpen === false && f.protection !== null && payoutRoute(f.protection, ZERO, ZERO) === 'queued';

/**
 * ACC-30 / ACC-31 — the Vault page's pause notice. While the protocol is
 * paused, no withdrawal is paid, though a protected account's can still join
 * its payout queue; once the pause has run its escape period, its escape
 * route opens: a withdrawal then pays the account's recovery address at once
 * when one is in force; without one, a wallet without protected mode
 * withdraws straight to itself, and a protected account's waits its delay in
 * the queue. A locked account withdraws nothing.
 * The notice states which applies, and before the route opens, when it
 * opens, from the protocol's own `escapeOpensAt` and the chain's clock. An
 * automatic pause, or a protocol not yet launched, schedules no route, and
 * the notice says none is scheduled. Nothing shows when the protocol is not
 * paused.
 */
export function EscapeNotice({ chain, account }: { chain: SupportedChain; account: Hex }) {
  const { text, format } = useCopy();
  const diamond = chain.diamondAddress;
  const facts = useOwnRead(['vault', 'escape', diamond, account], (c) => readEscapeFacts(c, diamond, account), { perBlock: true });
  const nowMs = useNow(1000);
  const f = facts.data;
  const now = f ? f.chainNow + Math.max(0, Math.floor((nowMs - f.readAt) / 1000)) : null;
  const state = facts.state === 'reading' || facts.state === 'no-identity' ? null : escapeState(f, now);
  if (state === null) return null;
  const recovery = f === null ? null : escapeRecovery(f.exit);
  const sentence =
    state === 'opensAt'
      ? format('vaultEscape.opensAt', { at: formatUtc(f!.opensAt!), left: formatSpan(f!.opensAt! - now!) })
      : state === 'openRecovery'
        ? format('vaultEscape.openRecovery', { address: recovery! })
        : text(`vaultEscape.${state}` as const);
  return (
    <section className="home-section" aria-labelledby="vault-escape" data-testid="vault-escape" data-state={state}>
      <h2 id="vault-escape">{text('vaultEscape.title')}</h2>
      <p className="tier-a">{sentence}</p>
      {canQueue(f) && (
        <p className="tier-a" data-testid="vault-escape-queue">
          {text('vaultEscape.stillQueues')}
        </p>
      )}
      <p className="tier-b">{text('vaultEscape.stillOpen')}</p>
      <WhyLink summaryKey="vaultEscape.whySummary" detailKey="vaultEscape.why" />
    </section>
  );
}
