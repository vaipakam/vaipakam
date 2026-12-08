/**
 * The exit is never gated (#1961, review round 1 P1).
 *
 * The gate's own footnote promises repaying, claiming and withdrawing
 * are never blocked by it, and the first cut wrapped every route, so the
 * promise and the code disagreed. These cases pin the promise: they are
 * about which routes a user in ANY terms state can still reach.
 */
import { describe, expect, it } from 'vitest';
import { isExitRoute } from './tosExitRoutes';
import { LEGACY_LOAN_SUBPAGE_ANCHORS, LEGACY_SETTINGS_ANCHORS } from '../lib/legacyRoutes';

describe('isExitRoute', () => {
  it('exempts every route carrying an exit action', () => {
    for (const path of [
      '/positions',
      '/positions/7',
      '/claims',
      '/vpfi',
      '/vault',
      '/recover',
    ]) {
      expect(isExitRoute(path), path).toBe(true);
    }
  });

  it('exempts the desk, which hosts the only signed-order cancel', () => {
    // Review round 5 P1. `/desk` renders `OpenOrdersPanel`, the ONLY
    // place a live signed order can be cancelled. Gating it left a user
    // who declined new Terms unable to revoke a standing order that
    // anyone holding the signed row could still fill — the gate
    // creating the exposure it was meant to withhold.
    //
    // Safe to exempt only BECAUSE enforcement moved to the writes: the
    // desk's order-creating controls are refused by `tosWriteGate.ts`
    // whatever route they are pressed from.
    expect(isExitRoute('/desk')).toBe(true);
  });

  it('exempts settings, the only route that can revoke a token allowance', () => {
    // Review round 7 P2. `ApprovalsCard`'s `revokeAllowance` is a direct
    // ERC-20 transaction, so the Diamond write allowlist cannot see it;
    // gating the route removed the only one-click way to withdraw a
    // standing spending authorisation.
    expect(isExitRoute('/settings')).toBe(true);
  });

  it('exempts the aliases that redirect into them', () => {
    // An alias renders its <Navigate> INSIDE the gate, so holding the
    // alias means the redirect never runs and the exit is unreachable
    // by the URL a user actually has.
    for (const path of [
      '/loans',
      '/loans/7',
      '/app/loans/7',
      '/dashboard',
      '/manage',
      '/claim',
      '/claim-center',
      '/trade',
      '/terminal',
      '/vpfi-vault',
      '/vault-assets',
    ]) {
      expect(isExitRoute(path), path).toBe(true);
    }
  });

  it('gates the routes that take on new exposure', () => {
    for (const path of [
      '/',
      '/borrow',
      '/lend',
      '/rent',
      '/offers',
      '/faucet',
      '/risk-access',
    ]) {
      expect(isExitRoute(path), path).toBe(false);
    }
  });

  it('does not withhold the read-only surfaces', () => {
    // Review round 11 P2. Not exits, but nothing on them takes on
    // exposure — none makes a write of any kind — and withholding them
    // contradicted the functional spec's rule that only surfaces
    // existing to CREATE exposure become unreachable. A held user
    // asking what the terms mean must be able to open the explainer.
    // `/history` is `/activity`'s alias (review round 13 P2) — an
    // alias renders its <Navigate> inside the gate, so exempting only
    // the canonical path leaves the redirect unreachable.
    // `/data-rights` (#1960) is here for a stronger reason than the
    // others: withholding somebody's export and erasure controls until
    // they accept new terms would make a legal right conditional on
    // accepting a legal document.
    for (const path of [
      '/help',
      '/activity',
      '/history',
      // #4358 — the public position lookup and its results.
      '/lookup',
      '/positions/wallet/0x0000000000000000000000000000000000000001',
      '/positions/token/84532/7',
      '/nft',
      '/nft/7',
      // The legacy alias needs its OWN entry — `isExitRoute` is
      // segment-aware (`=== prefix || startsWith(prefix + '/')`), so
      // this does NOT inherit `/nft`'s exemption by sharing a stem. A
      // held user following an old bookmark would otherwise never
      // reach the redirect that leads to the exempt canonical route.
      '/nft-verifier',
      '/data-rights',
    ]) {
      expect(isExitRoute(path), path).toBe(true);
    }
  });

  it('still withholds the read-only-looking routes that DO write', () => {
    // The test is writes, not vibes: `/faucet` mints test tokens with a
    // direct wallet write and `/risk-access` calls `setVaultRiskTier`
    // through the Diamond, so neither joins the group above.
    expect(isExitRoute('/faucet')).toBe(false);
    expect(isExitRoute('/risk-access')).toBe(false);
  });

  it('does not let a lookalike route inherit an exemption', () => {
    // A gate that can be widened by naming a route carefully is not a
    // gate; the prefix match stops at a segment boundary.
    for (const path of ['/vaults-of-x', '/positionsomething', '/claiming', '/recovery']) {
      expect(isExitRoute(path), path).toBe(false);
    }
  });

  it('ignores a trailing slash', () => {
    expect(isExitRoute('/claims/')).toBe(true);
    expect(isExitRoute('/borrow/')).toBe(false);
  });

  it('exempts regardless of case', () => {
    // React Router matches route declarations case-insensitively, so
    // `/POSITIONS/7` renders the same page. A case-sensitive exemption
    // would block repayment for anyone whose bookmark or inbound link
    // differed in case.
    expect(isExitRoute('/POSITIONS/7')).toBe(true);
    expect(isExitRoute('/Claims')).toBe(true);
    expect(isExitRoute('/VPFI')).toBe(true);
    expect(isExitRoute('/Loans/7')).toBe(true);
    // ...and case does not smuggle a gated route past the exemption.
    expect(isExitRoute('/BORROW')).toBe(false);
    expect(isExitRoute('/Offers')).toBe(false);
  });

  it('exempts locale-prefixed bookmarks from the retired deployment', () => {
    // The old app mounted every route under `/:locale`, so these are
    // real bookmarks. This app answers them with a redirect that strips
    // the segment — but that redirect is a route element, and the gate
    // classifies the still-prefixed path first, so without normalising
    // here a held user met the Terms prompt on the way to repayment.
    expect(isExitRoute('/es/positions/7')).toBe(true);
    expect(isExitRoute('/ja/vpfi-vault')).toBe(true);
    expect(isExitRoute('/fr/claims')).toBe(true);
    expect(isExitRoute('/DE/Positions/7')).toBe(true);
  });

  it('does not let a locale prefix widen the gate', () => {
    // The distinguishing half: stripping must reach only destinations
    // that were already exempt. A locale-prefixed exposure-opening
    // route stays gated exactly as its unprefixed form does.
    expect(isExitRoute('/es/borrow')).toBe(false);
    expect(isExitRoute('/ja/offers')).toBe(false);
    // Not a supported locale — the first segment is kept, so a route
    // that merely looks prefixed cannot borrow an exemption.
    expect(isExitRoute('/xx/positions/7')).toBe(false);
    // And a short REAL route must not lose its first segment.
    expect(isExitRoute('/nft/7')).toBe(true);
    expect(isExitRoute('/es')).toBe(false);
  });

  it('exempts the pre-rename console aliases', () => {
    // Both redirect into `/protocol-console`, which is exempt as a
    // read-only public surface — and an alias renders its redirect
    // INSIDE the gate, so it needs its own entry.
    expect(isExitRoute('/admin')).toBe(true);
    expect(isExitRoute('/admin/docs')).toBe(true);
  });

  it('exempts every retired settings page that redirects into /settings (#2076)', () => {
    // Read from the mapping itself, so a settings alias added there
    // without its exemption fails here rather than holding a bookmark
    // to the revoke button behind the gate.
    for (const path of Object.keys(LEGACY_SETTINGS_ANCHORS)) {
      expect(isExitRoute(`/${path}`), path).toBe(true);
    }
    // The loan sub-pages land on the position, exempt through `/loans`.
    for (const sub of Object.keys(LEGACY_LOAN_SUBPAGE_ANCHORS)) {
      expect(isExitRoute(`/loans/7/${sub}`), sub).toBe(true);
    }
  });

  it('keeps the retired routes that lead to NEW exposure behind the gate (#2076)', () => {
    // Each lands on a create or accept flow, which the gate holds.
    for (const path of ['/offers/7', '/create-offer', '/auto-lend']) {
      expect(isExitRoute(path), path).toBe(false);
    }
  });

  it('exempts the retired host\'s /app-prefixed paths only where the stripped path is exempt', () => {
    // defi.vaipakam.com mounted its pages under `/app`; once it redirects
    // here path for path, the prefix-stripping redirect renders inside the
    // gate, so an exit reached through it must not meet the Terms prompt.
    for (const path of ['/app', '/app/', '/app/positions/7', '/APP/claims', '/app/recover', '/app/es/claims', '/es/app/claims', '/es/app/vault', '/es/app']) {
      expect(isExitRoute(path), path).toBe(true);
    }
    // ...and the prefix widens nothing: an opening route stays gated, and a
    // segment that merely starts with "app" keeps its first segment.
    for (const path of ['/app/borrow', '/app/lend', '/es/app/borrow', '/app/es/lend', '/application', '/apps/positions', '/es/application']) {
      expect(isExitRoute(path), path).toBe(false);
    }
  });
});
