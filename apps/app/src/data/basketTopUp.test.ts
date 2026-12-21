/**
 * #4537 A4 — the basket top-up card states only what a receipt measured:
 * each parser reads its event from the Diamond's own logs, for the wallet
 * that acted, and says nothing when the receipt does not carry it.
 */
import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, type AbiEvent, type Address, type Hex, type Log } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { collateralFunded, reserveLegSet, topUpLevelsSet } from './basketTopUp';

const DIAMOND = '0x00000000000000000000000000000000000000d1' as Address;
const OTHER = '0x00000000000000000000000000000000000000e2' as Address;
const ME = '0x0000000000000000000000000000000000000a11' as Address;
const YOU = '0x0000000000000000000000000000000000000b22' as Address;
const WETH = '0x0000000000000000000000000000000000000c33' as Address;

function eventDef(name: string): AbiEvent {
  const def = (DIAMOND_ABI_VIEM as readonly { type: string; name?: string }[]).find(
    (e) => e.type === 'event' && e.name === name,
  );
  if (!def) throw new Error(`no event ${name} in the Diamond ABI`);
  return def as AbiEvent;
}

function logOf(name: string, args: Record<string, unknown>, address: Address = DIAMOND): Log {
  const def = eventDef(name);
  const topics = encodeEventTopics({ abi: [def], eventName: name, args } as never) as Hex[];
  const data = encodeAbiParameters(
    def.inputs.filter((i) => !i.indexed),
    def.inputs.filter((i) => !i.indexed).map((i) => args[i.name as string]),
  );
  return {
    address,
    topics: topics as [Hex, ...Hex[]],
    data,
    blockHash: null,
    blockNumber: null,
    logIndex: null,
    transactionHash: null,
    transactionIndex: null,
    removed: false,
  } as Log;
}

const funded = (holder: Address, kind: number, address?: Address) =>
  logOf(
    'BorrowingReserveFunded',
    { borrowingId: 7n, holder, kind, asset: WETH, amount: 5n * 10n ** 17n, reserved: 2n * 10n ** 18n },
    address,
  );

describe('collateralFunded', () => {
  it('reads the measured amount and the reserve after it, for the holder that acted', () => {
    expect(collateralFunded([funded(ME, 1)], DIAMOND, ME)).toEqual({
      borrowingId: 7n,
      asset: WETH,
      amount: 5n * 10n ** 17n,
      reserved: 2n * 10n ** 18n,
    });
  });
  it('ignores the payment reserve, another holder and another contract', () => {
    expect(collateralFunded([funded(ME, 0)], DIAMOND, ME)).toBeNull();
    expect(collateralFunded([funded(YOU, 1)], DIAMOND, ME)).toBeNull();
    expect(collateralFunded([funded(ME, 1, OTHER)], DIAMOND, ME)).toBeNull();
  });
});

describe('reserveLegSet', () => {
  it('reads the asset the owner named', () => {
    const log = logOf('ReserveLegSet', { borrowingId: 7n, owner: ME, by: ME, asset: WETH, settingsVersion: 3n });
    expect(reserveLegSet([log], DIAMOND, ME)).toEqual({ borrowingId: 7n, asset: WETH });
    expect(reserveLegSet([log], DIAMOND, YOU)).toBeNull();
    expect(reserveLegSet([], DIAMOND, ME)).toBeNull();
  });
});

describe('topUpLevelsSet', () => {
  it('reads the levels the instruction recorded', () => {
    const log = logOf('StandingInstructionsSet', {
      borrowingId: 7n,
      owner: ME,
      setBy: ME,
      topUpTriggerHf: 12n * 10n ** 17n,
      topUpTargetHf: 15n * 10n ** 17n,
      payInterest: false,
      repayAtDue: false,
      repayLeadSeconds: 0n,
      settingsVersion: 4n,
    });
    expect(topUpLevelsSet([log], DIAMOND, ME)).toEqual({ trigger: 12n * 10n ** 17n, target: 15n * 10n ** 17n });
    expect(topUpLevelsSet([log], DIAMOND, YOU)).toBeNull();
  });
});
