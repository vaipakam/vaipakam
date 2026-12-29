/**
 * #3761 — the Lend form's pre-selected choices (`DefaultPathsDesign.md` §3).
 *
 * A default is the pre-selected choice in a form the lender reviews and
 * signs; nothing is lent because a lender stayed silent. Each choice below is
 * a switch on the form and a line on the review, and each one that is on adds
 * its own step to the ONE batch that sets the Auto-lend slot:
 *
 * - **Re-lend repayments for me**: the slot's own "lend again what comes
 *   back" setting (`setRelendReturns`, #3934 K3). On, anyone may put a
 *   repaid loan's money back behind the slot, inside its limits, so the
 *   platform's keeper needs no permission for it; off, only the owner may.
 *   The batch states the choice explicitly either way. Pre-selected only
 *   where the platform's keeper runs the roll step on this network (#3763
 *   rule 7: an "on" nobody runs is not a re-lend). Never offered where the
 *   platform token is the lending asset (the protocol never rolls it).
 * - **Interest by time**: the slot's `acceptsProRata`.
 * - **Fill instant borrows / Renew loans this slot made / Take over other
 *   lenders' loans at face value**: the instant market's three consents
 *   (`setInstantSlot`), three separate switches. They need interest by time,
 *   the market on for the network and a top-tier pair; otherwise they are off
 *   and the reason is stated.
 *
 * Everything here is pure or a read; the form and the review build on it.
 */
import { parseEventLogs, type Abi, type Log, type PublicClient } from 'viem';
import { InstantMarketFacetABI, LendingBalanceFacetABI, LenderIntentViewFacetABI } from '@vaipakam/contracts/abis';
import { refusalFromError } from '../eligibility/refusal';
import { chainValidUntil } from '../tx/deadline';
import { isRevert } from '../tx/simulate';
import { VPFITokenFacetABI } from '@vaipakam/contracts/abis';
import type { BatchStep } from '../tx/batch';
import { readKeeperSteps, ROLL_STEP, runnerState, type RunnerState } from '../keepers/keeperSteps';
import type { IndexerClient } from '../reads/world/indexerClient';
import { routeState, selectorOf } from '../capability/routes';

type Hex = `0x${string}`;

export const INSTANT = InstantMarketFacetABI as Abi;
const BALANCE = LendingBalanceFacetABI as Abi;
const INTENT_VIEW = LenderIntentViewFacetABI as Abi;

/** The lender's choices, as switched on the form. */
export interface LendPreset {
  relend: boolean;
  proRata: boolean;
  fills: boolean;
  renewal: boolean;
  takeover: boolean;
}

/**
 * Whether the protocol can renew a loan yet (#3763). Until renewal is built
 * the slot's renewal consent would change no loan, so the form shows the line
 * as not available yet, never pre-selects it and never sends it; every loan
 * reads "It does not renew". When renewal ships, existing slots are offered
 * it through the existing-slot card (§3.5) and their owners sign it then.
 */
export const RENEWAL_BUILT = false;

/** The form as shipped: every available choice pre-selected. */
export const PRESELECTED: LendPreset = { relend: true, proRata: true, fills: true, renewal: RENEWAL_BUILT, takeover: true };

/** Whether the instant market can take this pair's slot on this network.
 *  `unknown` is any reading the app cannot name: the switches stay off and
 *  the form says it is not known, never a guess. */
export type InstantAvailability = 'available' | 'market-off' | 'pair-not-eligible' | 'unknown';

/** What "Re-lend repayments for me" stands on for this slot now. */
export type RelendState =
  /** The platform token is the lending asset: the protocol never rolls it. */
  | { kind: 'vpfi' }
  /** The lending asset or the slot's setting could not be read. */
  | { kind: 'unknown' }
  /** The slot's setting as it reads now (`getRelendReturns`): `on` is what
   *  applies, `chosen` whether the owner set it (unset, a slot with no end
   *  date lends again and one with an end date does not). The batch can
   *  state either choice. */
  | { kind: 'ready'; on: boolean; chosen: boolean };

/** The re-lend line's state from the reads. */
export function relendState(vpfi: boolean | null, setting: { on: boolean; chosen: boolean } | null): RelendState {
  if (vpfi === true) return { kind: 'vpfi' };
  if (vpfi === null || setting === null) return { kind: 'unknown' };
  return { kind: 'ready', on: setting.on, chosen: setting.chosen };
}

/** Whether the re-lend line opens pre-selected: where it can be set and the
 *  platform's keeper runs the roll step on this network (#3763 rule 7: an
 *  "on" nobody runs is not a re-lend). */
export function relendPreselected(state: RelendState, roll: RunnerState): boolean {
  return state.kind === 'ready' && roll === 'running';
}

/** The choices the form opens on: the lender's remembered choices, or the
 *  pre-selected ones, with the re-lend line off where it may not open on.
 *  While the facts are being read (`state === null`) the line keeps its
 *  choice; the form re-opens on the facts once they arrive. */
export function openingPreset(remembered: LendPreset | null, state: RelendState | null, roll: RunnerState | null = null): LendPreset {
  const base = remembered ?? PRESELECTED;
  const may = state === null || (roll !== null ? relendPreselected(state, roll) : state.kind === 'ready');
  return { ...base, relend: base.relend && may, renewal: RENEWAL_BUILT && base.renewal };
}

/** Why an instant-market switch is off whatever the lender chose; null when
 *  the lender's choice stands. */
export type InstantOff = 'needs-pro-rata' | 'market-off' | 'pair-not-eligible' | 'unknown' | 'solver-only';

export function instantOff(proRata: boolean, availability: InstantAvailability, solverOnly = false): InstantOff | null {
  if (availability === 'market-off') return 'market-off';
  if (availability === 'pair-not-eligible') return 'pair-not-eligible';
  if (availability === 'unknown') return 'unknown';
  if (solverOnly) return 'solver-only';
  if (!proRata) return 'needs-pro-rata';
  return null;
}

/** What the batch actually sets, from the choices and the facts read. */
export interface EffectivePreset {
  proRata: boolean;
  fills: boolean;
  renewal: boolean;
  takeover: boolean;
  /** The re-lend outcome the review states: what applies after the batch. */
  relend: 'on' | 'off' | 'vpfi' | 'unknown';
  /** Whether the batch states it (`setRelendReturns`); a change of an
   *  existing slot leaves the slot's setting as it is. */
  relendStep: boolean;
}

/** The choices as the batch carries them. `solverOnly`: the record the
 *  setup replaces keeps fills to the services the lender allowed
 *  (`requiresKeeperAuth`), which the instant market refuses
 *  (`InstantSlotSolverOnly`), so no instant-market consent is sent. */
export function effectivePreset(p: LendPreset, state: RelendState, availability: InstantAvailability, solverOnly = false): EffectivePreset {
  const off = instantOff(p.proRata, availability, solverOnly);
  const instant = off === null;
  const ready = state.kind === 'ready';
  const relend: EffectivePreset['relend'] = ready ? (p.relend ? 'on' : 'off') : state.kind;
  return { proRata: p.proRata, fills: instant && p.fills, renewal: RENEWAL_BUILT && instant && p.renewal, takeover: instant && p.takeover, relend, relendStep: ready };
}

/** A change of an existing slot's terms: setting the terms clears the
 *  slot's instant-market consents, so the batch sends again the ones it had
 *  (`DefaultPathsDesign.md` §3.4), where they can still be sent. It changes
 *  no keeper permission. `cleared` when the slot had a consent the batch
 *  cannot send again (interest by time switched off, or the market no longer
 *  takes the pair): the review says so. An availability that could not be
 *  read sends them again and lets the dry run decide. The re-lend setting is
 *  kept across the change; where the owner never set it, it follows the
 *  slot's end date as changed (`openEnded`: no end date lends again). */
export function changeEffective(
  record: InstantSlotRecord | null,
  proRata: boolean,
  availability: InstantAvailability,
  state: RelendState,
  openEnded: boolean,
): { effective: EffectivePreset; cleared: boolean } {
  const relend: EffectivePreset['relend'] = state.kind !== 'ready' ? state.kind : (state.chosen ? state.on : openEnded) ? 'on' : 'off';
  const none = { proRata, fills: false, renewal: false, takeover: false, relend, relendStep: false };
  if (record === null || !anyInstant(record)) return { effective: none, cleared: false };
  if (!proRata || availability === 'market-off' || availability === 'pair-not-eligible') return { effective: none, cleared: true };
  return { effective: { ...none, fills: record.fills, renewal: RENEWAL_BUILT && record.renewal, takeover: record.takeover }, cleared: false };
}

/** Whether any instant-market consent is on. */
export function anyInstant(e: Pick<EffectivePreset, 'fills' | 'renewal' | 'takeover'>): boolean {
  return e.fills || e.renewal || e.takeover;
}

/** The steps the choices add to the slot's batch, after its terms and its
 *  funding: the instant-market consents (they need the slot active and taking
 *  interest by time, which the terms set in the same batch), then the re-lend
 *  setting (it needs the slot active, which the terms make it). */
export function presetSteps(e: EffectivePreset, lending: Hex, collateral: Hex, slot: number, validUntil: bigint): BatchStep[] {
  const steps: BatchStep[] = [];
  if (anyInstant(e)) steps.push({ abi: INSTANT, functionName: 'setInstantSlot', args: [lending, collateral, slot, e.fills, e.renewal, e.takeover, true, validUntil] });
  if (e.relendStep && (e.relend === 'on' || e.relend === 'off')) steps.push({ abi: BALANCE, functionName: 'setRelendReturns', args: [lending, collateral, slot, e.relend === 'on'] });
  return steps;
}

/** The slot's re-lend setting as it reads now. */
export async function readRelendSetting(c: PublicClient, diamond: Hex, owner: Hex, lending: Hex, collateral: Hex, slot: number): Promise<{ on: boolean; chosen: boolean }> {
  const r = (await c.readContract({ address: diamond, abi: INTENT_VIEW, functionName: 'getRelendReturns', args: [owner, lending, collateral, slot] })) as readonly [boolean, boolean];
  return { on: r[0], chosen: r[1] };
}

/** A slot's instant-market consents as recorded. */
export interface InstantSlotRecord {
  fills: boolean;
  renewal: boolean;
  takeover: boolean;
  setAt: bigint;
}

/** The slot's consents for a change: the record, or no consents at all where
 *  this Diamond has no instant market (its loupe says so), so an ordinary
 *  change is not blocked by a capability the network lacks. A record that
 *  could not be read on a Diamond that has, or may have, the market throws. */
export async function readInstantSlotForChange(c: PublicClient, diamond: Hex, owner: Hex, lending: Hex, collateral: Hex, slot: number, blockNumber?: bigint): Promise<InstantSlotRecord> {
  try {
    return await readInstantSlot(c, diamond, owner, lending, collateral, slot, blockNumber);
  } catch (e) {
    if ((await routeState(c, diamond, selectorOf(INSTANT, 'getInstantSlot'))) === 'absent') return { fills: false, renewal: false, takeover: false, setAt: 0n };
    throw e;
  }
}

export async function readInstantSlot(c: PublicClient, diamond: Hex, owner: Hex, lending: Hex, collateral: Hex, slot: number, blockNumber?: bigint): Promise<InstantSlotRecord> {
  const r = (await c.readContract({ address: diamond, abi: INSTANT, functionName: 'getInstantSlot', args: [owner, lending, collateral, slot], blockNumber })) as InstantSlotRecord;
  return { fills: r.fills, renewal: r.renewal, takeover: r.takeover, setAt: r.setAt };
}

/** The revert names the eligibility probe tells apart. Until the protocol
 *  carries a view of its own, a dry run of the fills consent on a slot that
 *  does not yet exist stops at the first check that fails: the market switch,
 *  then the pair, then the slot itself. A refusal for the missing slot (or
 *  for its interest mode) means the pair passed; any other refusal (the
 *  wallet's own standing, the Terms) cannot say, so it reads as unknown. */
export function availabilityFromProbe(outcome: { kind: 'ok' } | { kind: 'reverted'; name: string | null } | { kind: 'unreadable' }): InstantAvailability {
  if (outcome.kind === 'ok') return 'available';
  if (outcome.kind === 'unreadable') return 'unknown';
  switch (outcome.name) {
    case 'InstantMarketDisabled':
      return 'market-off';
    case 'InstantPairNotEligible':
      return 'pair-not-eligible';
    case 'InstantSlotInactive':
    case 'InstantSlotNeedsProRata':
    case 'InstantSlotSolverOnly':
      return 'available';
    default:
      return 'unknown';
  }
}

/** Reads whether the instant market can take the pair: the market's own
 *  switch first, then the probe as a dry run from the wallet. A failure that
 *  is not the contract's refusal reads as unknown. */
export async function readInstantAvailability(c: PublicClient, diamond: Hex, account: Hex, lending: Hex, collateral: Hex, slot: number): Promise<InstantAvailability> {
  let enabled: boolean;
  try {
    const cfg = (await c.readContract({ address: diamond, abi: INSTANT, functionName: 'getInstantMarketConfig' })) as readonly [boolean, number];
    enabled = cfg[0];
  } catch {
    return 'unknown';
  }
  if (!enabled) return 'market-off';
  try {
    await c.simulateContract({
      address: diamond,
      abi: INSTANT,
      functionName: 'setInstantSlot',
      args: [lending, collateral, slot, true, false, false, true, await chainValidUntil(c, 'autoLendPreset')],
      account,
    });
    return availabilityFromProbe({ kind: 'ok' });
  } catch (e) {
    if (!isRevert(e)) return availabilityFromProbe({ kind: 'unreadable' });
    return availabilityFromProbe({ kind: 'reverted', name: refusalFromError(e).code });
  }
}

const VPFI_TOKEN = VPFITokenFacetABI as Abi;

/** What the pre-selected choices stand on for this wallet and pair. */
export interface PresetFacts {
  relend: RelendState;
  instant: InstantAvailability;
  /** Whether the platform's keeper runs the roll step on this network
   *  (#3763 rule 7). */
  roll: RunnerState;
}

/** The roll step's runner state for this network's Diamond; never throws. */
export async function readRollRunner(indexer: IndexerClient, chainId: number, diamond: Hex): Promise<RunnerState> {
  return runnerState(await readKeeperSteps(indexer, chainId), ROLL_STEP, diamond);
}

/** Whether the lending asset is the platform's own token, which the protocol
 *  never lends again; null when that could not be read. */
export async function readPlatformLent(c: PublicClient, diamond: Hex, lending: Hex): Promise<boolean | null> {
  return (c.readContract({ address: diamond, abi: VPFI_TOKEN, functionName: 'getVPFIToken' }) as Promise<Hex>).then(
    (v) => v.toLowerCase() === lending.toLowerCase(),
    () => null,
  );
}

/** Reads the facts through one client. Each part that cannot be read reads
 *  as unknown (never thrown), so the form still opens and says so. */
export async function readPresetFacts(
  c: PublicClient,
  diamond: Hex,
  account: Hex,
  lending: Hex,
  collateral: Hex,
  slot: number,
  roll: RunnerState,
): Promise<PresetFacts> {
  const [relend, instant] = await Promise.all([readRelendState(c, diamond, account, lending, collateral, slot), readInstantAvailability(c, diamond, account, lending, collateral, slot)]);
  return { relend, instant, roll };
}

/** What "Re-lend repayments for me" stands on for one slot; a part that
 *  cannot be read reads as unknown. */
export async function readRelendState(c: PublicClient, diamond: Hex, account: Hex, lending: Hex, collateral: Hex, slot: number): Promise<RelendState> {
  const [vpfi, setting] = await Promise.all([
    readPlatformLent(c, diamond, lending),
    readRelendSetting(c, diamond, account, lending, collateral, slot).catch(() => null),
  ]);
  return relendState(vpfi, setting);
}

/** #4102 — the instant market's own answer for a pair (its switch, then
 *  whether it serves the pair), which needs no slot and no dry run. */
export async function readPairAvailability(c: PublicClient, diamond: Hex, lending: Hex, collateral: Hex, blockNumber?: bigint): Promise<InstantAvailability> {
  try {
    const [enabled, eligible] = (await c.readContract({ address: diamond, abi: INSTANT, functionName: 'instantPairEligible', args: [lending, collateral], blockNumber })) as readonly [boolean, boolean];
    return !enabled ? 'market-off' : eligible ? 'available' : 'pair-not-eligible';
  } catch {
    return 'unknown';
  }
}

/** A key for the facts, so a review that read different ones says so. */
export function presetFactsKey(f: PresetFacts): string {
  const r = f.relend;
  const relend = r.kind === 'ready' ? `ready:${r.on}:${r.chosen}` : r.kind;
  return `${relend}|${f.instant}|${f.roll}`;
}

/** The line a remembered choice is kept under, per wallet and network. */
export function presetStoreKey(chainId: number, account: Hex): string {
  return `vaipakam.lendPreset.${chainId}.${account.toLowerCase()}`;
}

/** What the device remembers: the form the lender last chose and its
 *  switches. */
export interface RememberedLend {
  runs: 'once' | 'keep';
  preset: LendPreset;
}

export function parseRemembered(raw: string | null): RememberedLend | null {
  if (raw === null) return null;
  try {
    const v = JSON.parse(raw) as Partial<RememberedLend> & { preset?: Partial<LendPreset> };
    if (v.runs !== 'once' && v.runs !== 'keep') return null;
    const p = v.preset;
    if (!p) return null;
    const keys: (keyof LendPreset)[] = ['relend', 'proRata', 'fills', 'renewal', 'takeover'];
    if (!keys.every((k) => typeof p[k] === 'boolean')) return null;
    return { runs: v.runs, preset: { relend: p.relend!, proRata: p.proRata!, fills: p.fills!, renewal: p.renewal!, takeover: p.takeover! } };
  } catch {
    return null;
  }
}

/** Reads the remembered choice; null when none is kept or storage is shut. */
export function loadRemembered(chainId: number, account: Hex): RememberedLend | null {
  try {
    return parseRemembered(globalThis.localStorage?.getItem(presetStoreKey(chainId, account)) ?? null);
  } catch {
    return null;
  }
}

/** Keeps the choice for the next visit on this device (best effort). */
export function saveRemembered(chainId: number, account: Hex, value: RememberedLend): void {
  try {
    globalThis.localStorage?.setItem(presetStoreKey(chainId, account), JSON.stringify(value));
  } catch {
    // Storage shut: the form opens on the pre-selected choices next time.
  }
}

/** Keeps which form the lender chose, leaving the remembered switches. */
export function rememberRuns(chainId: number, account: Hex, runs: 'once' | 'keep'): void {
  saveRemembered(chainId, account, { runs, preset: loadRemembered(chainId, account)?.preset ?? PRESELECTED });
}

/** What the batch's own logs record of the choices: the instant-market
 *  consents set on this slot, and its re-lend setting as set (null where no
 *  such log). */
export interface PresetLogs {
  instant: { fills: boolean; renewal: boolean; takeover: boolean } | null;
  relend: boolean | null;
}

export function presetLogs(logs: readonly Log[], diamond: Hex, account: Hex, lending: Hex, collateral: Hex, slot: number): PresetLogs {
  const same = (a: unknown, b: Hex) => typeof a === 'string' && a.toLowerCase() === b.toLowerCase();
  const mine = logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase()) as Log[];
  const events = [...parseEventLogs({ abi: INSTANT, logs: mine, strict: false }), ...parseEventLogs({ abi: BALANCE, logs: mine, strict: false })] as unknown as {
    eventName: string;
    args: Record<string, unknown>;
  }[];
  const out: PresetLogs = { instant: null, relend: null };
  for (const e of events) {
    const a = e.args;
    const thisSlot = same(a.owner, account) && same(a.lendingAsset, lending) && same(a.collateralAsset, collateral) && Number(a.slot) === slot;
    if (e.eventName === 'InstantSlotSet' && thisSlot) out.instant = { fills: a.fills === true, renewal: a.renewal === true, takeover: a.takeover === true };
    if (e.eventName === 'RelendReturnsSet' && thisSlot) out.relend = a.enabled === true;
  }
  return out;
}
