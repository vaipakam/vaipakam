/**
 * #5062 — whether anyone outside the platform can see who a rented NFT's
 * user is. The vault always records the renter; it copies the renter to the
 * collection only where the collection keeps its own record of a user
 * (ERC-4907), which an ERC-1155 never does. Said on every rental review and
 * on the rental's own page, in one wording; never a reason to refuse.
 */
import type { OwnStateClient } from '../../chain/ownRail';
import { useCopy, type CopyAccess, type CopyKey } from '../copy/useCopy';
import { readKeepsUser, type Standard } from '../nft/nft';
import type { Receipt } from '../receipt/types';
import { useChainRead } from '../reads/chainRead';

type Hex = `0x${string}`;

export type RenterRecord = 'kept' | 'none' | 'unknown';
export type RentalReader = 'renter' | 'owner';

const LINE: Readonly<Record<RentalReader, Readonly<Record<RenterRecord, CopyKey>>>> = {
  renter: { kept: 'renterRecord.renterKept', none: 'renterRecord.renterNone', unknown: 'renterRecord.renterUnknown' },
  owner: { kept: 'renterRecord.ownerKept', none: 'renterRecord.ownerNone', unknown: 'renterRecord.ownerUnknown' },
};

/** The answer through the wallet's own connection. A read that failed is
 *  `unknown`, never "no". */
export async function ownRenterRecord(own: Pick<OwnStateClient, 'read'>, nft: Hex, standard: Standard): Promise<RenterRecord> {
  if (standard !== 'erc721') return 'none';
  try {
    return (await own.read((c) => readKeepsUser(c, nft))).value ? 'kept' : 'none';
  } catch {
    return 'unknown';
  }
}

/** The review's row. Not bound by the rental: it is the collection's own
 *  answer, which the collection may change. */
export function renterRecordRow(record: RenterRecord, reader: RentalReader, copy: Pick<CopyAccess, 'text'>): Receipt['rows'][number] {
  return { label: copy.text('renterRecord.row'), value: { kind: 'text', text: copy.text(LINE[reader][record]) }, binding: false };
}

/** The same line on a running rental's page. */
export function RenterRecordLine({ nft, multi, reader }: { nft: Hex; multi: boolean; reader: RentalReader }) {
  const { text } = useCopy();
  const read = useChainRead(['keepsUser', nft.toLowerCase()], (c) => readKeepsUser(c, nft), { enabled: !multi });
  const record: RenterRecord | null = multi ? 'none' : read.data !== null ? (read.data ? 'kept' : 'none') : read.state === 'failed' ? 'unknown' : null;
  if (record === null) return null;
  return (
    <p className="tier-a" data-testid="rental-renter-record" data-record={record}>
      {text(LINE[reader][record])}
    </p>
  );
}
