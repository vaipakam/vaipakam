/**
 * #4811 — the words for who may take a private order to several contacts, and
 * from when: one sentence per stage, naming every wallet. The maker's review
 * and the maker's own list of orders read these; the page a link opens states
 * only what concerns the wallet it was sent to, and names no one else.
 */
import { zeroAddress } from 'viem';
import type { CopyAccess } from '../copy/useCopy';
import { formatUtc } from '../ui/format';
import type { SignedOrderWire } from './signedOrder';

type Order = Pick<SignedOrderWire, 'allowedTaker' | 'takerRoot' | 'listOpenAt' | 'openToAllAt'>;

/** The stages of an order that names a list. `listed` are the wallets behind
 *  its root; when they are not known here, the sentence says so. */
export function stageSentences(o: Order, listed: readonly string[], walletWords: (wallet: string) => string, copy: Pick<CopyAccess, 'text' | 'format'>): string[] {
  const { text, format } = copy;
  const wallets = listed.length === 0 ? text('signNew.listUnknown') : listed.map(walletWords).join(', ');
  const out: string[] = [];
  if (o.allowedTaker !== zeroAddress) {
    out.push(format('signNew.stageFirst', { wallet: walletWords(o.allowedTaker), at: formatUtc(BigInt(o.listOpenAt)) }));
    out.push(format('signNew.stageListFrom', { wallets, at: formatUtc(BigInt(o.listOpenAt)) }));
  } else {
    out.push(format('signNew.stageList', { wallets }));
  }
  if (o.openToAllAt !== '0') out.push(format('signNew.stageAnyone', { at: formatUtc(BigInt(o.openToAllAt)) }));
  out.push(text('signNew.firstWins'));
  return out;
}
