/**
 * The version of an account's settings, stated with every step that adds to
 * its vault.
 *
 * Each change that loosens a vault (a higher risk level, a shorter delay, a
 * trusted address, protection switched off) gives the account's settings a
 * new version. A step of the owner that adds money or an NFT states the
 * version the owner was shown, and the contracts refuse it (`SettingsChanged`)
 * when the vault was loosened since. A vault that was never loosened is at
 * version 0, and a transaction that states nothing counts as stating 0.
 *
 * This module is the one place the app decides it:
 *
 *   - `useDiamondWrite` passes every send through {@link settingsNamedStep},
 *     which puts `nameSettingsVersion` before the step in one transaction;
 *   - a step the user signs (an acceptance, a signed offer) carries the
 *     version inside the signature, read by {@link shownSettingsVersion};
 *   - a dry run or an estimate uses {@link simulateNamedStep} or
 *     {@link namedPreviewStep}, so it is not refused for a version the send
 *     itself will state.
 *
 * What "was shown" means here: this browser remembers, per account and
 * network, the last version it told the user about. When the live one is
 * another, the next step that adds to the vault is refused once with plain
 * words, and the same press again goes through.
 */
import {
  decodeFunctionData,
  decodeFunctionResult,
  encodeFunctionData,
  type Abi,
  type PublicClient,
  type StateOverride,
} from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { copy } from '../content/copy';

type Hex = `0x${string}`;

/**
 * How a step that the contracts may refuse with `SettingsChanged` states
 * the version:
 *
 * - `asks`: the user adds money, an NFT or a commitment of their own. The
 *   version is stated, and a version the user was not told about yet stops
 *   the step once.
 * - `names`: a step that ends, protects or serves a loan and only sometimes
 *   touches the sender's own vault. The version is stated and the step is
 *   never held back.
 * - `signed`: the version is a field of what the user signs.
 * - `not-sent`: no screen of this app sends it.
 * - `diamond-only`: an `address(this)`-gated or token-callback entry; a
 *   wallet call reverts.
 */
export type SettingsStep = 'asks' | 'names' | 'signed' | 'not-sent' | 'diamond-only';

/** Every state-changing Diamond function that can raise `SettingsChanged`.
 *  `settingsVersion.test.ts` derives the same set from the compiled
 *  contracts and fails on a difference. */
export const SETTINGS_STEPS: Readonly<Record<string, SettingsStep>> = {
  createOffer: 'asks',
  modifyOffer: 'asks',
  setOfferAmount: 'asks',
  setOfferCollateral: 'asks',
  depositToVault: 'asks',
  depositVPFIToVault: 'asks',
  depositVPFIToVaultWithPermit: 'asks',
  adoptUntracked: 'asks',
  fundBorrowingReserve: 'asks',
  setRefillRule: 'asks',
  agreeLoanChange: 'asks',

  addCollateral: 'names',
  createLoanSaleOffer: 'names',
  matchOffers: 'names',
  offsetWithNewOffer: 'names',

  acceptBasketOffer: 'signed',
  acceptOffer: 'signed',
  acceptSignedOffer: 'signed',

  acceptOfferWithPermit: 'not-sent',
  acceptSignedBasketOffer: 'not-sent',
  acceptSignedOfferWithPermit: 'not-sent',
  addBasketCollateral: 'not-sent',
  addBasketCollateralFromVault: 'not-sent',
  addCollateralFromVault: 'not-sent',
  addLendingBalance: 'not-sent',
  addRateAuctionCollateral: 'not-sent',
  bidRateAuction: 'not-sent',
  borrowInstant: 'not-sent',
  createBasketOffer: 'not-sent',
  createCollectionOffer: 'not-sent',
  createTakeoverOffer: 'not-sent',
  depositToReady: 'not-sent',
  fillCollectionOffer: 'not-sent',
  fillSignedCollectionOffer: 'not-sent',
  fundCollateralReserveFromVault: 'not-sent',
  improveRateAuctionBid: 'not-sent',
  matchBasketOffers: 'not-sent',
  matchBasketSlot: 'not-sent',
  matchCollectionOffer: 'not-sent',
  matchIntent: 'not-sent',
  matchOffersAsShown: 'not-sent',
  matchSignedOffer: 'not-sent',
  openRateAuction: 'not-sent',
  runSafetyAddCollateral: 'not-sent',
  settleRateAuction: 'not-sent',
  takeAdvance: 'not-sent',

  acceptOfferInternal: 'diamond-only',
  acceptStoredInternal: 'diamond-only',
  addCollateralFromVaultFor: 'diamond-only',
  createCollectionParent: 'diamond-only',
  createCollectionSlice: 'diamond-only',
  createOfferInternal: 'diamond-only',
  createSignedBasketOfferVault: 'diamond-only',
  createSignedCollectionSlice: 'diamond-only',
  createSignedOfferVault: 'diamond-only',
  createSignedOfferWallet: 'diamond-only',
  creditNftArrival: 'diamond-only',
  fillBasketSlot: 'diamond-only',
  fillInstant: 'diamond-only',
  matchCoreInternal: 'diamond-only',
  matchCoreValues: 'diamond-only',
  recordVaultDepositERC20: 'diamond-only',
  settleAuctionBid: 'diamond-only',
  takeBasketCollateralIn: 'diamond-only',
  takeSignedMatchSlice: 'diamond-only',
  vaultDepositERC20: 'diamond-only',
  verifyAndBindAccept: 'diamond-only',
  verifyAndBindBasketAccept: 'diamond-only',
};

/** A Diamond call as the write path holds it. */
export interface DiamondStep {
  functionName: string;
  args: readonly unknown[];
}

/** The part of a viem client the version read needs. */
export interface SettingsReader {
  readContract(args: {
    address: Hex;
    abi: Abi;
    functionName: string;
    args: readonly unknown[];
  }): Promise<unknown>;
}

interface BatchItem {
  callData: Hex;
  allowFailure: boolean;
}

const abi = DIAMOND_ABI_VIEM as Abi;

/** Which of the two stated kinds a call is, or null when nothing is stated
 *  outside a signature. A batch is `asks` as soon as one of its calls is. */
export function settingsStepKind(step: DiamondStep): 'asks' | 'names' | null {
  if (step.functionName !== 'multicall') {
    const kind = SETTINGS_STEPS[step.functionName];
    return kind === 'asks' || kind === 'names' ? kind : null;
  }
  const items = step.args[0];
  if (!Array.isArray(items)) return null;
  let found: 'asks' | 'names' | null = null;
  for (const item of items as BatchItem[]) {
    let name: string;
    try {
      name = decodeFunctionData({ abi, data: item.callData }).functionName;
    } catch {
      // Not a call of this ABI: the batch itself is judged elsewhere.
      continue;
    }
    // Stated already (an estimate of a step the write path prepared).
    if (name === 'nameSettingsVersion') return null;
    const kind = SETTINGS_STEPS[name];
    if (kind === 'asks') return 'asks';
    if (kind === 'names') found = 'names';
  }
  return found;
}

/**
 * The step with `account`'s settings `version` stated before it, in one
 * transaction. Version 0 is what a step that states nothing counts as, so
 * such a step is returned as it is. A batch gets the statement as its first
 * item, because the Diamond's `multicall` does not nest.
 */
export function withSettingsVersion(step: DiamondStep, account: Hex, version: bigint): DiamondStep {
  if (version === 0n || settingsStepKind(step) === null) return step;
  const item = (functionName: string, args: readonly unknown[]): BatchItem => ({
    callData: encodeFunctionData({ abi, functionName, args: args as unknown[] }),
    // Neither the statement nor a lone step may be skipped: a refusal must
    // reach the user with its own reason.
    allowFailure: false,
  });
  const rest =
    step.functionName === 'multicall'
      ? (step.args[0] as BatchItem[])
      : [item(step.functionName, step.args)];
  return {
    functionName: 'multicall',
    args: [[item('nameSettingsVersion', [account, version]), ...rest]],
  };
}

/** The live version of `account`'s settings. Throws when it cannot be read. */
export async function readSettingsVersion(
  reader: SettingsReader,
  diamond: Hex,
  account: Hex,
): Promise<bigint> {
  return BigInt(
    (await reader.readContract({
      address: diamond,
      abi,
      functionName: 'settingsVersion',
      args: [account],
    })) as bigint | number,
  );
}

// ─── What this browser last told the user ─────────────────────────────────

const STORE_PREFIX = 'vaipakam.settingsShown.v1';
/** What the browser's storage refused to keep: lasts as long as the page, and
 *  answers before storage, which then still holds an older version. */
const remembered = new Map<string, bigint>();

const storeKey = (chainId: number, account: string) =>
  `${STORE_PREFIX}.${chainId}.${account.toLowerCase()}`;

function lastShown(chainId: number, account: string): bigint {
  const key = storeKey(chainId, account);
  const onPage = remembered.get(key);
  if (onPage !== undefined) return onPage;
  try {
    const raw = window.localStorage.getItem(key);
    return raw !== null && /^\d{1,20}$/.test(raw) ? BigInt(raw) : 0n;
  } catch {
    return 0n;
  }
}

function rememberShown(chainId: number, account: string, version: bigint): void {
  const key = storeKey(chainId, account);
  try {
    window.localStorage.setItem(key, version.toString());
    // Storage has it, and another tab may move it on from here.
    remembered.delete(key);
  } catch {
    remembered.set(key, version);
  }
}

interface Where {
  reader: SettingsReader;
  diamond: Hex;
  chainId: number;
  account: Hex;
}

/** Stop once when `version` is not the one this browser last told the user
 *  about; the refusal is what tells them. Version 0 is a vault that was
 *  never loosened: there is nothing to tell. */
function requireShown(where: Where, version: bigint): void {
  if (version === 0n || lastShown(where.chainId, where.account) === version) return;
  rememberShown(where.chainId, where.account, version);
  throw new Error(copy.errors.settingsLoosened);
}

/**
 * The version a signature states. Read live and shown first, so the user
 * never signs for settings this browser did not tell them about. An
 * unreadable version is never signed.
 */
export async function shownSettingsVersion(where: Where): Promise<bigint> {
  const version = await readSettingsVersion(where.reader, where.diamond, where.account);
  requireShown(where, version);
  return version;
}

/**
 * The step as it goes to the wallet. A version that cannot be read is not
 * stated: the contracts then take it as 0 and refuse the step by name if
 * the vault was ever loosened, so nothing is added on an unknown.
 */
export async function settingsNamedStep(step: DiamondStep, where: Where): Promise<DiamondStep> {
  const kind = settingsStepKind(step);
  if (kind === null) return step;
  let version: bigint;
  try {
    version = await readSettingsVersion(where.reader, where.diamond, where.account);
  } catch {
    return step;
  }
  if (kind === 'asks') requireShown(where, version);
  return withSettingsVersion(step, where.account, version);
}

/**
 * The step to send once more after `sent` failed, or null when its version is
 * not what failed it. Only for a step that is never held back (`names`): in a
 * falling market a top-up refused because the settings changed on its way must
 * not cost the user another round. The caller sends it at most once, and only
 * when `sent` is known not to have run. A version that cannot be read is not
 * known to have changed, so nothing is sent again.
 */
export async function renamedStep(
  step: DiamondStep,
  sent: DiamondStep,
  where: Where,
): Promise<DiamondStep | null> {
  if (settingsStepKind(step) !== 'names') return null;
  let version: bigint;
  try {
    version = await readSettingsVersion(where.reader, where.diamond, where.account);
  } catch {
    return null;
  }
  const again = withSettingsVersion(step, where.account, version);
  const data = (s: DiamondStep) =>
    encodeFunctionData({ abi, functionName: s.functionName, args: s.args as unknown[] });
  return data(again) === data(sent) ? null : again;
}

/** The step as a dry run or an estimate runs it: the live version stated,
 *  and nothing asked of the user. */
export async function namedPreviewStep(
  step: DiamondStep,
  where: Omit<Where, 'chainId'>,
): Promise<DiamondStep> {
  if (settingsStepKind(step) === null) return step;
  try {
    return withSettingsVersion(
      step,
      where.account,
      await readSettingsVersion(where.reader, where.diamond, where.account),
    );
  } catch {
    return step;
  }
}

/** {@link namedPreviewStep} for a call already encoded to the Diamond. */
export async function namedPreviewCallData(
  data: Hex,
  where: Omit<Where, 'chainId'>,
): Promise<Hex> {
  let step: DiamondStep;
  try {
    const decoded = decodeFunctionData({ abi, data });
    step = { functionName: decoded.functionName, args: decoded.args ?? [] };
  } catch {
    return data;
  }
  const named = await namedPreviewStep(step, where);
  return named === step
    ? data
    : encodeFunctionData({ abi, functionName: named.functionName, args: named.args as unknown[] });
}

/**
 * Run a Diamond step from `account` without sending it, the settings version
 * stated as the send states it. Answers the step's own result, and throws
 * the step's own refusal, whether or not a statement went before it.
 */
export async function simulateNamedStep(
  client: Pick<PublicClient, 'simulateContract' | 'readContract'>,
  step: DiamondStep,
  where: { diamond: Hex; account: Hex },
  extra: { blockNumber?: bigint; stateOverride?: StateOverride } = {},
): Promise<unknown> {
  const named = await namedPreviewStep(step, {
    reader: client as unknown as SettingsReader,
    ...where,
  });
  const { result } = (await client.simulateContract({
    address: where.diamond,
    abi: DIAMOND_ABI_VIEM,
    functionName: named.functionName,
    args: named.args as unknown[],
    account: where.account,
    ...extra,
  } as never)) as unknown as { result: unknown };
  if (named === step) return result;
  const last = (result as readonly { returnData: Hex }[]).at(-1)!;
  return decodeFunctionResult({ abi, functionName: step.functionName, data: last.returnData });
}
