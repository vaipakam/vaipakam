import { afterEach, describe, expect, it, vi } from 'vitest';
import { encodeFunctionData, toFunctionSelector, type Abi, type AbiFunction } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import errorRaisers from '@vaipakam/contracts/error-raisers.json';
import { getCanonicalAssetsForChain } from '@vaipakam/lib';
import { getDeployment } from '@vaipakam/contracts/deployments';
import { copy } from '../content/copy';
import {
  OPENING_FUNCTIONS,
  openingHoldText,
  openingRefusal,
  orderOpeningRefusal,
  type OpeningReader,
} from './openingRule';

const ZERO = '0x0000000000000000000000000000000000000000';
const TOKEN_A = '0x1111111111111111111111111111111111111111';
const TOKEN_B = '0x2222222222222222222222222222222222222222';
const ME = '0x7777777777777777777777777777777777777777';
const OTHER = '0x8888888888888888888888888888888888888888';
const TESTNET = 84532;
const CURATED = getCanonicalAssetsForChain(TESTNET)[0] as string;
// A Diamond the deployment record names, so its PositionNFT is known.
const DIAMOND = getDeployment(TESTNET)!.diamond as `0x${string}`;

/** The opening rule's two refusals: the selectors of `TermsNotAccepted` and
 *  `NetworkClosing`, whose raisers are every entry that asks the rule. */
const OPENING_ERRORS = ['TermsNotAccepted(address,uint32)', 'NetworkClosing(uint64)'];

function derivedOpeningFunctions(): Set<string> {
  const abi = DIAMOND_ABI_VIEM as Abi;
  const errorSel = (sig: string) =>
    toFunctionSelector(`function ${sig}`).toLowerCase();
  const raisers = (errorRaisers as { raisers: Record<string, string[]> }).raisers;
  const writes = abi.filter(
    (x): x is AbiFunction =>
      x.type === 'function' && x.stateMutability !== 'view' && x.stateMutability !== 'pure',
  );
  const bySelector = new Map(writes.map((f) => [toFunctionSelector(f).toLowerCase(), f.name]));
  const out = new Set<string>();
  for (const sig of OPENING_ERRORS) {
    const list = raisers[errorSel(sig)];
    expect(list, `no raisers recorded for ${sig}`).toBeDefined();
    for (const entry of list) {
      const m = /\((0x[0-9a-f]{8})\)$/.exec(entry);
      expect(m, `unreadable raiser entry ${entry}`).not.toBeNull();
      const name = bySelector.get(m![1]);
      // A raiser outside the Diamond (a standalone contract) is not a
      // Diamond write this app can send.
      if (name !== undefined) out.add(name);
    }
  }
  return out;
}

describe('the opening table matches the compiled contracts (#4431 rule C)', () => {
  it('names exactly the Diamond functions that can raise the opening refusals', () => {
    const derived = [...derivedOpeningFunctions()].sort();
    expect(derived.length).toBeGreaterThan(10);
    expect(Object.keys(OPENING_FUNCTIONS).sort()).toEqual(derived);
  });

  it('keys by a name no other Diamond function shares', () => {
    const names = (DIAMOND_ABI_VIEM as Abi)
      .filter((x) => x.type === 'function')
      .map((x) => (x as AbiFunction).name);
    for (const n of Object.keys(OPENING_FUNCTIONS)) {
      expect(names.filter((m) => m === n), n).toHaveLength(1);
    }
  });
});

const offer = (lendingAsset: string, collateralAsset: string) => ({
  offerType: 0,
  assetType: 0,
  lendingAsset,
  collateralAssetType: 0,
  collateralAsset,
  prepayAsset: ZERO,
});

function reader(
  offers: Record<string, unknown>,
  more: { loans?: Record<string, unknown>; owners?: Record<string, string> } = {},
): OpeningReader {
  return {
    readContract: vi.fn(async ({ functionName, args }) => {
      const id = String(args[0]);
      if (functionName === 'isPositionRetired') return false;
      const table: Record<string, unknown> | undefined =
        functionName === 'getOffer'
          ? offers
          : functionName === 'getLoanDetails'
            ? more.loans
            : functionName === 'holderOf'
              ? more.owners
              : undefined;
      if (!table || !(id in table)) throw new Error('not found');
      return table[id];
    }),
  };
}

const ask = (functionName: string, args: readonly unknown[], r: OpeningReader) =>
  openingRefusal({ chainId: TESTNET, diamond: DIAMOND, functionName, args, reader: r, account: ME });

describe('openingRefusal', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('never refuses in a build that runs the token check, and reads nothing', async () => {
    const r = reader({});
    expect(await ask('matchOffers', [1n, 2n], r)).toBeNull();
    expect(await ask('flashLoan', [], r)).toBeNull();
    expect(r.readContract).not.toHaveBeenCalled();
  });

  describe('in the copy', () => {
    const copyBuild = () => vi.stubEnv('VITE_BUILD_MODE', 'chain-only');

    it('lets a step that opens nothing through', async () => {
      copyBuild();
      expect(await ask('repayLoan', [1n], reader({}))).toBeNull();
    });

    it('reads a match from the chain by offer id, not from the screen', async () => {
      copyBuild();
      const ok = reader({ '1': offer(CURATED, CURATED), '2': offer(CURATED, CURATED) });
      expect(await ask('matchOffers', [1n, 2n], ok)).toBeNull();
      const bad = reader({ '1': offer(CURATED, CURATED), '2': offer(CURATED, TOKEN_B) });
      expect(await ask('matchOffers', [1n, 2n], bad)).toBe(
        openingHoldText(TESTNET, [offer(CURATED, TOKEN_B)]),
      );
      expect(await ask('matchOffers', [1n, 2n], bad)).toBe(
        copy.tokenSecurity.copyGateNotRun(copy.offerFlow.securityLegCollateral),
      );
    });

    it('refuses when an offer cannot be read', async () => {
      copyBuild();
      expect(await ask('matchOffers', [1n, 3n], reader({ '1': offer(CURATED, CURATED) }))).toBe(
        copy.tokenSecurity.copyNotRun,
      );
    });

    it('reads an accept from its terms argument', async () => {
      copyBuild();
      expect(await ask('acceptOffer', [1n, offer(CURATED, CURATED), '0x'], reader({}))).toBeNull();
      expect(await ask('acceptOffer', [1n, offer(TOKEN_A, CURATED), '0x'], reader({}))).toBe(
        copy.tokenSecurity.copyGateNotRun(copy.offerFlow.securityLegLoanAsset),
      );
    });

    it('reads a basket accept from its loan asset and every leg', async () => {
      copyBuild();
      const basket = (lendingAsset: string, legs: string[]) => ({
        terms: { ...offer(lendingAsset, ZERO) },
        legs: legs.map((asset) => ({ asset, amount: 1n })),
      });
      const put = (b: unknown) => ask('acceptBasketOffer', [1n, b, '0x'], reader({}));
      expect(await put(basket(CURATED, [CURATED, CURATED]))).toBeNull();
      expect(await put(basket(TOKEN_A, [CURATED, CURATED]))).toBe(
        copy.tokenSecurity.copyGateNotRun(copy.offerFlow.securityLegLoanAsset),
      );
      // A leg past the first is held too, never read as no collateral.
      expect(await put(basket(CURATED, [CURATED, TOKEN_B]))).not.toBeNull();
      for (const bad of [basket(CURATED, []), { terms: offer(CURATED, ZERO) }, basket(CURATED, Array(9).fill(CURATED) as string[]), null]) {
        expect(await put(bad)).toBe(copy.tokenSecurity.copyNotRun);
      }
    });

    it('never reads a basket offer met by its id as one with no collateral', async () => {
      copyBuild();
      const r = reader({ '1': offer(CURATED, ZERO), '2': offer(CURATED, CURATED) });
      expect(await ask('matchOffers', [1n, 2n], r)).toBe(copy.tokenSecurity.copyNotRun);
    });

    it('lets every step that ends or protects a position through, with a non-curated leg', async () => {
      copyBuild();
      const exempt = Object.entries(OPENING_FUNCTIONS)
        .filter(([, e]) => 'exempt' in e)
        .map(([n]) => n)
        .sort();
      expect(exempt).toEqual([
        'agreeLoanChange',
        'createLoanSaleOffer',
        'extendLoanInPlace',
        'offsetWithNewOffer',
        'runLoanChange',
        'sellLoanViaBuyOffer',
        'setAutoExtendBorrowerCaps',
        'setAutoExtendLenderCaps',
        'setAutoRefinanceCaps',
        'setExitInstruction',
        'setRefillRule',
        'setSharedTopUp',
        'setStandingInstructions',
        'transferObligationViaOffer',
      ]);
      // Every offer read answers with a non-curated leg: an exempt step
      // must not even ask.
      const r = reader({ '1': offer(TOKEN_A, TOKEN_B), '2': offer(TOKEN_A, TOKEN_B) });
      const abi = DIAMOND_ABI_VIEM as Abi;
      for (const n of exempt) {
        expect(await ask(n, [1n, 2n, 0n, TOKEN_A, 0n, true, TOKEN_B, false, 0n], r), n).toBeNull();
        const fn = abi.find((x) => x.type === 'function' && (x as AbiFunction).name === n) as AbiFunction;
        expect(fn, n).toBeDefined();
      }
      expect(r.readContract).not.toHaveBeenCalled();
    });

    describe('a refinance request on the borrower\'s own loan', () => {
      // The loan's own tokens: a curated principal and a non-curated collateral.
      const loan = {
        assetType: 0,
        principalAsset: CURATED,
        collateralAssetType: 0,
        collateralAsset: TOKEN_A,
        prepayAsset: ZERO,
        borrowerTokenId: 42n,
      };
      const request = (collateralAsset: string, refinanceTargetLoanId = 5n) => ({
        ...offer(CURATED, collateralAsset),
        refinanceTargetLoanId,
      });
      const HELD = copy.tokenSecurity.copyGateNotRun(copy.offerFlow.securityLegCollateral);

      it('reaches the wallet with a non-curated leg when its tokens and holder match the loan', async () => {
        copyBuild();
        const r = reader({}, { loans: { '5': loan }, owners: { '42': ME } });
        expect(await ask('createOffer', [request(TOKEN_A), 0n], r)).toBeNull();
      });

      it('is held when its collateral differs from the loan\'s', async () => {
        copyBuild();
        const r = reader({}, { loans: { '5': loan }, owners: { '42': ME } });
        expect(await ask('createOffer', [request(TOKEN_B), 0n], r)).toBe(HELD);
      });

      it('is held when the sender does not hold the borrower position', async () => {
        copyBuild();
        const r = reader({}, { loans: { '5': loan }, owners: { '42': OTHER } });
        expect(await ask('createOffer', [request(TOKEN_A), 0n], r)).toBe(HELD);
      });

      it('is held when the loan cannot be read', async () => {
        copyBuild();
        const r = reader({}, { owners: { '42': ME } });
        expect(await ask('createOffer', [request(TOKEN_A), 0n], r)).toBe(HELD);
      });

      it('is held as an ordinary offer when it names no loan', async () => {
        copyBuild();
        const r = reader({}, { loans: { '5': loan }, owners: { '42': ME } });
        expect(await ask('createOffer', [request(TOKEN_A, 0n), 0n], r)).toBe(HELD);
      });
    });

    it('refuses an entry the table does not resolve', async () => {
      copyBuild();
      expect(await ask('borrowInstant', [], reader({}))).toBe(copy.tokenSecurity.copyNotRun);
      expect(await ask('initiateLoan', [], reader({}))).toBe(copy.tokenSecurity.copyNotRun);
    });

    it('answers every call inside a multicall, and refuses one it cannot decode', async () => {
      copyBuild();
      const abi = DIAMOND_ABI_VIEM as Abi;
      const match = encodeFunctionData({ abi, functionName: 'matchOffers', args: [1n, 2n] });
      const ok = reader({ '1': offer(CURATED, CURATED), '2': offer(CURATED, CURATED) });
      const bad = reader({ '1': offer(CURATED, CURATED), '2': offer(TOKEN_A, CURATED) });
      const calls = [{ callData: match, allowFailure: true }];
      expect(await ask('multicall', [calls], ok)).toBeNull();
      expect(await ask('multicall', [calls], bad)).not.toBeNull();
      expect(await ask('multicall', [[{ callData: '0xdeadbeef', allowFailure: true }]], ok)).toBe(
        copy.tokenSecurity.copyNotRun,
      );
    });
  });
});

describe('orderOpeningRefusal (the signed-offer signer)', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('refuses a non-curated order leg in the copy only', () => {
    const order = { ...offer(CURATED, TOKEN_A), assetType: '0', collateralAssetType: '0' };
    expect(orderOpeningRefusal(TESTNET, order)).toBeNull();
    vi.stubEnv('VITE_BUILD_MODE', 'chain-only');
    expect(orderOpeningRefusal(TESTNET, order)).toBe(
      copy.tokenSecurity.copyGateNotRun(copy.offerFlow.securityLegCollateral),
    );
    expect(orderOpeningRefusal(TESTNET, offer(CURATED, CURATED))).toBeNull();
    expect(orderOpeningRefusal(TESTNET, { assetType: 0 })).toBe(copy.tokenSecurity.copyNotRun);
  });
});
