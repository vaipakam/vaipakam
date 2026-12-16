/**
 * #4431 ruling C — the Terms text the chain-only copy carries.
 *
 * Build-time only (read by `vite.config.ts`; never shipped as code). The
 * frozen Terms files live in the marketing site, `apps/www/src/pages/terms`:
 * `v<N>.md` is the exact text of version N, and `versions.ts` registers
 * each version's keccak256 (the hash `LegalFacet` records on chain). The
 * copy bundles every registered version, and the build refuses one whose
 * file is missing or whose bytes do not hash to its registered value, so
 * a copy can never carry a text other than the one the chain names.
 */
import fs from 'node:fs';
import path from 'node:path';
import { keccak256, toBytes } from 'viem';
import type { Plugin } from 'vite';

export interface BundledTerms {
  version: number;
  effective: string;
  hash: `0x${string}`;
  text: string;
}

/** Reads the registry (`versions.ts`) entries by their literal fields. */
export function parseTermsRegistry(source: string): { version: number; effective: string; hash: string }[] {
  const out: { version: number; effective: string; hash: string }[] = [];
  const entry = /version:\s*(\d+),\s*effective:\s*'([0-9-]+)',\s*canonicalMdKeccak256:\s*'(0x[0-9a-fA-F]{64})'/g;
  for (const m of source.matchAll(entry)) out.push({ version: Number(m[1]), effective: m[2], hash: m[3].toLowerCase() });
  return out;
}

/** Every registered version with its text, refusing any mismatch. */
export function loadBundledTerms(termsDir: string): BundledTerms[] {
  const registry = parseTermsRegistry(fs.readFileSync(path.join(termsDir, 'versions.ts'), 'utf8'));
  if (registry.length === 0) throw new Error(`[chain-only terms] no versions registered in ${termsDir}/versions.ts`);
  return registry.map((r) => {
    const file = path.join(termsDir, `v${r.version}.md`);
    if (!fs.existsSync(file)) throw new Error(`[chain-only terms] ${file} is missing`);
    const text = fs.readFileSync(file, 'utf8');
    const hash = keccak256(toBytes(text));
    if (hash !== r.hash) {
      throw new Error(`[chain-only terms] v${r.version}.md hashes to ${hash}, registered ${r.hash}`);
    }
    return { version: r.version, effective: r.effective, hash: hash as `0x${string}`, text };
  });
}

/** The module id the copy imports its Terms from. */
export const CHAIN_ONLY_TERMS_ID = 'virtual:chain-only-terms';

/**
 * Serves `virtual:chain-only-terms` from the frozen Terms files. Both the
 * app build and the unit tests register it, so the module resolves in every
 * build and the tests read the same texts the copy ships. The hosted build
 * passes `carry: false` and gets an empty list: it links the marketing
 * site and ships no Terms text.
 */
export function chainOnlyTermsPlugin(termsDir: string, carry = true): Plugin {
  const resolved = `\0${CHAIN_ONLY_TERMS_ID}`;
  return {
    name: 'vaipakam-chain-only-terms',
    resolveId: (source) => (source === CHAIN_ONLY_TERMS_ID ? resolved : null),
    load(id) {
      if (id !== resolved) return null;
      if (!carry) return 'export default [];';
      this.addWatchFile(path.join(termsDir, 'versions.ts'));
      return `export default ${JSON.stringify(loadBundledTerms(termsDir))};`;
    },
  };
}
