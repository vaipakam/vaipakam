/**
 * The matcher and the liquidator timed against a book of open offers
 * (`e2e/load/`). A measurement, run by hand
 * with `pnpm run e2e:anvil:load`; no CI job runs it.
 *
 * It is the single-chain scenarios' config with other files.
 */
import { defineConfig, mergeConfig } from 'vitest/config';
import base from './vitest.config';

const config = mergeConfig(base, defineConfig({ test: { testTimeout: 180 * 60_000 } }));
config.test!.include = ['e2e/load/**/*.load.ts'];
export default config;
