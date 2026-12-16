/**
 * #4431 ruling C — the Terms the chain-only copy carries, and what it lets
 * a wallet accept.
 *
 * The copy links its own `/terms` page, which shows the bundled text, so a
 * reader reads the exact bytes the chain's hash covers without leaving the
 * copy. Accepting is offered only when the chain's (version, hash) is a
 * version this copy carries and its text hashes to that hash
 * (`copyTermsVerdict`); `assertCopyCarriesTerms` refuses an `acceptTerms`
 * write otherwise, at the one write path every accept goes through. The
 * hosted app links the marketing site's pinned pages and accepts as before.
 */
import bundled from 'virtual:chain-only-terms';
import { copy } from '../content/copy';
import { appPathHref } from '../lib/appHref';
import { isChainOnlyBuild, type BuildEnv } from '../lib/endpoints';
import { termsUrlForVersion } from '../lib/legalUrls';
import { copyTermsVerdict, type CopyTermsVerdict } from './terms';
import type { BundledTerms } from './termsBundle';

/** Every Terms version this copy carries, oldest first. */
export const BUNDLED_TERMS: readonly BundledTerms[] = [...bundled].sort((a, b) => a.version - b.version);

/** The newest version this copy carries, or 0 when it carries none. */
export function newestBundledVersion(terms: readonly BundledTerms[] = BUNDLED_TERMS): number {
  return terms.reduce((n, t) => Math.max(n, t.version), 0);
}

/**
 * Where a Terms link goes: the copy's own page for that version (the
 * newest it carries when none is given), else the marketing site's pinned
 * page, as before.
 */
export function termsHref(version: number | undefined, env: BuildEnv = import.meta.env): string {
  const valid = version !== undefined && Number.isInteger(version) && version > 0;
  if (isChainOnlyBuild(env)) return appPathHref(valid ? `/terms/v${version}` : '/terms', env);
  return termsUrlForVersion(valid ? version : 0);
}

/** The copy's verdict on the chain's current Terms; null in the hosted app. */
export function copyTermsVerdictFor(
  chain: { version: number; hash: string },
  env: BuildEnv = import.meta.env,
  terms: readonly BundledTerms[] = BUNDLED_TERMS,
): CopyTermsVerdict | null {
  if (!isChainOnlyBuild(env)) return null;
  return copyTermsVerdict(terms, chain);
}

/** Why the copy offers no accept for this verdict, or null when it does. */
/**
 * Where the refusal is shown. `gate`: the Terms gate, which only renders
 * while the wallet may not open a position, so the line says so. `notice`:
 * anywhere else (an optional or not-yet-effective version, the write
 * refusal), where the line says only that accepting is not offered here.
 */
export type CopyTermsRefusalScope = 'gate' | 'notice';

export function copyTermsRefusal(
  verdict: CopyTermsVerdict | null,
  chainVersion: number,
  scope: CopyTermsRefusalScope,
): string | null {
  if (!verdict || verdict.kind === 'match') return null;
  const v = String(chainVersion);
  if (verdict.kind === 'predates') {
    const newest = String(verdict.newest);
    return scope === 'gate' ? copy.copyTerms.predates(v, newest) : copy.copyTerms.predatesNotice(v, newest);
  }
  return scope === 'gate' ? copy.copyTerms.mismatch(v) : copy.copyTerms.mismatchNotice(v);
}

/** The refusal of an `acceptTerms` write for Terms this copy does not carry. */
export class CopyTermsNotCarriedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CopyTermsNotCarriedError';
  }
}

/**
 * Called by the write path for `acceptTerms(version, hash)`. In the copy it
 * refuses unless the copy carries that version and its text hashes to that
 * hash, so a wallet never records acceptance of a text it was not shown.
 */
export function assertCopyCarriesTerms(
  args: readonly unknown[],
  env: BuildEnv = import.meta.env,
  terms: readonly BundledTerms[] = BUNDLED_TERMS,
): void {
  if (!isChainOnlyBuild(env)) return;
  const version = Number(args[0]);
  const hash = typeof args[1] === 'string' ? args[1] : '';
  const verdict = copyTermsVerdict(terms, { version, hash });
  const refusal = copyTermsRefusal(verdict, version, 'notice');
  if (refusal) throw new CopyTermsNotCarriedError(refusal);
}
