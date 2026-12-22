import { describe, it, expect, vi } from 'vitest';
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  custom,
  encodeAbiParameters,
  encodeErrorResult,
  parseAbi,
  type Hex,
} from 'viem';
import { LenderIntentFacetABI } from '@vaipakam/contracts/abis';
import { errorsByName } from '@vaipakam/contracts/error-catalogue';
import { quoteRoll, readRollOwnerKinds, relendSlotKey, rollEstimateRefusal, rollRouteFor, rollStepFor, type RollableIntentLoan } from '../src/matcher';
import { multicallFromReads } from './helpers/multicallFromReads';

/** An estimate that reverts with `errorName`, the way viem surfaces one. */
function revert(errorName: string): Error {
  const inner = new ContractFunctionRevertedError({
    abi: LenderIntentFacetABI as never,
    functionName: 'rollIntentLoan',
    data: '0x',
  });
  (inner as { data?: unknown }).data = { errorName, args: [] };
  return new BaseError(`reverted: ${errorName}`, { cause: inner });
}

describe('roll estimate refusals (#2914)', () => {
  it('leaves a VPFI loan to its owner\'s claim', () => {
    expect(rollEstimateRefusal(revert('LenderIntentVpfiRollUnsupported'))).toBe('leftToClaim');
  });

  it('leaves every loan the roll refuses to the normal claim', () => {
    for (const name of ['LenderIntentLoanNotRollable', 'LenderIntentPositionTransferred', 'LenderIntentNothingToRoll', 'LenderIntentEnded']) {
      expect(rollEstimateRefusal(revert(name))).toBe('leftToClaim');
    }
  });

  it('marks a slot that does not lend again what comes back (#3934 K3)', () => {
    expect(rollEstimateRefusal(revert('RelendReturnsOff'))).toBe('relendOff');
  });

  it('no longer reads a keeper-access refusal as anything but a failure', () => {
    expect(rollEstimateRefusal(revert('KeeperAccessRequired'))).toBe('failed');
  });

  it('reports any other failure as a failed estimate', () => {
    expect(rollEstimateRefusal(revert('EnforcedPause'))).toBe('failed');
    expect(rollEstimateRefusal(new Error('rpc down'))).toBe('failed');
  });
});

describe('roll pass step per registry row (#3629)', () => {
  const row = (open: boolean, held: bigint): RollableIntentLoan => ({
    loanId: 1n,
    owner: '0x0000000000000000000000000000000000000001',
    lendingAsset: '0x0000000000000000000000000000000000000002',
    collateralAsset: '0x0000000000000000000000000000000000000003',
    slot: 0,
    amount: 10n,
    open,
    held,
  });

  it('rolls a repaid loan whether or not the re-commit step is armed', () => {
    expect(rollStepFor(row(false, 0n), false)).toBe('roll');
    expect(rollStepFor(row(false, 5n), true)).toBe('roll');
  });

  it('re-commits an open loan\'s held payments only when armed', () => {
    expect(rollStepFor(row(true, 5n), true)).toBe('recommit');
    expect(rollStepFor(row(true, 5n), false)).toBe('skip');
  });

  it('skips an open loan with nothing held', () => {
    expect(rollStepFor(row(true, 0n), true)).toBe('skip');
  });
});

describe('roll pass route for an aggregator adapter\'s slot loans', () => {
  const DIAMOND = '0x00000000000000000000000000000000000000d1';
  const OWNER = '0x00000000000000000000000000000000000000a1';

  it('sends a wallet owner\'s steps to the Diamond', () => {
    expect(rollRouteFor('roll', 'wallet', OWNER, DIAMOND)).toMatchObject({ address: DIAMOND, functionName: 'rollIntentLoan' });
    expect(rollRouteFor('recommit', 'wallet', OWNER, DIAMOND)).toMatchObject({ address: DIAMOND, functionName: 'recommitHeldToIntent' });
  });

  it('sends this keeper\'s adapter steps through the adapter\'s forwarders', () => {
    expect(rollRouteFor('roll', 'adapter', OWNER, DIAMOND)).toMatchObject({ address: OWNER, functionName: 'rollLoan' });
    expect(rollRouteFor('recommit', 'adapter', OWNER, DIAMOND)).toMatchObject({ address: OWNER, functionName: 'recommitHeld' });
  });

  it('sends nothing for another keeper\'s adapter or an owner not read', () => {
    expect(rollRouteFor('recommit', 'otherAdapter', OWNER, DIAMOND)).toBeNull();
    expect(rollRouteFor('roll', 'unread', OWNER, DIAMOND)).toBeNull();
  });
});

describe('roll pass dry run (#3379: what the contract sets aside)', () => {
  const DIAMOND = '0x00000000000000000000000000000000000000d1';
  const OWNER = '0x00000000000000000000000000000000000000a1';
  const SOLVER = { address: '0x00000000000000000000000000000000000000aa', type: 'json-rpc' } as const;
  const ERRORS = parseAbi(['error StandingWidenRefused(bytes32 key, uint8 reason)', 'error LenderIntentNothingToRoll()']);
  const KEY = `0x${'11'.repeat(32)}` as const;
  /** A chain whose fee is gas alone, so the fee is gas times price. */
  const CHAIN = 97;

  /** A real client over a node that answers the dry run with `answer`, or
   *  reverts it with `revert`, so the call is encoded and decoded for real. */
  function node(reply: { answer: Hex } | { revert: Hex }) {
    const calls: { method: string; to?: string }[] = [];
    const client = createPublicClient({
      transport: custom(
        {
          async request({ method, params }: { method: string; params?: unknown }) {
            calls.push({ method, to: (params as { to?: string }[] | undefined)?.[0]?.to });
            if (method === 'eth_call') {
              if ('answer' in reply) return reply.answer;
              throw Object.assign(new Error('execution reverted'), { code: 3, data: reply.revert });
            }
            if (method === 'eth_estimateGas') return '0xc350'; // 50,000
            if (method === 'eth_gasPrice') return '0x3';
            throw new Error(`unexpected ${method}`);
          },
        },
        { retryCount: 0 },
      ),
    });
    return { client: client as never, calls };
  }
  const routes = [
    rollRouteFor('roll', 'wallet', OWNER, DIAMOND)!,
    rollRouteFor('recommit', 'wallet', OWNER, DIAMOND)!,
    rollRouteFor('roll', 'adapter', OWNER, DIAMOND)!,
    rollRouteFor('recommit', 'adapter', OWNER, DIAMOND)!,
  ];
  const widen = (reason: number) => encodeErrorResult({ abi: ERRORS, errorName: 'StandingWidenRefused', args: [KEY, reason] });

  // The vault's refusal is in no exported ABI, so the roll pass declares it by
  // hand. The catalogue is built from the compiled contracts: a rename or a
  // changed argument there fails here.
  it.each(routes)('declares the vault\'s refusal as the contracts do ($functionName)', (route) => {
    const [[selector, row] = []] = errorsByName('StandingWidenRefused');
    const own = route.abi.find((x) => x.type === 'error' && x.name === 'StandingWidenRefused');
    expect(own && 'inputs' in own ? own.inputs.map((i) => ({ name: i.name, type: i.type })) : null).toEqual(row?.inputs);
    expect(selector).toBe(widen(8).slice(0, 10));
  });

  it.each(routes)('values $functionName by the amount it reports it sets aside', async (route) => {
    const n = node({ answer: encodeAbiParameters([{ type: 'uint256' }], [7n]) });
    expect(await quoteRoll(n.client, CHAIN, route, 5n, SOLVER as never)).toEqual({ kind: 'quoted', setAside: 7n, feeWei: 150_000n });
    expect(n.calls.find((c) => c.method === 'eth_call')?.to?.toLowerCase()).toBe(route.address);
  });

  it.each(routes)('leaves a loan outside its owner\'s signed terms to them, and prices nothing ($functionName)', async (route) => {
    const n = node({ revert: widen(8) });
    expect(await quoteRoll(n.client, CHAIN, route, 5n, SOLVER as never)).toMatchObject({ kind: 'refused', refusal: 'leftToClaim' });
    expect(n.calls.some((c) => c.method === 'eth_estimateGas')).toBe(false);
  });

  it.each(routes)('reads the Diamond\'s own refusals on every route ($functionName)', async (route) => {
    const n = node({ revert: encodeErrorResult({ abi: ERRORS, errorName: 'LenderIntentNothingToRoll' }) });
    expect(await quoteRoll(n.client, CHAIN, route, 5n, SOLVER as never)).toMatchObject({ kind: 'refused', refusal: 'leftToClaim' });
  });

  it('reports an amount the vault says is not free', async () => {
    const n = node({ revert: widen(9) });
    expect(await quoteRoll(n.client, CHAIN, routes[0], 5n, SOLVER as never)).toMatchObject({ kind: 'refused', refusal: 'failed' });
  });

  it('refuses a contract that reports no amount, rather than guess one', async () => {
    const n = node({ answer: '0x' });
    expect(await quoteRoll(n.client, CHAIN, routes[0], 5n, SOLVER as never)).toMatchObject({ kind: 'refused', refusal: 'failed' });
  });
});

describe('roll pass owner kinds', () => {
  const SOLVER = '0x00000000000000000000000000000000000000aa';
  const DIAMOND = '0x00000000000000000000000000000000000000d1';
  const WALLET = '0x00000000000000000000000000000000000000a1';
  const OURS = '0x00000000000000000000000000000000000000a2';
  const THEIRS = '0x00000000000000000000000000000000000000a3';
  const BROKEN = '0x00000000000000000000000000000000000000a4';
  const MUTE = '0x00000000000000000000000000000000000000a5';

  function ctx() {
    const readContract = vi.fn(async (req: { address: string; functionName: string; args?: readonly unknown[] }) => {
      if (req.functionName === 'isAggregatorAdapter') {
        const o = String(req.args?.[0]).toLowerCase();
        if (o === MUTE) throw new Error('reverted');
        return o !== WALLET;
      }
      if (req.functionName === 'keeper') {
        const a = req.address.toLowerCase();
        if (a === BROKEN) throw new Error('reverted');
        return a === OURS ? SOLVER : '0x00000000000000000000000000000000000000ee';
      }
      throw new Error(`unexpected read ${req.functionName}`);
    });
    const client = { readContract, multicall: multicallFromReads(readContract as never) };
    return { client, diamond: DIAMOND, chainId: 84532 } as never;
  }

  it('tells wallets, this keeper\'s adapters, other keepers\' adapters and unread owners apart', async () => {
    const kinds = await readRollOwnerKinds(ctx(), [WALLET, OURS, THEIRS, BROKEN, MUTE, OURS], SOLVER);
    expect(Object.fromEntries(kinds)).toEqual({
      [WALLET]: 'wallet',
      [OURS]: 'adapter',
      [THEIRS]: 'otherAdapter',
      [BROKEN]: 'unread',
      [MUTE]: 'unread',
    });
  });
});

describe('re-lend setting key per slot (#3934 K3)', () => {
  const row = (owner: string, slot: number): RollableIntentLoan => ({
    loanId: 1n,
    owner: owner as `0x${string}`,
    lendingAsset: '0x00000000000000000000000000000000000000Aa',
    collateralAsset: '0x0000000000000000000000000000000000000003',
    slot,
    amount: 10n,
    open: false,
    held: 0n,
  });

  it('is the same for two loans of one slot, whatever the address case', () => {
    expect(relendSlotKey(row('0x00000000000000000000000000000000000000Bb', 1))).toBe(
      relendSlotKey(row('0x00000000000000000000000000000000000000bB', 1)),
    );
  });

  it('differs between two slots of one owner and pair', () => {
    expect(relendSlotKey(row('0x00000000000000000000000000000000000000bb', 0))).not.toBe(
      relendSlotKey(row('0x00000000000000000000000000000000000000bb', 1)),
    );
  });
});
