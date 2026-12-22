import type { CopyAccess } from '../copy/useCopy';
import { CONTACTS_MAX, NICKNAME_MAX, contactFor, type Contact, type ContactRefusal, type ImportPreview } from './contacts';

/** #4811 — the words for why a contact cannot be saved. */
export function refusalText(r: ContactRefusal, { text, format }: CopyAccess): string {
  switch (r.code) {
    case 'empty':
      return text('contacts.refusedEmpty');
    case 'invalid':
      return text('contacts.refusedInvalid');
    case 'badChecksum':
      return text('contacts.refusedBadChecksum');
    case 'zero':
      return text('contacts.refusedZero');
    case 'self':
      return text('contacts.refusedSelf');
    case 'nickname':
      return format('contacts.refusedNickname', { max: String(NICKNAME_MAX) });
    case 'saved':
      return format('contacts.refusedSaved', { nickname: r.as.nickname });
    case 'lookalike':
      return format('contacts.refusedLookalike', { nickname: r.of.nickname });
    case 'full':
      return format('contacts.refusedFull', { max: String(CONTACTS_MAX) });
  }
}

/** One left-out import row, in words. */
export function skippedText(s: ImportPreview['skipped'][number], { format }: CopyAccess): string {
  const row = String(s.row);
  const nickname = s.as?.nickname ?? '';
  switch (s.reason) {
    case 'malformed':
      return format('contacts.skipMalformed', { row });
    case 'saved':
      return format('contacts.skipSaved', { row, nickname });
    case 'lookalike':
      return format('contacts.skipLookalike', { row, nickname });
    case 'self':
      return format('contacts.skipSelf', { row });
    case 'full':
      return format('contacts.skipFull', { row });
  }
}

/** An address with the reader's nickname for it in front, when they saved
 *  one; the address itself is always shown in full beside it. */
export function withNickname(address: string, list: readonly Contact[], { format }: CopyAccess): string {
  const c = contactFor(list, address);
  return c === null ? address : format('contacts.named', { nickname: c.nickname, address });
}
