import type { CopyAccess } from '../copy/useCopy';
import { LinkShare } from '../link/LinkShare';
import { linkWallet, privateLink, type PrivateLinkOffer } from './privateLink';

/** #4204 — a private order's link, with a copy button and a scannable code
 *  (`LinkShare`). */
export function PrivateLinkShare({ offer, copy }: { offer: PrivateLinkOffer; copy: Pick<CopyAccess, 'text'> }) {
  return <LinkShare id={`${offer.orderHash}:${linkWallet(offer)}`} make={() => privateLink(offer)} failedKey="privateLink.linkFailed" testId="private-link" copy={copy} />;
}
