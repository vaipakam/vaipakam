import { ContractFunctionRevertedError } from 'viem';
import { DEPLOYMENTS } from '@vaipakam/contracts/deployments';
import { describe, expect, it } from 'vitest';
import { INTENT_ERRORS, INTENT_SCREEN_UNAVAILABLE, intentRefusalText, previewSlotFill } from '../autolend/whyIntent';
import { MATCH_ERRORS, MATCH_SCREEN_UNAVAILABLE, matchCodeOf, refusalText } from '../desk/matchBand';
import { ACCEPT_ERRORS, readPreview } from '../offers/reads';
import { refusalFromError } from '../eligibility/refusal';
import { copy as words } from '../../content/copy';

type Hex = `0x${string}`;
const D = '0x00000000000000000000000000000000000000d1' as Hex;
const ME = '0x00000000000000000000000000000000000000a1' as Hex;
const OWNER = '0x00000000000000000000000000000000000000b2' as Hex;
const copy = { text: (k: string) => k, format: (k: string) => k } as never;

/** A chain whose opening screen answers `status` per wallet, and whose
 *  previews answer `answers`. */
const chain = (status: number | Record<string, number>, answers: Record<string, unknown> = {}) =>
  ({
    readContract: async ({ functionName, args }: { functionName: string; args: readonly unknown[] }) =>
      functionName === 'openingSanctionsStatus' ? (typeof status === 'number' ? status : status[args[0] as string]) : answers[functionName],
  }) as never;

describe('an acceptance while the opening screen cannot be read', () => {
  const offer = { creator: OWNER, positionTokenId: 0n, refinanceTargetLoanId: 0n };
  const preview = (errorCode: number) => ({ previewAccept: { errorCode }, getOffer: offer });
  const error = async (status: number, code: number) => (await readPreview(chain(status, preview(code)), D, 1n, ME)).error;

  it('is refused although the preview names nothing', async () => {
    expect(await error(2, 0)).toBe('ScreenUnavailable');
    expect(await error(0, 0)).toBe('None');
    // An answer that names no status was not read.
    expect(await error(9, 0)).toBe('ScreenUnavailable');
  });

  it('keeps the preview’s own refusal where it names one', async () => {
    expect(await error(2, ACCEPT_ERRORS.indexOf('OfferExpired'))).toBe('OfferExpired');
    expect(await error(1, ACCEPT_ERRORS.indexOf('SanctionedAcceptor'))).toBe('SanctionedAcceptor');
  });
});

describe('the wallets an acceptance is screened for', () => {
  const HOLDER = '0x00000000000000000000000000000000000000c3' as Hex;
  const base = { creator: OWNER, positionTokenId: 0n, refinanceTargetLoanId: 0n };
  const BASE_SEPOLIA = DEPLOYMENTS['84532']!.diamond as Hex;
  const error = async (status: Record<string, number>, over: Partial<typeof base> = {}) =>
    (await readPreview(chain(status, { previewAccept: { errorCode: 0 }, getOffer: { ...base, ...over }, holderOf: HOLDER }), BASE_SEPOLIA, 1n, ME)).error;

  it('are the acceptor, the creator and whoever holds the offer now', async () => {
    expect(await error({ [ME]: 0, [OWNER]: 0 })).toBe('None');
    expect(await error({ [ME]: 0, [OWNER]: 2 })).toBe('ScreenUnavailable');
    expect(await error({ [ME]: 0, [OWNER]: 0, [HOLDER]: 0 }, { positionTokenId: 4n })).toBe('None');
    expect(await error({ [ME]: 0, [OWNER]: 0, [HOLDER]: 2 }, { positionTokenId: 4n })).toBe('ScreenUnavailable');
  });

  it('leave out a moved token of a refinance request, which stays its creator’s', async () => {
    expect(await error({ [ME]: 0, [OWNER]: 0, [HOLDER]: 2 }, { positionTokenId: 4n, refinanceTargetLoanId: 9n })).toBe('None');
  });
});

describe('a match or an Auto-lend fill the opening screen refuses', () => {
  const screened = MATCH_ERRORS.indexOf('Sanctioned');

  it('says the screen cannot be read, not that the wallet is flagged', async () => {
    expect(await matchCodeOf(chain(2), D, ME, screened, 1n)).toBe(MATCH_SCREEN_UNAVAILABLE);
    expect(refusalText(MATCH_SCREEN_UNAVAILABLE, copy)).toBe('matchBand.codeScreenUnavailable');
    expect(await matchCodeOf(chain(1), D, ME, screened, 1n)).toBe(screened);
    expect(await matchCodeOf(chain(2), D, ME, MATCH_ERRORS.indexOf('Paused'), 1n)).toBe(MATCH_ERRORS.indexOf('Paused'));
  });

  it('asks for both wallets of a slot fill, and a flag on either stands', async () => {
    const said = INTENT_ERRORS.indexOf('Sanctioned');
    const slot = { owner: OWNER, lendingAsset: D, collateralAsset: D, slot: 0 } as never;
    const code = async (status: number | Record<string, number>) => (await previewSlotFill(chain(status, { previewIntent: { intentError: said } }), D, ME, ME, slot, 1n, 1n))?.intentError;
    expect(await code(2)).toBe(INTENT_SCREEN_UNAVAILABLE);
    expect(await code({ [ME]: 2, [OWNER]: 1 })).toBe(said);
    expect(await code({ [ME]: 0, [OWNER]: 2 })).toBe(INTENT_SCREEN_UNAVAILABLE);
    expect(intentRefusalText(INTENT_SCREEN_UNAVAILABLE, copy)).toBe('whyIntent.intentScreenUnavailable');
  });
});

it('a step the unreadable screen refuses says so in words', () => {
  const abi = [{ type: 'error', name: 'SanctionsOracleUnavailable', inputs: [] }] as const;
  const r = refusalFromError(new ContractFunctionRevertedError({ abi, data: '0xaa1bf1f1', functionName: 'createOffer' }));
  expect(r).toMatchObject({ code: 'SanctionsOracleUnavailable', reason: words.flow.screenUnavailable.text });
});
