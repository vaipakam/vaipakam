import { describe, expect, it } from 'vitest';
import { copy } from './copy';

/** Every text of a copy block, with its key. */
function texts(node: object, at = ''): [string, string][] {
  return Object.entries(node).flatMap(([k, v]) => {
    const key = `${at}.${k}`;
    return typeof (v as { text?: unknown }).text === 'string' ? [[key, (v as { text: string }).text] as [string, string]] : texts(v as object, key);
  });
}

// The screens that post an offer, and the ones that list, show or end one.
const BLOCKS = ['lendOffer', 'request', 'rentRequest', 'rentList', 'offers', 'offerPage', 'offerCancel', 'offerEdit', 'offerBook'] as const;
const TO_A_WALLET = /\b(returns?|returned|back|goes|comes?|come)\b[^.;]{0,60}\b(your wallet|that wallet|the creator)\b(?!’s vault)/i;

describe('where an offer’s money goes back to (#5042)', () => {
  it('is never said to be a wallet: it is freed in the vault of the offer’s holder', () => {
    const wrong = BLOCKS.flatMap((b) => texts(copy[b], b)).filter(([, t]) => TO_A_WALLET.test(t));
    expect(wrong).toEqual([]);
  });
  it('is named by each screen that posts one, for a cancel and for a lapse', () => {
    for (const b of ['lendOffer', 'request', 'rentRequest', 'rentList'] as const) {
      const all = texts(copy[b], b).map(([, t]) => t);
      expect(all.filter((t) => /cancel/.test(t) && t.includes('your own vault, free to use or withdraw')).length, b).toBeGreaterThan(0);
      expect(copy[b].loseLapse.text, b).toContain('your own vault, free to use or withdraw');
      expect(all.some((t) => t.includes('Taking it to a wallet is a separate step, Withdraw')), b).toBe(true);
    }
  });
  it('names the refinance request, which stays with its poster, wherever any kind of offer is meant', () => {
    // Said only while the holder of a plain offer's token is unread.
    const plainOnly = ['offerCancel.toHolderVault', 'offerCancel.holderUnread'];
    const about = (['offers', 'offerPage', 'offerCancel', 'offerBook'] as const).flatMap((b) => texts(copy[b], b)).filter(([, t]) => /whoever holds/i.test(t));
    expect(about.length).toBeGreaterThan(3);
    expect(about.filter(([k, t]) => !plainOnly.includes(k) && !/refinance request/.test(t))).toEqual([]);
  });
});
