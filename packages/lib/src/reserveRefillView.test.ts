import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionResult, type Address, type Hex, type Log } from 'viem';
import planAbi from '../../contracts/src/abis/StandingInstructionPlanFacet.json';
import {
  VAULT_REFILL_ABI,
  checkRefillRule,
  effectiveLevels,
  endRefillCall,
  readReserveRefillWith,
  refillBinding,
  refillLive,
  refillRowKey,
  refillRuleEnded,
  refillSkip,
  refillStatus,
  type RefillFacts,
  type RefillIo,
  type RefillRoom,
} from './reserveRefillView';

const E18 = 10n ** 18n;
const a = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as Address;
const OWNER = a(0xaa);
const VAULT = a(0xbb);
const ASSET = a(0xcc);
const ZERO = a(0);
const sol = (path: string) => readFileSync(fileURLToPath(new URL(`../../../contracts/src/${path}`, import.meta.url)), 'utf8');

const rule = {
  commitment: `0x${'11'.repeat(32)}` as Hex,
  asset: ASSET,
  ended: false,
  triggerHf: (13n * E18) / 10n,
  targetHf: (16n * E18) / 10n,
  floor: 100n,
  maxPerRefill: 50n,
  maxPerWindow: 200n,
  endsAt: 2_000n,
};
const room = (over: Partial<RefillRoom> = {}): RefillRoom => ({ rule, room: 50n, reason: 0, nextAt: 0n, windowLeft: 200n, aboveFloor: 400n, window: 86_400n, spacing: 3_600n, ...over });
const facts = (over: Partial<RefillFacts> = {}): RefillFacts => ({
  enabled: true,
  borrowingId: 7n,
  owner: OWNER,
  vault: VAULT,
  setter: OWNER,
  ender: OWNER,
  topUpTriggerHf: (14n * E18) / 10n,
  topUpTargetHf: (17n * E18) / 10n,
  targetMaxHf: 3n * E18,
  basket: false,
  asset: ASSET,
  priced: true,
  reserved: 5n,
  free: 500n,
  accountSkip: 0,
  collateralElsewhere: null,
  room: room(),
  plan: { gap: 0n, room: 0n, amount: 0n, reason: 0, nextAt: 0n, binding: 0 },
  nowSec: 1_000n,
  ...over,
});

type Comp = { name?: string; type: string; components?: readonly Comp[] };
const shape = (c: readonly Comp[]): unknown => c.map((x) => (x.components ? [x.name, x.type, shape(x.components)] : [x.name, x.type]));

describe('the vault fragments match the contract', () => {
  it('RefillRoom, as the exported plan carries it', () => {
    const plan = (planAbi as unknown as { name?: string; outputs?: Comp[] }[]).find((e) => e.name === 'refillPlan')!;
    const compiled = plan.outputs![0]!.components!.find((c) => c.name === 'vault')!;
    const mine = VAULT_REFILL_ABI.find((e) => e.type === 'function' && e.name === 'refillRoomOf') as unknown as { outputs: Comp[] };
    expect(shape(mine.outputs[0]!.components!)).toEqual(shape(compiled.components!));
  });
  it('the two entries and the event, as VaultLedger and its library declare them', () => {
    const ledger = sol('vault/VaultLedger.sol');
    expect(ledger).toContain('function endRefillRule(uint256 borrowingId) external');
    expect(ledger).toContain('function refillRoomOf(uint256 borrowingId) external view returns (LT.RefillRoom memory');
    expect(sol('vault/LibVaultLienRows.sol')).toContain('event RefillRuleEnded(bytes32 indexed key, bytes32 indexed commitment, uint8 by);');
    expect(sol('VaipakamVaultImplementation.sol')).toContain('function ledger(bytes calldata data) external returns (bytes memory)');
  });
  it('the row key uses the contract class and reserve kind', () => {
    const t = sol('vault/LibVaultLienTypes.sol');
    expect(t).toContain('uint8 internal constant RESERVE = 5;');
    expect(t).toContain('uint8 internal constant REFILL_RESERVE_KIND = 1;');
    expect(t).toContain('return (borrowingId << 8) | kind;');
  });
});

describe('refillStatus', () => {
  const k = (over: Partial<RefillRoom>, top = E18) => refillStatus({ room: room(over), topUpTriggerHf: top });
  it.each([
    [{ rule: null, reason: 1 }, { kind: 'none' }],
    [{ rule: { ...rule, ended: true }, reason: 1 }, { kind: 'ended' }],
    [{ reason: 2 }, { kind: 'expired', at: 2_000n }],
    [{ reason: 3 }, { kind: 'locked' }],
    [{ reason: 4 }, { kind: 'stopped', why: 'recovered' }],
    [{ reason: 5 }, { kind: 'stopped', why: 'changed' }],
    [{ reason: 6, nextAt: 9n }, { kind: 'waiting', why: 'unlock', until: 9n }],
    [{ reason: 7, nextAt: 9n }, { kind: 'waiting', why: 'spacing', until: 9n }],
    [{ reason: 11 }, { kind: 'otherAsset' }],
    [{ reason: 42 }, { kind: 'other', reason: 42 }],
    [{ windowLeft: 0n }, { kind: 'noRoom', why: 'window' }],
    [{ aboveFloor: 0n }, { kind: 'noRoom', why: 'floor' }],
    [{}, { kind: 'ready' }],
  ] as const)('%#', (over, want) => expect(k(over as Partial<RefillRoom>)).toEqual(want));
  it('says a rule with no top-up to serve does nothing', () => {
    expect(k({}, 0n)).toEqual({ kind: 'noTopUp' });
  });
  it('offers ending only on a rule that can still refill', () => {
    expect(refillLive({ kind: 'locked' })).toBe(true);
    expect(refillLive({ kind: 'noTopUp' })).toBe(true);
    for (const s of [{ kind: 'none' }, { kind: 'ended' }, { kind: 'expired', at: 1n }, { kind: 'stopped', why: 'changed' }] as const) expect(refillLive(s)).toBe(false);
  });
});

describe('checkRefillRule', () => {
  const codes = (r = rule, f = facts(), w: string = OWNER) => checkRefillRule(r, f, w).map((x) => x.code);
  it('finds nothing against a rule the contract takes', () => expect(codes()).toEqual([]));
  it('names each refusal of the values', () => {
    expect(codes({ ...rule, targetHf: 4n * E18 })).toEqual(['targetAboveMax']);
    expect(codes({ ...rule, triggerHf: rule.targetHf })).toEqual(['triggerNotBelowTarget']);
    expect(codes({ ...rule, maxPerRefill: 0n, maxPerWindow: 0n })).toEqual(['zeroLimit', 'zeroLimit']);
    expect(codes({ ...rule, endsAt: 1_000n })).toEqual(['endPassed']);
    expect(codes({ ...rule, endsAt: 1_001n })).toEqual([]);
  });
  it('names each reason no rule can be recorded', () => {
    expect(codes(rule, facts({ enabled: false }))).toEqual(['switchOff']);
    expect(codes(rule, facts({ setter: null }))).toEqual(['notSetter']);
    expect(codes(rule, facts(), a(1))).toEqual(['notSetter']);
    expect(codes(rule, facts({ accountSkip: 7 }))).toEqual(['accountLocked']);
    expect(codes(rule, facts({ topUpTriggerHf: 0n }))).toEqual(['noTopUp']);
    expect(codes(rule, facts({ asset: null, priced: null }))).toEqual(['legNotNamed']);
    expect(codes(rule, facts({ priced: false }))).toEqual(['notPriced']);
    expect(codes(rule, facts({ collateralElsewhere: { loanId: 3n, vaultOwner: a(9) } }))).toEqual(['collateralElsewhere']);
  });
  it('does not turn an unread price into a refusal', () => expect(codes(rule, facts({ priced: null }))).toEqual([]));
});

describe('the levels, bindings and skip reasons', () => {
  it('never act past the top-up', () => {
    expect(effectiveLevels({ triggerHf: 20n, targetHf: 30n }, 15n, 18n)).toEqual({ triggerHf: 15n, targetHf: 18n });
    expect(effectiveLevels({ triggerHf: 12n, targetHf: 14n }, 15n, 18n)).toEqual({ triggerHf: 12n, targetHf: 14n });
  });
  it('match the codes the contracts state', () => {
    const plan = sol('facets/StandingInstructionPlanFacet.sol');
    for (const [name, code, want] of [['BINDS_GAP', 1, 'need'], ['BINDS_PER_REFILL', 2, 'perRefill'], ['BINDS_WINDOW', 3, 'perDay'], ['BINDS_FLOOR', 4, 'floor'], ['BINDS_OWN', 5, 'spendable']] as const) {
      expect(plan).toContain(`${name} = ${code};`);
      expect(refillBinding(code)).toBe(want);
    }
    for (const [name, code, want] of [['REFILL_WINDOW_USED', 9, 'perDayUsed'], ['REFILL_AT_FLOOR', 10, 'atFloor'], ['REFILL_OWN_SHORT', 12, 'nothingSpendable']] as const) {
      expect(plan).toContain(`${name} = ${code};`);
      expect(refillSkip(code)).toBe(want);
    }
    expect(sol('facets/ReserveRefillFacet.sol')).toContain('REFILL_REFUSED = 13;');
    expect(refillSkip(13)).toBe('refused');
    expect(refillSkip(0)).toBeNull();
    expect(refillSkip(99)).toBeNull();
    expect(refillBinding(0)).toBeNull();
  });
});

describe('readReserveRefillWith', () => {
  const MISSING = new Error('FunctionDoesNotExist');
  const stored = { ...rule, owner: OWNER, signers: `0x${'00'.repeat(32)}` as Hex, recoveryOuts: 0n };
  const raw = { rule: stored, room: 50n, reason: 0, nextAt: 0n, windowLeft: 200n, aboveFloor: 400n, rowAmount: 5n, window: 86_400n, spacing: 3_600n };
  const io = (over: Record<string, unknown> = {}): RefillIo => {
    const answers: Record<string, unknown> = {
      reserveRefillEnabled: false,
      borrowingOf: 7n,
      getBorrowing: { owner: OWNER, collateralAsset: ASSET, instructions: { topUpTriggerHf: 14n, topUpTargetHf: 17n }, countedLoans: [1n, 2n] },
      getUserVaultAddress: VAULT,
      getBorrowingReserve: { collateralAsset: ASSET, collateralReserve: 5n, accountSkipNow: 0 },
      getStandingInstructionConfig: { targetMaxHf: 30n },
      refillPlan: { gap: 0n, room: 0n, amount: 0n, reason: 0, nextAt: 0n, binding: 0 },
      getLoanDetails: { borrower: OWNER },
      liquidityAnswer: [0, '0x0000000000000000000000000000000000000000'],
      freeHolding: 500n,
      vaultOwner: OWNER,
      ledger: encodeFunctionResult({ abi: VAULT_REFILL_ABI, functionName: 'refillRoomOf', result: raw }),
      ...over,
    };
    const answer = async (name: string) => {
      const v = answers[name];
      if (v instanceof Error) throw v;
      return v as never;
    };
    return { read: (n) => answer(n), readAt: (_to, _abi, n) => answer(n), blockTime: async () => 1_000n, isMissing: (e) => e === MISSING };
  };

  it('reads the rule from the vault while the switch is off', async () => {
    const s = await readReserveRefillWith(io(), 1n);
    expect(s).toMatchObject({ kind: 'ready', enabled: false, setter: OWNER, ender: OWNER, asset: ASSET, priced: true, free: 500n, basket: false, collateralElsewhere: null });
    if (s.kind === 'ready') expect(s.room.rule).toEqual(rule);
  });
  it('a Diamond without the refill is unsupported; a loan in no borrowing says so', async () => {
    expect(await readReserveRefillWith(io({ reserveRefillEnabled: MISSING }), 1n)).toEqual({ kind: 'unsupported' });
    expect(await readReserveRefillWith(io({ borrowingOf: 0n }), 1n)).toEqual({ kind: 'noBorrowing', enabled: false });
  });
  it('an empty record is no rule, and a failed vault read is never "no rule"', async () => {
    const empty = { ...raw, rule: { ...stored, commitment: `0x${'00'.repeat(32)}` as Hex } };
    const s = await readReserveRefillWith(io({ ledger: encodeFunctionResult({ abi: VAULT_REFILL_ABI, functionName: 'refillRoomOf', result: empty }) }), 1n);
    expect(s.kind === 'ready' && s.room.rule).toBeNull();
    await expect(readReserveRefillWith(io({ ledger: new Error('rpc') }), 1n)).rejects.toThrow('rpc');
    await expect(readReserveRefillWith(io({ reserveRefillEnabled: new Error('rpc') }), 1n)).rejects.toThrow('rpc');
  });
  it('after an owner replacement nobody records and the vault owner ends', async () => {
    expect(await readReserveRefillWith(io({ vaultOwner: a(0xdd) }), 1n)).toMatchObject({ setter: null, ender: a(0xdd) });
  });
  it('a basket with no named leg, and a loan kept in another vault', async () => {
    const s = await readReserveRefillWith(
      io({
        getBorrowing: { owner: OWNER, collateralAsset: ZERO, instructions: { topUpTriggerHf: 14n, topUpTargetHf: 17n }, countedLoans: [1n] },
        getBorrowingReserve: { collateralAsset: ZERO, collateralReserve: 0n, accountSkipNow: 0 },
        getLoanDetails: { borrower: a(0xee) },
      }),
      1n,
    );
    expect(s).toMatchObject({ basket: true, asset: null, priced: null, free: null, collateralElsewhere: { loanId: 1n, vaultOwner: a(0xee) } });
  });
  it('an unread price or balance is unknown, not a figure', async () => {
    expect(await readReserveRefillWith(io({ liquidityAnswer: new Error('x'), freeHolding: new Error('x') }), 1n)).toMatchObject({ priced: null, free: null });
  });
});

describe('ending the rule', () => {
  it('calls the vault itself with the encoded end', () => {
    const c = endRefillCall(VAULT, 7n);
    expect(c.address).toBe(VAULT);
    expect(c.functionName).toBe('ledger');
    expect(decodeFunctionData({ abi: VAULT_REFILL_ABI, data: c.args[0] })).toEqual({ functionName: 'endRefillRule', args: [7n] });
  });
  it('is measured from that vault’s own log for that borrowing', () => {
    const log = (address: Address, b: bigint) =>
      ({
        address,
        topics: encodeEventTopics({ abi: VAULT_REFILL_ABI, eventName: 'RefillRuleEnded', args: { key: refillRowKey(b), commitment: rule.commitment } }),
        data: encodeAbiParameters([{ type: 'uint8' }], [1]),
      }) as unknown as Log;
    expect(refillRuleEnded([log(VAULT, 7n)], VAULT, 7n)).toBe(true);
    expect(refillRuleEnded([log(VAULT, 8n)], VAULT, 7n)).toBe(false);
    expect(refillRuleEnded([log(ASSET, 7n)], VAULT, 7n)).toBe(false);
  });
});
