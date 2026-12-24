import { useState } from 'react';
import { useContacts } from '../contacts/contacts';
import { withNickname } from '../contacts/contactText';
import type { CopyAccess } from '../copy/useCopy';
import { Notice } from '../ui/Notice';
import { linksFor, linkWallet, namesList, type PrivateLinkOffer } from './privateLink';
import { PrivateLinkShare } from './PrivateLinkShare';

type Hex = `0x${string}`;

/**
 * #4811 — a private order's links as its maker sends them: the one link of
 * an order to one wallet, or one link per wallet of an order to several,
 * each carrying only that wallet's proof. One is open at a time, under the
 * wallet it is for, so a maker never copies a link without seeing whose it
 * is. When the wallets behind the order's list are not known here, no link is
 * made rather than one the protocol would refuse.
 */
export function PrivateLinks({ offer, listed, copy }: { offer: Omit<PrivateLinkOffer, 'proof'>; listed: readonly Hex[] | undefined; copy: CopyAccess }) {
  const { text } = copy;
  const contacts = useContacts();
  const [open, setOpen] = useState<Hex | null>(null);
  if (!namesList(offer.order)) return <PrivateLinkShare offer={offer} copy={copy} />;
  const links = linksFor(offer, listed ?? []);
  if (links === null) {
    return (
      <div data-testid="private-links-unknown">
        <Notice tone="warn" tier="A">
          {text('privateLink.linksUnknown')}
        </Notice>
      </div>
    );
  }
  return (
    <div data-testid="private-links">
      <p className="tier-a">{text('privateLink.linksLead')}</p>
      <ul className="offer-rows">
        {links.map((l) => {
          const wallet = linkWallet(l);
          const shown = open === wallet;
          return (
            <li key={wallet} data-testid="private-links-row" data-wallet={wallet}>
              <p>{withNickname(wallet, contacts, copy)}</p>
              <p className="actions">
                <button type="button" className="btn" aria-expanded={shown} onClick={() => setOpen(shown ? null : wallet)} data-testid="private-links-show">
                  {text(shown ? 'privateLink.hideLink' : 'privateLink.showLink')}
                </button>
              </p>
              {shown && <PrivateLinkShare offer={l} copy={copy} />}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
