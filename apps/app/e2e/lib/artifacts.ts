/**
 * Node-side loader for the @vaipakam/contracts artifacts. The app
 * imports the workspace barrel (vite understands its JSON imports);
 * Node's ESM loader — which runs this suite and the indexer stub —
 * refuses those without import attributes, so the e2e tier reads the
 * SAME ABI files via fs instead, and the same generated deployments
 * bundle the app is pointed at.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Abi } from 'viem';

const HERE = path.dirname(fileURLToPath(import.meta.url));

const CONTRACTS_SRC = path.resolve(
  HERE,
  '..',
  '..',
  '..',
  '..',
  'packages',
  'contracts',
  'src',
);

/** Every per-facet ABI concatenated — the Diamond surface. Selector
 *  uniqueness across facets is enforced by the contracts repo's
 *  SelectorCoverageTest, so a flat concat is unambiguous. The facet files
 *  hold their own functions only; the errors and events they share are in
 *  `_shared.json` (#4443), so that one `_` file is read too. */
export function loadDiamondAbi(): Abi {
  const dir = path.join(CONTRACTS_SRC, 'abis');
  const out: unknown[] = [];
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.json') || (f.startsWith('_') && f !== '_shared.json')) continue;
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    if (Array.isArray(parsed)) out.push(...parsed);
  }
  return out as Abi;
}

/** One exported contract ABI by name (a standalone contract the Diamond
 *  surface above does not cover, e.g. `VaipakamVaultImplementation`). */
export function loadContractAbi(name: string): Abi {
  return JSON.parse(fs.readFileSync(path.join(CONTRACTS_SRC, 'abis', `${name}.json`), 'utf8')) as Abi;
}

/**
 * The deployments bundle every e2e consumer reads — the committed one with
 * its 84532 entry replaced by the deployment global setup just made from
 * source (#2334; see `fixture.ts`). The app reads the same file through
 * vite's APP_E2E resolve hook, so the suite and the app cannot disagree
 * about an address.
 */
export const E2E_BUNDLE = path.resolve(HERE, '..', '.state', 'deployments.json');
/** Written after the bundle, holding the run id it belongs to. */
export const E2E_BUNDLE_RUN_ID = path.resolve(HERE, '..', '.state', 'deployments.run-id');

/**
 * The fixture admin's ephemeral key, for the one spec that must SIGN as the
 * admin rather than impersonate it: the claim-horizon drive (spec 54, #3207)
 * runs the reward-posture forge script `ConfigureKeeperRewardsFixture`, which
 * broadcasts with the key the deploy granted the roles to, as an operator's
 * script does. Minted per run by `deployFromSource` and never outlives it
 * (`.state/` is gitignored and rewritten by every global setup); recorded with
 * the run id, so another run's key is refused.
 */
export const E2E_ADMIN_KEY = path.resolve(HERE, '..', '.state', 'admin-key.json');

/**
 * #4083 — the Diamond and the fixture tokens global setup gave the top
 * confidence tier (`proveFixtureCollateral`), so `anvil.ts` can stamp the tier
 * again after a spec moves the clock. Written by `deployFixture` before the
 * run-id stamp.
 */
export const E2E_CONFIDENCE = path.resolve(HERE, '..', '.state', 'confidence.json');

export function loadAdminKey(): `0x${string}` {
  const rec = JSON.parse(fs.readFileSync(E2E_ADMIN_KEY, 'utf8')) as { runId?: string; adminKey?: string };
  if (rec.runId !== e2eRunId() || !rec.adminKey || !/^0x[0-9a-fA-F]{64}$/.test(rec.adminKey)) {
    throw new Error(`${E2E_ADMIN_KEY} is not this run's admin key — global setup writes it after the fixture deploy`);
  }
  return rec.adminKey as `0x${string}`;
}

/** This suite run's id, minted by `playwright.config.ts`. */
export function e2eRunId(): string {
  const id = process.env.APP_E2E_RUN_ID;
  if (!id) {
    throw new Error('APP_E2E_RUN_ID is unset — run the e2e suite through Playwright (its config mints it)');
  }
  return id;
}

export interface DeploymentSlice {
  diamond: `0x${string}`;
  /** #3205 — the standalone PositionNFT the fixture deploy writes. */
  positionNFT?: `0x${string}`;
  /** The Diamond's admin — holds ADMIN_ROLE and ownership, so specs that
   *  flip config (#1355) impersonate it. */
  admin: `0x${string}`;
  weth?: `0x${string}`;
  testnetMocks?: Record<string, string>;
}

/** What a list-only invocation gets: no deployment, stated as such. Every
 *  address is zero and there are no mocks, because none exist — `--list`
 *  runs no global setup, so no chain was built. Nothing reads these as live
 *  addresses: under `--list` Playwright collects specs and runs no test
 *  body. */
const LIST_ONLY_SLICE: DeploymentSlice = {
  diamond: '0x0000000000000000000000000000000000000000',
  admin: '0x0000000000000000000000000000000000000000',
  weth: '0x0000000000000000000000000000000000000000',
  testnetMocks: {},
};

export function loadDeployment(chainId: number): DeploymentSlice {
  const stamped = fs.existsSync(E2E_BUNDLE_RUN_ID)
    ? fs.readFileSync(E2E_BUNDLE_RUN_ID, 'utf8').trim()
    : null;
  // `playwright test --list` (marked by the config, keyed to this run's id)
  // collects specs, which imports this, with no setup and no chain. Refusing
  // would fail discovery for every spec; a stale bundle would be a lie. So
  // collection gets the explicit no-deployment slice, and ONLY collection:
  // a real run is never marked, and still refuses anything but its own
  // stamped bundle (#2351 r1).
  if (stamped !== e2eRunId() && process.env.APP_E2E_LIST_ONLY === e2eRunId()) {
    return LIST_ONLY_SLICE;
  }
  if (stamped !== e2eRunId()) {
    throw new Error(
      `${E2E_BUNDLE} is not this run's (stamped ${JSON.stringify(stamped)}) — global ` +
        `setup writes it after deploying the fixture chain, so this module was loaded ` +
        `before setup ran, or setup failed`,
    );
  }
  const all = JSON.parse(fs.readFileSync(E2E_BUNDLE, 'utf8')) as Record<string, DeploymentSlice>;
  const d = all[String(chainId)];
  if (!d) throw new Error(`no deployment for chain ${chainId} in the e2e bundle`);
  return d;
}
