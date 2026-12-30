// @vitest-environment node
/**
 * #4431 (Security rule C) — the opening rule lives in one place. Exactly two
 * sites may ask a wallet for a step that opens a position: `useDiamondWrite`
 * (diamond.ts), which asks `openingRefusal` before its prompt, and the
 * signed-offer signer (useSignedOfferSigning.ts), which asks
 * `orderOpeningRefusal`. Any other send or typed-signature site fails here if
 * its file names an opening function or the SignedOffer type, so a new route
 * to the wallet cannot skip the rule.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { OPENING_FUNCTIONS } from '../contracts/openingRule';

const SRC = path.resolve(__dirname, '..');
const SEND = /\bwalletClient\.(writeContract|signTypedData|sendTransaction|sendCalls|signTransaction)\(|\buse(WriteContract|SendTransaction|SignTypedData|SendCalls)\b/;

const ENFORCED: Record<string, RegExp> = {
  [path.join('contracts', 'diamond.ts')]: /await openingRefusal\(\{/,
  [path.join('contracts', 'useSignedOfferSigning.ts')]: /orderOpeningRefusal\(walletChain\.chainId, order\)/,
};

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.(ts|tsx)$/.test(e.name) && !/\.test\./.test(e.name) ? [p] : [];
  });
}

describe('the opening rule has one home (#4431 rule C)', () => {
  it('the two opening sites ask the rule', () => {
    for (const [rel, call] of Object.entries(ENFORCED)) {
      expect(fs.readFileSync(path.join(SRC, rel), 'utf8'), rel).toMatch(call);
    }
  });

  it('no other send site names an opening function or a signed offer', () => {
    const names = Object.keys(OPENING_FUNCTIONS);
    const bad: string[] = [];
    let sendFiles = 0;
    for (const f of sources(SRC)) {
      const rel = path.relative(SRC, f);
      const text = fs.readFileSync(f, 'utf8');
      const code = text.split('\n').filter((l) => !/^\s*(\/\/|\/?\*)/.test(l)).join('\n');
      if (!SEND.test(code)) continue;
      sendFiles += 1;
      if (rel in ENFORCED) continue;
      for (const n of names) {
        if (new RegExp(`['"\`]${n}['"\`]`).test(code)) bad.push(`${rel}: ${n}`);
      }
      if (/SIGNED_OFFER_TYPES|primaryType:\s*['"]SignedOffer['"]/.test(code)) bad.push(`${rel}: SignedOffer`);
    }
    expect(sendFiles).toBeGreaterThan(3);
    expect(bad).toEqual([]);
  });

  it('a step that asks for an approval, a permit or an NFT send before an opening send asks the rule first', () => {
    const APPROVAL = /\b(ensureAllowance|sendNftToVault|ensurePermit2Approval|signRefinancePayoffPermit|signOfferPostProof|signOfferPostPermitProof)\(|\bpermit2\.sign\(/;
    const OPENING_SEND = /['"](createOffer|acceptOffer|acceptOfferWithPermit|acceptBasketOffer)['"]/;
    // The accept and create reviews re-screen at submit (assertTokenScreenLive,
    // which refuses in the copy); every other such step asks checkOpening.
    const ASKS = /\bcheckOpening\(|\bassertTokenScreenLive\(|\buseAcceptTermsSigning\b|\buseBasketAcceptSigning\b/;
    const bad: string[] = [];
    const matched: string[] = [];
    for (const f of sources(SRC)) {
      const rel = path.relative(SRC, f);
      if (!/^(components|pages)\//.test(rel)) continue;
      const code = fs.readFileSync(f, 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\/?\*)/.test(l)).join('\n');
      if (!/\bwrite\(/.test(code) || !APPROVAL.test(code) || !OPENING_SEND.test(code)) continue;
      matched.push(rel);
      const firstApproval = code.search(APPROVAL);
      const firstAsk = code.search(ASKS);
      if (firstAsk < 0 || firstAsk > firstApproval) bad.push(rel);
    }
    expect(matched.sort()).toEqual([
      'components/BatchRefinancePanel.tsx',
      'components/OfferFlow.tsx',
      'components/RefinanceFlow.tsx',
      'components/desk/OrderTicket.tsx',
      'pages/BasketAccept.tsx',
      'pages/Rent.tsx',
    ]);
    expect(bad).toEqual([]);
  });
});
