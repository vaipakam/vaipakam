import { describe, expect, it } from 'vitest';
import { quotedRevertPayloads } from './revertData';

const word = (n: number) => n.toString(16).padStart(64, '0');
const SHORT = `0x11111111${word(1)}`;
const LONG = `0x22222222${word(1)}${word(2)}`;

describe('quotedRevertPayloads', () => {
  it('finds whole payloads along the causes, longest first, and no bare selector or address', () => {
    const err = { message: `reverted 0x22222222 at 0x${'a'.repeat(40)}`, cause: { message: SHORT, details: `data: ${LONG}`, cause: { message: SHORT } } };
    expect(quotedRevertPayloads(err)).toEqual([LONG, SHORT]);
  });
  it('never reads the request that the library noted beside the error', () => {
    expect(quotedRevertPayloads({ message: `failed\ndata: ${LONG}`, metaMessages: [`data: ${LONG}`] })).toEqual([]);
  });
});
