/**
 * The version of an account's settings, stated with every step that adds to
 * its vault.
 *
 * Each change that loosens a vault (a higher risk level, a shorter delay, a
 * trusted address, protection switched off) gives the account's settings a
 * new version. A step of the owner that adds money or an NFT states the
 * version the owner was shown, and the protocol refuses it
 * (`SettingsChanged`) when the vault was loosened since. A vault that was
 * never loosened is at version 0, and a transaction that states nothing
 * counts as stating 0.
 *
 * This module is the one place the app decides it, and no flow does it for
 * itself:
 *
 *   - `sendWrite` passes every write through {@link settingsNamed}, which
 *     puts `nameSettingsVersion` before the step in one transaction;
 *   - the own rail's clients run a step's dry run and estimate the same way
 *     ({@link namingClient}), so a review isn't refused for a version the
 *     send itself will state;
 *   - what the user signs (an acceptance, a signed order) carries the version
 *     inside the signature, read by {@link shownSettingsVersion}.
 *
 * "Was shown" means: this browser remembers, per account and network, the
 * last version it told the user about. When the live one is another, the next
 * step that adds to the vault is stopped once, before any prompt, with plain
 * words; the same press again goes through.
 */
import { decodeFunctionResult, getAbiItem, toFunctionSelector, type Abi, type AbiFunction, type PublicClient } from 'viem';
import { VaultFactoryFacetABI } from '@vaipakam/contracts/abis';
import type { OwnStateClient } from '../../chain/ownRail';
import { copy } from '../../content/copy';
import type { MulticallCall } from '../abi/contractStructs';
import { stopped } from '../eligibility/refusal';
import { batchAbi, batchCall } from './batch';

type Hex = `0x${string}`;

/**
 * How a step the protocol may refuse with `SettingsChanged` states it:
 *
 * - `asks`: the user adds money, an NFT or a commitment of their own. The
 *   version is stated, and one the user was not told about stops the step
 *   once.
 * - `names`: a step that ends, protects or serves a loan and only sometimes
 *   touches the sender's own vault. The version is stated and the step is
 *   never held back.
 * - `signed`: the version is a field of what the user signs.
 */
export type SettingsStep = 'asks' | 'names' | 'signed';

/** Every write this app sends that can raise `SettingsChanged`, with the
 *  selector a batch carries it under. The unit test derives the set from the
 *  compiled contracts and this app's sources, and the selectors from the
 *  protocol's ABI, so the ABI itself isn't loaded here. */
export const SETTINGS_STEPS: Readonly<Record<string, readonly [SettingsStep, Hex]>> = {
  createOffer: ['asks', '0x3d25b8f9'],
  modifyOffer: ['asks', '0xf32a0de8'],
  depositToVault: ['asks', '0xf0d6024f'],
  depositVPFIToVaultWithPermit: ['asks', '0x856cfa3f'],
  adoptUntracked: ['asks', '0x46abe2ad'],
  addLendingBalance: ['asks', '0xef43bd47'],
  setRefillRule: ['asks', '0xb1b5a509'],
  agreeLoanChange: ['asks', '0x7d935eba'],
  borrowInstant: ['asks', '0xcf2c23cb'],

  addCollateral: ['names', '0xa8f35adf'],
  addCollateralFromVault: ['names', '0xa8231025'],
  addBasketCollateral: ['names', '0xdd6dca79'],
  addBasketCollateralFromVault: ['names', '0xf7f2846b'],
  createLoanSaleOffer: ['names', '0xde33bad9'],
  matchIntent: ['names', '0x7369e391'],
  matchOffers: ['names', '0x95d72bc8'],

  acceptBasketOffer: ['signed', '0x80088134'],
  acceptOffer: ['signed', '0xcecec28c'],
  acceptSignedOffer: ['signed', '0x2c44cc66'],
};

const KIND_BY_SELECTOR: ReadonlyMap<string, SettingsStep> = new Map(Object.values(SETTINGS_STEPS).map(([kind, selector]) => [selector, kind]));

const FACTORY = VaultFactoryFacetABI as Abi;
const NAME_STEP = 'nameSettingsVersion';
const NAME_SELECTOR = toFunctionSelector(getAbiItem({ abi: FACTORY, name: NAME_STEP }) as AbiFunction);

/** A protocol call, as a dry run or a write holds it. */
export interface NamedCall {
  abi: Abi;
  functionName: string;
  args?: readonly unknown[];
}

/** Which of the two stated kinds a call is, or null when nothing is stated
 *  beside it. A batch is `asks` as soon as one of its steps is. */
export function settingsStepKind(call: NamedCall): 'asks' | 'names' | null {
  const stated = (kind: SettingsStep | undefined) => (kind === 'asks' || kind === 'names' ? kind : null);
  if (call.functionName !== 'multicall') return stated(SETTINGS_STEPS[call.functionName]?.[0]);
  const items = call.args?.[0] as readonly MulticallCall[] | undefined;
  const selectors = (items ?? []).map((i) => i.callData.slice(0, 10).toLowerCase());
  // Stated already: a call this module prepared.
  if (selectors.includes(NAME_SELECTOR)) return null;
  const kinds = selectors.map((x) => stated(KIND_BY_SELECTOR.get(x)));
  return kinds.includes('asks') ? 'asks' : kinds.includes('names') ? 'names' : null;
}

/**
 * The call with `account`'s settings `version` stated before it, in one
 * transaction. Version 0 is what a step that states nothing counts as, so
 * such a call is returned as it is. A batch gets the statement as its first
 * step. Neither the statement nor a lone step may be skipped, so a refusal
 * reaches the reader with its own reason.
 */
export function withSettingsVersion(call: NamedCall, account: Hex, version: bigint): NamedCall {
  if (version === 0n || settingsStepKind(call) === null) return call;
  const statement = { abi: FACTORY, functionName: NAME_STEP, args: [account, version] };
  if (call.functionName !== 'multicall') return batchCall([statement, { ...call, args: call.args ?? [] }]);
  const [first] = batchCall([statement]).args[0];
  return { abi: batchAbi(FACTORY, call.abi), functionName: 'multicall', args: [[first!, ...(call.args![0] as readonly MulticallCall[])]] };
}

/** The part of a client the version is read through. */
export type SettingsReader = Pick<PublicClient, 'readContract'>;

/** The live version of `account`'s settings. Throws when it can't be read. */
export async function readSettingsVersion(c: SettingsReader, diamond: Hex, account: Hex, blockNumber?: bigint): Promise<bigint> {
  return BigInt((await c.readContract({ address: diamond, abi: FACTORY, functionName: 'settingsVersion', args: [account], blockNumber })) as bigint);
}

// ─── What this browser last told the user ─────────────────────────────────

/** What a browser that refuses to store was told: lasts as long as the page.
 *  It answers before the storage, which then still holds an older version. */
const remembered = new Map<string, bigint>();
const storeKey = (chainId: number, account: string) => `alpha05.settingsShown.v1:${chainId}:${account.toLowerCase()}`;

function lastShown(key: string): bigint {
  const told = remembered.get(key);
  if (told !== undefined) return told;
  try {
    const raw = window.localStorage.getItem(key);
    if (raw !== null) return /^\d{1,20}$/.test(raw) ? BigInt(raw) : 0n;
  } catch {
    // Storage is off, and this page has told nothing yet.
  }
  return 0n;
}

/** The refusal's code, for a caller that tells it from the others. */
export const SETTINGS_LOOSENED = 'SettingsLoosened';

/** Stops once when `version` isn't the one this browser last told the user
 *  about: the refusal is what tells them. Version 0 is a vault that was never
 *  loosened, so there is nothing to tell. */
export function requireShown(chainId: number, account: Hex, version: bigint): void {
  const key = storeKey(chainId, account);
  if (version === 0n || lastShown(key) === version) return;
  try {
    window.localStorage.setItem(key, version.toString());
    remembered.delete(key);
  } catch {
    remembered.set(key, version);
  }
  throw stopped(SETTINGS_LOOSENED, copy.flow.settingsLoosened.text);
}

/** The version a signature states: read live and shown first, so the user
 *  never signs for settings this browser didn't tell them about. One that
 *  can't be read is never signed. */
export async function shownSettingsVersion(own: Pick<OwnStateClient, 'chainId' | 'account' | 'read'>, diamond: Hex): Promise<bigint> {
  const { value } = await own.read((c) => readSettingsVersion(c, diamond, own.account));
  requireShown(own.chainId, own.account, value);
  return value;
}

/**
 * The call as it goes to the wallet. A version no reader answers isn't
 * stated: the protocol then takes it as 0 and refuses the step by name if the
 * vault was ever loosened, so nothing is added on an unknown.
 */
export async function settingsNamed(call: NamedCall, where: { diamond: Hex; chainId: number; account: Hex; readers: readonly (() => Promise<SettingsReader>)[] }): Promise<NamedCall> {
  const kind = settingsStepKind(call);
  if (kind === null) return call;
  for (const reader of where.readers) {
    let version: bigint;
    try {
      version = await readSettingsVersion(await reader(), where.diamond, where.account);
    } catch {
      continue;
    }
    if (kind === 'asks') requireShown(where.chainId, where.account, version);
    return withSettingsVersion(call, where.account, version);
  }
  return call;
}

type DryRun = NamedCall & { address: Hex; account?: Hex | { address: Hex }; blockNumber?: bigint };

/**
 * A client whose dry runs and gas estimates state the sender's settings
 * version as the send will, and ask nothing of the user. The answer is the
 * step's own, whether or not a statement went before it.
 */
export function namingClient<C extends Pick<PublicClient, 'readContract' | 'simulateContract' | 'estimateContractGas'>>(client: C): C {
  const named = async (req: DryRun): Promise<NamedCall> => {
    const account = typeof req.account === 'object' ? req.account.address : req.account;
    if (!account || settingsStepKind(req) === null) return req;
    try {
      return withSettingsVersion(req, account, await readSettingsVersion(client, req.address, account, req.blockNumber));
    } catch {
      return req;
    }
  };
  return {
    ...client,
    simulateContract: async (req: DryRun) => {
      const call = await named(req);
      if (call === req) return client.simulateContract(req as never);
      const { abi, functionName, args } = call;
      const ran = (await client.simulateContract({ ...req, abi, functionName, args } as never)) as { result: unknown };
      const steps = (ran.result as readonly { success: boolean; returnData: Hex }[]).slice(1);
      const result = req.functionName === 'multicall' ? steps : decodeFunctionResult({ abi: req.abi, functionName: req.functionName, data: steps[0]!.returnData });
      return { ...ran, result };
    },
    estimateContractGas: async (req: DryRun) => {
      const { abi, functionName, args } = await named(req);
      return client.estimateContractGas({ ...req, abi, functionName, args } as never);
    },
  } as C;
}
