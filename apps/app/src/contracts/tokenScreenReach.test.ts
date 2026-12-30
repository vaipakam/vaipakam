// @vitest-environment node
/**
 * #4431 — where the independent token check can hold a step back.
 *
 * Security's condition on the chain-only copy (2026-12-16): the copy does
 * not run the check, so a non-curated token's verdict is 'unknown', and
 * that holds back OPENING a position only (accepting or posting an offer,
 * a match, an instant or slot fill, a rental). Steps that end or protect a
 * position (repay, add collateral, claim, vault withdraw, cancel, an exit
 * or sale of an existing position) must never ask it, so they go through
 * whatever the verdict.
 *
 * This pins that by the code that can reach the check: the modules that
 * import it are exactly the list below, each with why, and no module named
 * for an ending or protecting step is among them. A new importer fails
 * here until someone decides which kind of step it serves.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const SRC = path.resolve(__dirname, '..');
const CHECK_MODULE = /from '(?:\.{1,2}\/)+(?:data\/tokenSecurity|contracts\/acceptTokenScreen)'|from '\.\/(?:tokenSecurity|acceptTokenScreen)'/;

/** Every module that imports the check, and the step it serves. */
const IMPORTERS: Record<string, string> = {
  'components/AssetPicker.tsx': 'picking a token for a new offer (a hint, not a gate)',
  'components/OfferFlow.tsx': 'posting and accepting an offer (opening)',
  'components/TokenCheckNote.tsx': 'the results stated where a step hands tokens over (no gate)',
  'components/TokenRiskBadge.tsx': 'a browsing badge on the offer book (no gate)',
  'components/TokenScreenBanner.tsx': 'the gate banner the opening reviews render',
  'components/desk/OrderTicket.tsx': 'a Rate Desk order (opening)',
  'components/desk/SignedFillConfirm.tsx': 'filling a signed offer (opening)',
  'components/guidedMatches.ts': 'guided match picks (a type only)',
  'contracts/acceptTokenScreen.ts': 'the gate itself',
  'contracts/openingRule.ts': 'the opening rule at the write path, every opening step (Security rule C)',
  'contracts/useAcceptTerms.ts': 'the accept signer (opening)',
  'contracts/useBasketAcceptTerms.ts': 'the basket accept signer (opening)',
  'data/assetTrust.ts': 'whether a token is curated (no gate)',
  'pages/BasketAccept.tsx': 'accepting a basket offer (opening)',
  'pages/Offers.tsx': 'offer book badges (no gate)',
  'pages/Rent.tsx': 'starting a rental (opening)',
};

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.(ts|tsx)$/.test(e.name) && !/\.test\./.test(e.name) ? [p] : [];
  });
}

describe('the token check reaches opening steps only (#4431)', () => {
  const importers = sources(SRC)
    .filter((f) => CHECK_MODULE.test(fs.readFileSync(f, 'utf8')))
    .map((f) => path.relative(SRC, f).split(path.sep).join('/'))
    .sort();

  it('is imported by exactly the listed modules', () => {
    expect(importers).toEqual(Object.keys(IMPORTERS).sort());
  });

  it('is imported by no module of a step that ends or protects a position', () => {
    const endOrProtect = /repay|claim|withdraw|collateral|cancel|preclose|refinance|exit|sale|sell|recover|protection|vault/i;
    expect(importers.filter((f) => endOrProtect.test(f))).toEqual([]);
  });
});
