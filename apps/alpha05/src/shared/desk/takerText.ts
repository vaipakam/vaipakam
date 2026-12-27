/**
 * #4811 — the words for who may take a private order to several contacts, and
 * from when: one sentence per stage, naming every wallet. The maker's review
 * and the maker's own list of orders read these; the page a link opens states
 * only what concerns the wallet it was sent to, and names no one else.
 */
import { zeroAddress } from 'viem';
import type { CopyAccess } from '../copy/useCopy';
import { formatUtc } from '../ui/format';
import type { ReceiptRow } from '../receipt/types';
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

/** The open-to-all time of an order, or null when it never opens to all. */
const anyFrom = (o: Pick<Order, 'openToAllAt'>): string | null => (o.openToAllAt === '0' ? null : formatUtc(BigInt(o.openToAllAt)));

/** Who may take an order that names one wallet and no list, in one line. */
export function takerSentence(o: Order, copy: Pick<CopyAccess, 'text' | 'format'>, wallet: string = o.allowedTaker): string {
  const at = anyFrom(o);
  return at === null ? copy.format('privateLink.takersOnly', { wallet }) : copy.format('privateLink.takersThenAny', { wallet, at });
}

/** The same as rows, for a receipt or a fact list: the named wallet, then any
 *  wallet from its time. Each is signed into the order, so each binds. */
export function takerRows(o: Order, copy: Pick<CopyAccess, 'text' | 'format'>): (ReceiptRow & { id: 'taker' | 'opens'; text: string })[] {
  const at = anyFrom(o);
  const row = (id: 'taker' | 'opens', label: string, text: string) => ({ id, label, text, value: { kind: 'text' as const, text }, binding: true });
  return [
    row('taker', copy.text(at === null ? 'privateLink.rowTaker' : 'privateLink.rowTakerUntil'), o.allowedTaker),
    ...(at === null ? [] : [row('opens', copy.text('privateLink.rowOpensToAll'), copy.format('privateLink.opensToAllAt', { at }))]),
  ];
}
