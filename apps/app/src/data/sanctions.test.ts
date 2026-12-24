/**
 * The app's two wallet screens: which contract answer lets a step go ahead,
 * which refuses it, and what a failed read does to each.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PublicClient } from 'viem';
import { copy } from '../content/copy';
import {
  assertCounterpartyMayOpenLive,
  assertMayOpenLive,
  assertRecipientNotBarredLive,
  isOpeningUnread,
  openingNotice,
} from './sanctions';

const DIAMOND = '0x00000000000000000000000000000000000000d1' as const;
const WALLET = '0x00000000000000000000000000000000000000a1' as const;

/** A client that answers one named read and refuses any other. */
function client(fn: string, answer: unknown): PublicClient {
  return {
    readContract: async ({ functionName }: { functionName: string }) => {
      if (functionName !== fn) throw new Error(`unexpected read ${functionName}`);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  } as unknown as PublicClient;
}
const opening = (answer: unknown) => client('openingSanctionsStatus', answer);
const bar = (answer: unknown) => client('isRecipientBarred', answer);
const failure = (p: Promise<void>) =>
  p.then(
    () => null,
    (e: Error) => e,
  );

describe('the opening screen, live', () => {
  it('passes only on 0', async () => {
    expect(await failure(assertMayOpenLive(opening(0), DIAMOND, WALLET))).toBeNull();
    const flagged = await failure(assertMayOpenLive(opening(1), DIAMOND, WALLET));
    expect(flagged?.message).toBe(copy.errors.openingBlocked);
    expect(isOpeningUnread(flagged!)).toBe(false);
    for (const status of [2, 3]) {
      const unread = await failure(assertMayOpenLive(opening(status), DIAMOND, WALLET));
      expect(unread?.message).toBe(copy.errors.openingScreenUnavailable);
      expect(isOpeningUnread(unread!)).toBe(true);
    }
  });

  it('refuses a read that failed, as one to retry', async () => {
    const err = await failure(assertMayOpenLive(opening(new Error('down')), DIAMOND, WALLET));
    expect(err?.message).toBe(copy.errors.sanctionsCheckRetry);
    expect(isOpeningUnread(err!)).toBe(true);
  });

  it('names the other party when it is the one flagged', async () => {
    const err = await failure(assertCounterpartyMayOpenLive(opening(1), DIAMOND, WALLET));
    expect(err?.message).toBe(copy.match.counterpartyBlocked);
    expect(await failure(assertCounterpartyMayOpenLive(opening(2), DIAMOND, WALLET))).not.toBeNull();
  });
});

describe('the bar, live', () => {
  it('refuses a barred wallet and passes another', async () => {
    expect(await failure(assertRecipientNotBarredLive(bar(false), DIAMOND, WALLET))).toBeNull();
    expect((await failure(assertRecipientNotBarredLive(bar(true), DIAMOND, WALLET)))?.message).toBe(
      copy.errors.sanctionsBlocked,
    );
  });

  it('leaves a failed read to the contract, unless the flow needs every answer', async () => {
    const down = bar(new Error('down'));
    expect(await failure(assertRecipientNotBarredLive(down, DIAMOND, WALLET))).toBeNull();
    expect(
      (await failure(assertRecipientNotBarredLive(down, DIAMOND, WALLET, { failClosed: true })))?.message,
    ).toBe(copy.errors.sanctionsCheckRetry);
  });
});

describe('openingNotice', () => {
  it('says why an opening waits, and nothing while the first check runs', () => {
    expect(openingNotice({ opening: 'unread', openingReady: false })).toBeNull();
    expect(openingNotice({ opening: 'clean', openingReady: true })).toBeNull();
    expect(openingNotice({ opening: 'flagged', openingReady: true })).toBe(copy.sanctions.line2);
    expect(openingNotice({ opening: 'unavailable', openingReady: true })).toBe(
      copy.errors.openingScreenUnavailable,
    );
    expect(openingNotice({ opening: 'unread', openingReady: true })).toBe(copy.checks.sanctionsUnread);
  });
});

describe('one place reads the screens', () => {
  it('no other source file names a screening read of the Diamond', () => {
    const root = join(__dirname, '..');
    const offenders = (readdirSync(root, { recursive: true }) as string[])
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
      .filter((f) => f !== join('data', 'sanctionsSource.ts'))
      .filter((f) =>
        /functionName:\s*['"`](isSanctionedAddress|sanctionsStatus|openingSanctionsStatus|isRecipientBarred)/.test(
          readFileSync(join(root, f), 'utf8'),
        ),
      );
    expect(offenders).toEqual([]);
  });
});
