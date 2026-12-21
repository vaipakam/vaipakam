/**
 * #4190 — the storage-layout anchors the auto-pause watcher compares the live
 * code against (signal 3), one per network that has one, keyed by chain id.
 *
 * Imported from `contracts/deployments/<slug>/storage-layout.anchor.json`, so
 * the bundle carries the anchor of the commit it was built from; each path is
 * listed in `host/deploy/build-paths`. A network missing here reports "no
 * record" and never pauses on that signal. `test/autoPauseAnchors.test.ts`
 * fails when an anchor on disk is missing from this map or from build-paths.
 */
import arbSepolia from '../../../contracts/deployments/arb-sepolia/storage-layout.anchor.json';
import baseSepolia from '../../../contracts/deployments/base-sepolia/storage-layout.anchor.json';
import bnbTestnet from '../../../contracts/deployments/bnb-testnet/storage-layout.anchor.json';

export const ANCHOR_FILES: Readonly<Record<number, { slug: string; json: unknown }>> = {
  421614: { slug: 'arb-sepolia', json: arbSepolia },
  84532: { slug: 'base-sepolia', json: baseSepolia },
  97: { slug: 'bnb-testnet', json: bnbTestnet },
};
