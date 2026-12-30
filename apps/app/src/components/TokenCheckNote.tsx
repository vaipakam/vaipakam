/**
 * The independent security check's result for each token a step hands to the
 * user, as sentences. It states and never holds a step back: only opening a
 * position asks the check's gate (`contracts/acceptTokenScreen.ts`, pinned by
 * `tokenScreenReach.test.ts`). Every token gets a line, one that was not
 * checked included, so a missing result is never read as a clean one.
 */
import { copy } from '../content/copy';
import { needsSecurityCheck, tokenCheckRunsHere, useTokenSecurity, verdictFingerprint, type TokenSecurityVerdict } from '../data/tokenSecurity';

/** The most tokens one step hands over (a basket has at most three). */
const MOST = 3;

export function tokenCheckText(token: string, verdict: TokenSecurityVerdict | undefined, errored: boolean): string {
  const c = copy.tokenSecurity.note;
  if (!tokenCheckRunsHere()) return c.notRunHere(token);
  if (errored) return c.unknown(token);
  if (!verdict) return c.pending(token);
  switch (verdict.kind) {
    case 'clean':
      return c.clean(token);
    case 'warn':
      return c.warn(token, verdict.reasons.join('; '));
    case 'block':
      return c.block(token, verdict.reasons.join('; '));
    case 'unsupported':
      return c.unsupported(token);
    case 'unknown':
      return c.unknown(token);
  }
}

export interface TokenCheckNotes {
  lines: { asset: string; text: string; heavy: boolean }[];
  /** Changes with every result, so consent given before it is void. */
  fingerprint: string;
}

/** The results for up to three tokens; `nameOf` says which token is meant. */
export function useTokenCheckNotes(chainId: number | undefined, assets: readonly string[], nameOf: (asset: string) => string): TokenCheckNotes {
  // One hook per slot, always called; a slot without a token asks nothing.
  const results = [useTokenSecurity(chainId, assets[0]), useTokenSecurity(chainId, assets[1]), useTokenSecurity(chainId, assets[2])];
  const lines = assets.map((asset, i) => {
    const r = results[i];
    if (!needsSecurityCheck(chainId, asset)) return { asset, text: copy.tokenSecurity.note.curated(nameOf(asset)), heavy: false, mark: 'curated' };
    const errored = i >= MOST || r!.isError;
    const verdict = r?.data;
    return {
      asset,
      text: tokenCheckText(nameOf(asset), verdict, errored),
      heavy: !errored && (verdict?.kind === 'warn' || verdict?.kind === 'block'),
      mark: errored ? 'errored' : verdictFingerprint(verdict),
    };
  });
  return { lines, fingerprint: lines.map((l) => `${l.asset}:${l.mark}`).join('|') };
}

export function TokenCheckNote({ notes }: { notes: TokenCheckNotes }) {
  return (
    <div className={`banner ${notes.lines.some((l) => l.heavy) ? 'banner-danger' : 'banner-info'}`} role="note" data-testid="token-check">
      <div className="banner-body stack">
        {notes.lines.map((l) => (
          <p key={l.asset} style={{ overflowWrap: 'anywhere' }}>
            {l.text}
          </p>
        ))}
      </div>
    </div>
  );
}
