// Scoped grants are a separate gas budget after urgent standing instructions.
// The ledger only nominates ids. A fresh view and a simulation authorize each send.
import { parseAbi, type Address } from 'viem';
import { StepSender } from './stepSender';
import { PassReader } from './passReader';
import { readLedgerRotation, attemptOrder } from './ledgerRotation';
import type { StandingInstructionsDeps } from './standingInstructions';

const abi = parseAbi([
  'struct Limits {uint128 trigger; uint128 target; uint128 keep; uint128 maximum; uint128 daily; uint64 expires;}',
  'struct RefillView {Limits limits; uint256 spendable; uint256 reserved; uint256 spent; uint256 amount; uint64 next; bool live; uint128 sharedDaily; uint128 sharedKeep;}',
  'function previewRefill(uint256) view returns (RefillView)',
  'function runRefill(uint256)',
  'error RefillUnavailable()',
  'function autoClaimState(uint256,bool) view returns (address,bool,bool)',
  'function runAutoClaim(uint256,bool)',
  'function paused() view returns (bool)',
  'error AutoClaimUnavailable()',
  'error EnforcedPause()',
]);

export function nominatedId(raw: unknown) {
  const value = String(raw ?? '');
  return /^[1-9]\d{0,77}$/.test(value) && BigInt(value) < 1n << 256n ? BigInt(value) : null;
}

export function enabledClaim(row: unknown) {
  return Array.isArray(row) && row[1] === true && row[2] === true;
}

export function refillDue(view: unknown) {
  if (!view || typeof view !== 'object' || !('live' in view) || !('amount' in view)) return false;
  return view.live === true && typeof view.amount === 'bigint' && view.amount > 0n;
}

export async function runGrants(chainId: number, diamond: Address, deps: StandingInstructionsDeps, refill = false) {
  const pass = 'standingInstructions';
  const sender = new StepSender(
    {
      pass,
      abi,
      maxSends: 2,
      stepBudgets: { [refill ? 'refill' : 'claim']: 2 },
      receiptTimeoutMs: 30000,
      races: new Set(['AutoClaimUnavailable', 'RefillUnavailable']),
      pausedRefusal: 'EnforcedPause',
      unrecorded: new Set(),
      describe: (s) => 'loan ' + s,
      spends: 'the gas',
    },
    { chainId, context: deps.context, sendDeadline: deps.sendDeadline },
  );
  const reader = new PassReader(deps, deps.sendDeadline, diamond, abi, pass);
  if (await reader.one<boolean>('paused')) return;
  // Rotate, without pruning on a non-final read. Failed or revoked grants cannot
  // prevent revisiting older rows. Both sides get separate transaction receipts.
  const page = await readLedgerRotation<bigint>({
    ledger: deps.ledger,
    cursors: deps.cursors,
    chainId,
    kinds: refill ? ['StandingInstructionsSet'] : ['LoanRepaid', 'LoanPreclosedDirect', 'SwapToRepayExecuted'],
    floorItem: refill ? 'refill-floor' : 'claim-floor',
    nextItem: refill ? 'refill-next' : 'claim-next',
    limit: 50,
    cutoff: reader.cutoff,
    nominee: (row) => nominatedId(refill ? row.args.borrowingId : row.args.loanId),
    id: String,
  });
  if (!page) throw Error('Could not read repayments');
  if (refill) {
    const ids = page.nominees;
    if (!ids.length) return;
    const plans = await reader.many(
      ids.map((id) => ({ functionName: 'previewRefill', args: [id] })),
      'reserve plans',
      await reader.call('refill block', (c) => c.getBlockNumber()),
    );
    for (const j of attemptOrder(ids.length, deps.visit)) {
      if (sender.stopped || sender.budgetReached.has('refill')) break;
      if (refillDue(plans[j])) await sender.call('refill', String(ids[j]), 'runRefill', [ids[j]]);
    }
    return;
  }
  const work = page.nominees.flatMap((id) => [false, true].map((borrower) => ({ id, borrower })));
  if (!work.length) return;
  const states = await reader.many(
    work.map(({ id, borrower }) => ({
      functionName: 'autoClaimState',
      args: [id, borrower],
    })),
    'vault permissions',
    await reader.call('claim block', (c) => c.getBlockNumber()),
  );
  for (const j of attemptOrder(work.length, deps.visit)) {
    if (sender.stopped || sender.budgetReached.has('claim')) break;
    if (!enabledClaim(states[j])) continue;
    const { id, borrower } = work[j];
    await sender.call('claim', String(id) + (borrower ? '-borrower' : '-lender'), 'runAutoClaim', [id, borrower]);
  }
}
