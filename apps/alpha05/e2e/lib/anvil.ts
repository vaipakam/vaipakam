/**
 * The suite's one Anvil node: the harness control bound to its URL. Its
 * port differs from apps/app's (8545) so the two suites can run side by
 * side on one machine.
 */
import fs from 'node:fs';
import { anvilControl } from '@vaipakam/anvil-harness/rpc';
import { stampFixtureConfidence } from '@vaipakam/anvil-harness/fixture';
import { FIXTURE_FILE } from './artifacts';

export const ANVIL_URL = process.env.ALPHA05_E2E_ANVIL_URL ?? 'http://127.0.0.1:8546';

const control = anvilControl(ANVIL_URL);

/** The calls that move the chain's clock. */
const CLOCK_MOVES = new Set(['evm_increaseTime', 'evm_setNextBlockTimestamp', 'anvil_setNextBlockTimestamp']);

/**
 * #4083 — the fixture's tokens hold the top confidence tier (global setup),
 * and a held step reads as none once its last reading is older than the
 * confidence age. After the clock moves, a block is mined at the new time and
 * the tier is stamped again, so a spec that moves the clock keeps the tier the
 * fixture gave. A spec about the confidence record itself would have to opt
 * out; none exists.
 */
async function keepConfident(): Promise<void> {
  const saved = JSON.parse(fs.readFileSync(FIXTURE_FILE, 'utf8')) as { diamond: `0x${string}`; confident?: `0x${string}`[] };
  if (!saved.confident?.length) return;
  await stampFixtureConfidence(ANVIL_URL, saved.diamond, saved.confident);
}

export async function anvilRpc<T = unknown>(method: string, params: unknown[] = []): Promise<T> {
  const out = await control.rpc<T>(method, params);
  if (CLOCK_MOVES.has(method)) {
    await control.mine(1);
    await keepConfident();
  }
  return out;
}

export async function setBalance(address: string, wei: bigint): Promise<void> {
  await control.setBalance(address, wei);
}

export async function increaseTime(seconds: number): Promise<void> {
  await control.increaseTime(seconds);
  await keepConfident();
}

export async function mine(blocks = 1): Promise<void> {
  await control.mine(blocks);
}
