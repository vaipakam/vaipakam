/**
 * Anvil control plane for the e2e tier. The suite runs against a bare
 * anvil carrying the repository's CURRENT contracts, deployed from source
 * by global setup and presented as Base Sepolia (#2334; `fixture.ts`) —
 * disposable, deterministic and time-travelable. Everything here talks raw
 * JSON-RPC so no wallet or chain config is needed for control operations.
 *
 * The control itself lives in `@vaipakam/anvil-harness`, shared with the
 * keeper's Anvil scenarios; this module binds it to the suite's one node.
 */
import fs from 'node:fs';
import { anvilControl } from '@vaipakam/anvil-harness/rpc';
import { stampFixtureConfidence } from '@vaipakam/anvil-harness/fixture';
import { E2E_CONFIDENCE } from './artifacts';

export { childHasExited } from '@vaipakam/anvil-harness/process';

export const ANVIL_URL = process.env.APP_E2E_ANVIL_URL ?? 'http://127.0.0.1:8545';

const control = anvilControl(ANVIL_URL);

/** The calls that move the chain's clock. */
const CLOCK_MOVES = new Set(['evm_increaseTime', 'evm_setNextBlockTimestamp', 'anvil_setNextBlockTimestamp']);

/**
 * #4083 — the fixture's tokens hold the top confidence tier (`fixture.ts`),
 * and a held step reads as none once its last reading is older than the
 * confidence age. After the clock moves, a block is mined at the new time and
 * the tier is stamped again, so a spec that moves the clock keeps the tier the
 * fixture gave. Before setup has written the record (the anvil warm-up in
 * global setup) there is nothing to keep.
 */
async function keepConfident(): Promise<void> {
  if (!fs.existsSync(E2E_CONFIDENCE)) return;
  const saved = JSON.parse(fs.readFileSync(E2E_CONFIDENCE, 'utf8')) as {
    diamond: `0x${string}`;
    confident?: `0x${string}`[];
  };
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

/** Fund an address with native ETH (hex-quantity wei). */
export async function setBalance(address: string, wei: bigint): Promise<void> {
  await control.setBalance(address, wei);
}

/** Advance chain time and mine a block so view functions see it.
 *  This is what makes cancel cooldowns (300 s), maturities, and grace
 *  windows testable in seconds. */
export async function increaseTime(seconds: number): Promise<void> {
  await control.increaseTime(seconds);
  await keepConfident();
}

export async function mine(blocks = 1): Promise<void> {
  await control.mine(blocks);
}

/** Wait until anvil answers with `chainId`. */
export async function waitForAnvil(chainId: number, timeoutMs = 60_000): Promise<void> {
  await control.waitForChainId(chainId, timeoutMs);
}
