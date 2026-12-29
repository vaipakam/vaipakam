/**
 * #4102 — sending a setup that may add money to a lending balance: approve
 * exactly the wallet's part, sign the owner's `LendingBalance` commitment,
 * ask the protocol again with both in place, and send the one transaction.
 * The approval it makes stands in `left`, which the flow that sends it puts
 * back on every ending, except a send the wallet may have made.
 */
import type { Abi, Hex, Log } from 'viem';
import type { Config } from 'wagmi';
import type { OwnStateClient } from '../../chain/ownRail';
import { fundingMeasured } from '../autolend/autoLend';
import { proveLendingBalance } from '../autolend/balanceCommit';
import type { RenewalTerms } from '../autolend/renewal';
import type { CopyAccess } from '../copy/useCopy';
import { refusalFromError, stopped, stoppedSend } from '../eligibility/refusal';
import { legVerdict, moved } from '../offers/acceptOutcome';
import { readCommitVault, type VaultProof } from '../post/vaultCommit';
import { signTypedDataFor } from '../tx/walletGuard';
import { allowanceSteps } from '../tx/approval';
import { allowanceMoved, type ApprovalFlow } from '../tx/approvalFlow';
import type { LegOutcome } from '../tx/outcome';
import { sendWrite } from '../tx/send';
import { askAfter } from '../tx/simulate';

/** An approval this flow made and has not yet seen used or put back. */
export interface ApprovalLeft {
  token: Hex;
  prior: bigint;
  amount: bigint;
  since: bigint | null;
}

export interface FundedSend {
  own: OwnStateClient;
  config: Config;
  chainId: number;
  diamond: Hex;
  copy: Pick<CopyAccess, 'text' | 'format'>;
  exact: (token: Hex, amount: bigint) => string;
  approval: Pick<ApprovalFlow, 'readAllowance' | 'allowanceIo' | 'approveExactly'>;
  setStep: (what: string | null) => void;
  /** Holds what `unwind` must put back when the send is not seen through. */
  left: { current: ApprovalLeft | null };
  money: { lending: Hex; added: bigint; fromWallet: bigint; renewal: RenewalTerms | null };
  /** The approval prompts the review counted. */
  approvalSteps: number;
  readDeadline: () => Promise<bigint>;
  call: (deadline: bigint, proof: VaultProof | null) => { abi: Abi; functionName: string; args: readonly unknown[] };
  sendStep: string;
}

export async function sendFunded(f: FundedSend): Promise<Hex> {
  const { own, config, chainId, diamond, copy, exact, approval, money } = f;
  const { text, format } = copy;
  const account = own.account;
  const token = money.lending;
  const total = f.approvalSteps + (money.added > 0n ? 2 : 1);
  let n = 0;
  const say = (what: string) => f.setStep(format('flow.stepOf', { n: String(++n), total: String(total), what }));
  f.left.current = null;

  // 1. The approval, when needed: read again first, so a change since the
  //    review stops before any prompt.
  let approvedAt: bigint | null = null;
  const io = approval.allowanceIo(token, (amount, i, of) => say(of === 2 && i === 0 ? text('approval.stepZero') : format('approval.step', { amount: exact(token, amount) })));
  const prior = money.fromWallet > 0n ? await approval.readAllowance(token) : 0n;
  const steps = prior < money.fromWallet ? await allowanceSteps(io, prior, money.fromWallet) : [];
  if (steps.length !== f.approvalSteps) throw allowanceMoved(copy);
  if (steps.length > 0) {
    approvedAt = await approval.approveExactly(io, token, money.fromWallet, prior);
    f.left.current = { token, prior, amount: money.fromWallet, since: approvedAt };
  }
  // What was approved is put back by the tracker, on every ending.
  const stop = (reason: string): never => {
    throw stopped('SetupStopped', reason);
  };
  const unread = (e: unknown) => stop(format('flow.unreadable', { reason: refusalFromError(e).reason }));

  // 2. The deadline, from the chain's clock now.
  let deadline: bigint;
  try {
    deadline = await f.readDeadline();
  } catch (e) {
    return unread(e);
  }

  // 3. The owner's commitment to exactly the money added and its renewal
  //    terms. It moves nothing; adding nothing signs nothing.
  let proof: VaultProof | null = null;
  if (money.added > 0n) {
    if (money.renewal === null) return stop(text('setupLend.renewalUnset'));
    const proved = await proveLendingBalance(
      {
        chainId,
        readVault: async () => (await own.read((c) => readCommitVault(c, diamond, account))).value,
        say: () => say(text('vaultCommit.stepSign')),
        sign: (typed) => signTypedDataFor(config, chainId, { account, ...typed }),
      },
      { lendingAsset: token, amount: money.added, renewal: money.renewal },
      deadline,
    );
    if (proved.kind === 'no-vault') return stop(format('vaultCommit.noVault', { reason: refusalFromError(proved.error).reason }));
    if (proved.kind === 'not-signed') return stop(format('autoLend.stoppedAfterApproval', { reason: refusalFromError(proved.error).reason }));
    proof = proved.proof;
  }

  // 4. The whole transaction asked again, as it will be sent.
  let call: ReturnType<FundedSend['call']>;
  let dry: Awaited<ReturnType<typeof askAfter>>;
  try {
    call = f.call(deadline, proof);
    dry = await askAfter(own, approvedAt, (c, blockNumber) => c.simulateContract({ address: diamond, ...call, account, blockNumber }));
  } catch (e) {
    return unread(e);
  }
  if (dry.kind === 'reverted') return stop(format('autoLend.dryRunRefused', { reason: refusalFromError(dry.error).reason }));
  if (dry.kind === 'unreadable') return stop(format('flow.unreadable', { reason: dry.reason }));

  // 5. The one transaction.
  say(f.sendStep);
  try {
    return await sendWrite(config, { address: diamond, ...call, chainId, account });
  } catch (e) {
    throw stoppedSend('SetupStopped', e, (reason) => format('autoLend.stoppedAfterApproval', { reason }));
  }
}

/** Whether the money added was set aside: the protocol's record of it, with
 *  the part it says came from the wallet matching what the token's own
 *  transfers show reaching the vault. `vault` null: it could not be read. */
export function fundedLeg(
  logs: readonly Log[],
  recorded: { funded: bigint | null; fromWallet: bigint | null },
  money: { lending: Hex; added: bigint },
  account: Hex,
  vault: Hex | null,
  label: string,
  exact: (token: Hex, amount: bigint) => string,
  copy: Pick<CopyAccess, 'text' | 'format'>,
): LegOutcome {
  if (vault === null) return { status: 'unknown', label, reason: copy.text('accept.vaultUnknown') };
  const measured = fundingMeasured(recorded.funded, recorded.fromWallet, moved(logs, money.lending, account, vault));
  const status = legVerdict(measured, money.added);
  return status === 'done'
    ? { status, label }
    : { status, label, reason: copy.format('autoLend.fundedOther', { amount: exact(money.lending, measured), expected: exact(money.lending, money.added) }) };
}
