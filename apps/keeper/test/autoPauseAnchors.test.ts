/**
 * #4190 — every storage-layout anchor on disk reaches the watcher: imported by
 * `src/autoPauseAnchors.ts`, listed in `host/deploy/build-paths` (so the
 * machine's build sees it), parsed whole, and keyed by its network's chain id.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ANCHOR_FILES } from '../src/autoPauseAnchors';
import { parseAnchor } from '../src/autoPauseCode';

const ROOT = join(__dirname, '../../..');
const DEPLOYMENTS = join(ROOT, 'contracts/deployments');
const onDisk = readdirSync(DEPLOYMENTS).filter((slug) => existsSync(join(DEPLOYMENTS, slug, 'storage-layout.anchor.json')));

describe('the auto-pause anchors (#4190)', () => {
  it('imports every anchor on disk, and nothing else', () => {
    expect(Object.values(ANCHOR_FILES).map((a) => a.slug).sort()).toEqual([...onDisk].sort());
  });

  it('lists every anchor in build-paths', () => {
    const paths = readFileSync(join(ROOT, 'apps/keeper/host/deploy/build-paths'), 'utf8').split('\n').map((l) => l.trim());
    for (const slug of onDisk) expect(paths, slug).toContain(`contracts/deployments/${slug}/storage-layout.anchor.json`);
  });

  it('parses each one whole, under its own chain id', () => {
    for (const [chainId, { slug, json }] of Object.entries(ANCHOR_FILES)) {
      expect(parseAnchor(json), slug).not.toBeNull();
      const addresses = JSON.parse(readFileSync(join(DEPLOYMENTS, slug, 'addresses.json'), 'utf8')) as { chainId?: number };
      expect(addresses.chainId, slug).toBe(Number(chainId));
    }
  });
});
