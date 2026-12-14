/**
 * ACC-34 — the wallet's keeper permissions on this network: the master
 * switch, the keepers it approved (at most five) and the actions each may
 * drive, read in one block, and the one change a step sends.
 *
 * Nothing acts until the wallet turns the master switch on. A loan step
 * (`requireKeeperFor`) also needs the loan or offer itself to name the keeper
 * (set where the loan or offer is shown); an account step
 * (`requireKeeperForPrincipal`: the signed fill, the auto-roll and the lock)
 * needs only the switch and the action, so the receipt says so. Which keeper
 * this app runs on a network is the deployment record's, never a guess.
 */
import { getAddress, type Abi, type PublicClient } from 'viem';
import { AdminFacetABI, ProfileFacetABI } from '@vaipakam/contracts/abis';
import { getDeployment } from '@vaipakam/contracts/deployments';
import type { CopyKey } from '../copy/useCopy';

type Hex = `0x${string}`;

export const PROFILE_ABI = ProfileFacetABI as Abi;
const ADMIN_ABI = AdminFacetABI as Abi;

/** `LibVaipakam.MAX_APPROVED_KEEPERS`: the most keepers a wallet may hold
 *  that the platform has not stopped. */
export const MAX_KEEPERS = 5;

/** `LibVaipakam.MAX_KEEPER_LIST_ENTRIES`: the most entries the wallet's list
 *  may hold, stopped keepers included (#4325). */
export const MAX_KEEPER_LIST_ENTRIES = 2 * MAX_KEEPERS;

/** Whose side an action drives. */
export type ActionSide = 'lender' | 'borrower' | 'account';

/** Where an action reaches: `loan` only on a loan or offer that names the
 *  keeper, `account` across the wallet once the switch is on. */
export type ActionScope = 'loan' | 'account';

/** Every action bit the protocol lets a wallet grant (`KEEPER_ACTION_*`),
 *  in bit order, with whose side it drives, where it reaches and the line
 *  that explains it. Bit 4 (the old refinance delegation) and bits 0 to 3, 5
 *  and 7 (see `RETIRED_ACTIONS`) are retired, and granting them is refused. */
export const KEEPER_ACTIONS: readonly { bit: number; side: ActionSide; scope: ActionScope; key: CopyKey }[] = [
  { bit: 1 << 6, side: 'lender', scope: 'account', key: 'keepers.actSignedFill' },
  { bit: 1 << 8, side: 'account', scope: 'account', key: 'keepers.actLock' },
];

/** The bits a keeper may still hold from an older grant that no step
 *  reads any more, each with the name it went by: finishing a lender sale
 *  (0x01), finishing an offset close (0x02), starting a lender sale (0x04),
 *  starting an early close (0x08), extending a loan (0x20) and
 *  putting repaid money back into standing offers (0x80). Those steps need no
 *  keeper permission now, and `approveKeeper` / `setKeeperActions` refuse them, so a save clears
 *  them rather than sending them back. */
export const RETIRED_ACTIONS: readonly { bit: number; key: CopyKey }[] = [
  { bit: 1 << 0, key: 'keepers.retiredCompleteSale' },
  { bit: 1 << 1, key: 'keepers.retiredCompleteOffset' },
  { bit: 1 << 2, key: 'keepers.retiredStartSale' },
  { bit: 1 << 3, key: 'keepers.retiredStartPreclose' },
  // #3934 (K3): anyone may send an extension inside both sides' limits, and
  // anyone may roll or re-commit a slot's loans while its "lend again what
  // comes back" setting is on (the owner always), so neither needs a keeper.
  { bit: 1 << 5, key: 'keepers.retiredExtend' },
  { bit: 1 << 7, key: 'keepers.retiredAutoRoll' },
];

/** The retired bits together. */
export const RETIRED_MASK = RETIRED_ACTIONS.reduce((m, a) => m | a.bit, 0);

/** The bits that reach across the account without a loan naming the keeper. */
export const ACCOUNT_ACTIONS = KEEPER_ACTIONS.filter((a) => a.scope === 'account').reduce((m, a) => m | a.bit, 0);

/** `KEEPER_ACTION_ALL`: every grantable bit (0x140). */
export const ALL_ACTIONS = KEEPER_ACTIONS.reduce((m, a) => m | a.bit, 0);

/** The part of a held mask a change may send back: its grantable bits. */
export function liveActions(mask: number): number {
  return mask & ALL_ACTIONS;
}

/** The retired actions a held mask still carries, in bit order. */
export function retiredIn(mask: number): (typeof RETIRED_ACTIONS)[number][] {
  return RETIRED_ACTIONS.filter((a) => (mask & a.bit) !== 0);
}

export interface KeeperGrant {
  keeper: Hex;
  actions: number;
  /** #4325 — whether governance stopped this keeper for every account
   *  (`isKeeperStopped`). A stopped keeper can take no step and does not
   *  count toward `MAX_KEEPERS`. Null when it could not be read, and then
   *  counted as live, so the app never offers a place it cannot show is
   *  free. Absent means the same as null. */
  stopped?: boolean | null;
}

export interface KeeperSettings {
  access: boolean;
  keepers: KeeperGrant[];
  blockNumber: bigint;
}

export async function readKeeperSettings(c: PublicClient, diamond: Hex, account: Hex, blockNumber?: bigint): Promise<KeeperSettings> {
  const block = blockNumber ?? (await c.getBlockNumber({ cacheTime: 0 }));
  const at = { blockNumber: block };
  const read = <T>(functionName: string, args: readonly unknown[]) => c.readContract({ address: diamond, abi: PROFILE_ABI, functionName, args, ...at }) as Promise<T>;
  const [access, list] = await Promise.all([read<boolean>('getKeeperAccess', [account]), read<readonly Hex[]>('getApprovedKeepers', [account])]);
  const stoppedOf = (k: Hex) =>
    (c.readContract({ address: diamond, abi: ADMIN_ABI, functionName: 'isKeeperStopped', args: [k], ...at }) as Promise<boolean>).then(
      (v) => v,
      () => null,
    );
  const keepers = await Promise.all(
    list.map(async (k) => {
      const [actions, stopped] = await Promise.all([read<number>('getKeeperActions', [account, k]), stoppedOf(k)]);
      return { keeper: getAddress(k), actions: Number(actions), stopped };
    }),
  );
  return { access, keepers, blockNumber: block };
}

/** The approved keepers that count toward `MAX_KEEPERS`: every one not
 *  read as stopped. */
export function liveKeeperCount(s: KeeperSettings): number {
  return s.keepers.filter((k) => k.stopped !== true).length;
}

/** The approved keepers the platform stopped. */
export function stoppedKeepers(s: KeeperSettings): KeeperGrant[] {
  return s.keepers.filter((k) => k.stopped === true);
}

/** Whether one more keeper may be approved, by the contract's two bounds
 *  (`approveKeeper`): the whole list, stopped keepers included, and the live
 *  keepers. */
export function addRoom(s: KeeperSettings): 'open' | 'full' | 'listFull' {
  if (s.keepers.length >= MAX_KEEPER_LIST_ENTRIES) return 'listFull';
  return liveKeeperCount(s) >= MAX_KEEPERS ? 'full' : 'open';
}

/** The keeper this app runs on `chainId`, from the deployment record; null
 *  where the record names none. */
export function networkKeeper(chainId: number): Hex | null {
  const k = (getDeployment(chainId) as { keeperAddress?: unknown } | undefined)?.keeperAddress;
  return typeof k === 'string' && /^0x[0-9a-fA-F]{40}$/.test(k) ? getAddress(k) : null;
}

/** The change a step sends. */
export type KeeperChange =
  | { kind: 'access'; on: boolean }
  | { kind: 'approve'; keeper: Hex; actions: number }
  | { kind: 'actions'; keeper: Hex; actions: number }
  | { kind: 'revoke'; keeper: Hex };

export function changeCall(c: KeeperChange): { functionName: string; args: readonly unknown[] } {
  switch (c.kind) {
    case 'access':
      return { functionName: 'setKeeperAccess', args: [c.on] };
    case 'approve':
      return { functionName: 'approveKeeper', args: [c.keeper, c.actions] };
    case 'actions':
      return { functionName: 'setKeeperActions', args: [c.keeper, c.actions] };
    case 'revoke':
      return { functionName: 'revokeKeeper', args: [c.keeper] };
  }
}

export const CHANGE_SIGNATURES: Readonly<Record<KeeperChange['kind'], string>> = {
  access: 'setKeeperAccess(bool)',
  approve: 'approveKeeper(address,uint16)',
  actions: 'setKeeperActions(address,uint16)',
  revoke: 'revokeKeeper(address)',
};

function grantOf(s: KeeperSettings, keeper: Hex): KeeperGrant | null {
  return s.keepers.find((k) => k.keeper.toLowerCase() === keeper.toLowerCase()) ?? null;
}

/** Whether a change gives a keeper more than it has now: switching access
 *  on, a new keeper, or an action it did not hold. Only such a change asks
 *  for the Terms; taking a permission away never does. */
export function widens(c: KeeperChange, s: KeeperSettings): boolean {
  if (c.kind === 'access') return c.on;
  if (c.kind === 'approve') return true;
  if (c.kind === 'revoke') return false;
  const held = grantOf(s, c.keeper)?.actions ?? 0;
  return (c.actions & ~held) !== 0;
}

/** Why a change cannot be sent on `s`, as a copy key; null when it can. */
export function changeRefusal(c: KeeperChange, s: KeeperSettings): CopyKey | null {
  switch (c.kind) {
    case 'access':
      return s.access === c.on ? 'keepers.already' : null;
    case 'approve':
      if (c.actions === 0 || (c.actions & ~ALL_ACTIONS) !== 0) return 'keepers.pickAction';
      if (grantOf(s, c.keeper)) return 'keepers.alreadyApproved';
      return addRoom(s) === 'listFull' ? 'keepers.listFull' : addRoom(s) === 'full' ? 'keepers.full' : null;
    case 'actions': {
      const g = grantOf(s, c.keeper);
      if (!g) return 'keepers.notApproved';
      if (c.actions === 0 || (c.actions & ~ALL_ACTIONS) !== 0) return 'keepers.pickAction';
      return g.actions === c.actions ? 'keepers.already' : null;
    }
    case 'revoke':
      return grantOf(s, c.keeper) ? null : 'keepers.notApproved';
  }
}

/** Whether a re-read moved anything the change's receipt states. */
export function changeMoved(c: KeeperChange, a: KeeperSettings, b: KeeperSettings): boolean {
  if (a.access !== b.access) return true;
  if (c.kind === 'access') return false;
  if (c.kind === 'approve' && (a.keepers.length !== b.keepers.length || liveKeeperCount(a) !== liveKeeperCount(b))) return true;
  return (grantOf(a, c.keeper)?.actions ?? 0) !== (grantOf(b, c.keeper)?.actions ?? 0);
}

/** The actions a mask holds, in bit order. */
export function actionsIn(mask: number): (typeof KEEPER_ACTIONS)[number][] {
  return KEEPER_ACTIONS.filter((a) => (mask & a.bit) !== 0);
}

/** Whether the change's effect reads back at `after`. */
export function changeLanded(c: KeeperChange, after: KeeperSettings): boolean {
  switch (c.kind) {
    case 'access':
      return after.access === c.on;
    case 'approve':
    case 'actions':
      return grantOf(after, c.keeper)?.actions === c.actions;
    case 'revoke':
      return grantOf(after, c.keeper) === null;
  }
}
