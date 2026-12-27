/**
 * Rate Desk phase 3 (#1131) — the signed-offer book's EIP-712 ingest gate.
 *
 * Two layers under test:
 *
 *   1. `signedOfferEip712.ts` — the hash/verify helpers MUST agree with
 *      `contracts/src/libraries/LibSignedOffer.sol` byte-for-byte. The
 *      known-good vector here is constructed INDEPENDENTLY of the helper:
 *      the typehash is keccak256 of a byte-for-byte copy of the contract's
 *      canonical type string, read from LibSignedOffer.sol itself, the struct hash is
 *      a manual `keccak256(abi.encode(typehash, ...32 static words))`, and
 *      the digest is a manual `keccak256(0x1901 ‖ domainSeparator ‖
 *      structHash)` with the domain separator assembled from the contract's
 *      domain constants (LibSignedOffer.sol:132-154). If the helper's
 *      viem-typed description ever drifts from the Solidity struct (field
 *      order, a type, the domain name), these assertions break.
 *
 *   2. `validateOrder` (signedOfferRoutes.ts) — the strict shape gate for
 *      the public POST surface.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  concatHex,
  encodeAbiParameters,
  keccak256,
  stringToHex,
  type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { NO_COLLECTION, NO_RATE_LINK, NO_STAMP_BOUND, NO_DUE_BY, NO_PRICE_LIMIT, NO_TAKER_LIST } from '@vaipakam/lib/signedOfferWire';
import {
  SIGNED_OFFER_TYPES,
  SIGNED_OFFER_FIELD_NAMES,
  ceilingOf,
  orderHashOf,
  signedOfferDigest,
  signedOfferDomain,
  toTypedMessage,
  verifySignedOfferSignature,
  type SignedOrderWire,
} from '../src/signedOfferEip712';
import { validateOrder } from '../src/signedOfferRoutes';

/**
 * The contract's canonical type string, read from its source of truth:
 * the string literals of `SIGNED_OFFER_TYPEHASH = keccak256(...)` in
 * LibSignedOffer.sol. A pinned copy here went stale once (#3682 added
 * `address integrator`), so the test reads the contract instead.
 */
function contractTypeString(): string {
  const src = readFileSync(
    fileURLToPath(
      new URL('../../../contracts/src/libraries/LibSignedOffer.sol', import.meta.url),
    ),
    'utf8',
  );
  const m = /bytes32\s+internal\s+constant\s+SIGNED_OFFER_TYPEHASH\s*=\s*keccak256\(([\s\S]*?)\);/.exec(
    src,
  );
  if (!m) throw new Error('SIGNED_OFFER_TYPEHASH not found in LibSignedOffer.sol');
  // The argument is adjacent string literals only (Solidity concatenates
  // them); anything else would mean the shape changed and must fail here.
  const body = m[1].replace(/\/\/[^\n]*/g, '');
  const literals = [...body.matchAll(/"([^"\\]*)"/g)];
  const rest = body.replace(/"([^"\\]*)"/g, '').trim();
  if (rest !== '') throw new Error(`unexpected tokens in SIGNED_OFFER_TYPEHASH: ${rest}`);
  return literals.map((l) => l[1]).join('');
}

const CONTRACT_TYPE_STRING = contractTypeString();

const TEST_PK =
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80' as Hex; // anvil key 0
const SIGNER = privateKeyToAccount(TEST_PK);
const DIAMOND = '0x00000000000000000000000000000000000d1a0d' as Hex;
const CHAIN_ID = 84532;

const FUTURE = 4102444800; // 2100-01-01 — safely past any test clock
/** Fixed validateOrder clock — well before FUTURE. */
const NOW = 1783000000;
/** In-horizon signature deadline for the GTC fixture — the ticket-policy
 *  7d shape. Non-zero deadlines not covered by the order's own
 *  `expiresAt` are capped at now + 30d (#1145 round-2), so the fixture
 *  can't use FUTURE any more. */
const DEADLINE_7D = String(NOW + 7 * 86_400);

function makeOrder(overrides: Partial<SignedOrderWire> = {}): SignedOrderWire {
  return {
    offerType: '0',
    lendingAsset: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    // Single-value principal (#1145 r3): a RANGED lender order with
    // constant non-zero collateral can never satisfy the matcher's
    // constant-ratio vet ('ranged-collateral-ratio'), so the base fixture
    // carries the desk's collapse-to-single-value lender shape.
    amount: '5000000000000000000',
    amountMax: '5000000000000000000',
    interestRateBps: '500',
    interestRateBpsMax: '800',
    collateralAsset: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    collateralAmount: '2000000000000000000',
    // Single-value: the default fixture is a LENDER order (offerType 0)
    // and `validateOrder` mirrors `LenderCollateralRangeNotAllowed`.
    collateralAmountMax: '2000000000000000000',
    durationDays: '30',
    assetType: '0',
    collateralAssetType: '0',
    tokenId: '0',
    quantity: '0',
    collateralTokenId: '0',
    collateralQuantity: '0',
    prepayAsset: '0x0000000000000000000000000000000000000000',
    allowsPartialRepay: true,
    allowsPrepayListing: false,
    allowsParallelSale: false,
    expiresAt: '0',
    fillMode: '0',
    periodicInterestCadence: '0',
    refinanceTargetLoanId: '0',
    useFullTermInterest: false,
    lifecycleFlex: '0',
    integrator: '0x0000000000000000000000000000000000000000',
    creatorFull: false,
    creatorMaxCStar: '0',
    creatorAllowFullDowngrade: false,
    maxTreasuryFeeBps: '200',
    maxLoanInitiationFeeBps: '20',
    allowedTaker: '0x0000000000000000000000000000000000000000',
    coSigner: '0x0000000000000000000000000000000000000000',
    signer: SIGNER.address.toLowerCase(),
    nonce: '7',
    deadline: DEADLINE_7D,
    ...NO_COLLECTION,
    ...NO_RATE_LINK,
    ...NO_STAMP_BOUND,
    ...NO_DUE_BY,
    ...NO_TAKER_LIST,
    ...NO_PRICE_LIMIT,
    settingsVersion: '0',
    lendingAssetIlliquid: false,
    collateralAssetIlliquid: false,
    ...overrides,
  };
}

describe('signedOfferEip712 — hash agreement with LibSignedOffer.sol', () => {
  it('the typed-data description derives EXACTLY the contract typehash string', () => {
    // Rebuild the canonical encodeType from SIGNED_OFFER_TYPES the way
    // EIP-712 does and pin it against the contract's string. This is the
    // load-bearing drift guard: field ORDER and TYPES both feed it.
    const derived =
      'SignedOffer(' +
      SIGNED_OFFER_TYPES.SignedOffer.map((f) => `${f.type} ${f.name}`).join(',') +
      ')';
    expect(derived).toBe(CONTRACT_TYPE_STRING);
    expect(SIGNED_OFFER_FIELD_NAMES.length).toBe(61);
  });

  it('orderHashOf equals a manually-assembled keccak256(abi.encode(typehash, ...fields))', () => {
    const order = makeOrder();
    const typehash = keccak256(stringToHex(CONTRACT_TYPE_STRING));
    // EIP-712 hashStruct for an all-static struct is the plain 32-byte-word
    // abi.encode of (typehash, field...) — exactly what LibSignedOffer's
    // three-chunk `bytes.concat(abi.encode(...))` produces.
    const msg = toTypedMessage(order);
    const manual = keccak256(
      encodeAbiParameters(
        [
          { type: 'bytes32' },
          ...SIGNED_OFFER_TYPES.SignedOffer.map((f) => ({ type: f.type })),
        ],
        [
          typehash,
          ...SIGNED_OFFER_TYPES.SignedOffer.map(
            (f) => (msg as Record<string, unknown>)[f.name],
          ),
        ] as never,
      ),
    );
    expect(orderHashOf(order)).toBe(manual);
  });

  it('signedOfferDigest equals keccak256(0x1901 ‖ domainSeparator ‖ structHash)', () => {
    const order = makeOrder();
    // Domain separator assembled from the contract's constants
    // (LibSignedOffer.sol:132-154).
    const domainTypehash = keccak256(
      stringToHex(
        'EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)',
      ),
    );
    const domainSeparator = keccak256(
      encodeAbiParameters(
        [
          { type: 'bytes32' },
          { type: 'bytes32' },
          { type: 'bytes32' },
          { type: 'uint256' },
          { type: 'address' },
        ],
        [
          domainTypehash,
          keccak256(stringToHex('Vaipakam SignedOffer')),
          keccak256(stringToHex('1')),
          BigInt(CHAIN_ID),
          DIAMOND,
        ],
      ),
    );
    const manual = keccak256(
      concatHex(['0x1901', domainSeparator, orderHashOf(order)]),
    );
    expect(signedOfferDigest(order, CHAIN_ID, DIAMOND)).toBe(manual);
  });

  it('changing any field changes the order hash (digest binds every term)', () => {
    const base = orderHashOf(makeOrder());
    expect(orderHashOf(makeOrder({ interestRateBps: '501' }))).not.toBe(base);
    expect(orderHashOf(makeOrder({ allowsPartialRepay: false }))).not.toBe(base);
    expect(orderHashOf(makeOrder({ nonce: '8' }))).not.toBe(base);
  });
});

describe('signedOfferEip712 — signature verification', () => {
  async function sign(order: SignedOrderWire, chainId = CHAIN_ID, diamond = DIAMOND) {
    return SIGNER.signTypedData({
      domain: signedOfferDomain(chainId, diamond as Hex),
      types: SIGNED_OFFER_TYPES,
      primaryType: 'SignedOffer',
      message: toTypedMessage(order),
    });
  }

  it('accepts the signer’s own signature', async () => {
    const order = makeOrder();
    const sig = await sign(order);
    expect(
      await verifySignedOfferSignature(order, sig, CHAIN_ID, DIAMOND),
    ).toBe(true);
  });

  it('rejects a signature over TAMPERED terms', async () => {
    const order = makeOrder();
    const sig = await sign(order);
    const tampered = makeOrder({ amount: '999' });
    expect(
      await verifySignedOfferSignature(tampered, sig, CHAIN_ID, DIAMOND),
    ).toBe(false);
  });

  it('rejects a cross-chain / cross-diamond replay (domain binding)', async () => {
    const order = makeOrder();
    const sig = await sign(order);
    expect(await verifySignedOfferSignature(order, sig, 1, DIAMOND)).toBe(false);
    expect(
      await verifySignedOfferSignature(
        order,
        sig,
        CHAIN_ID,
        '0xcccccccccccccccccccccccccccccccccccccccc' as Hex,
      ),
    ).toBe(false);
  });

  it('rejects a signature from a DIFFERENT key than order.signer', async () => {
    const order = makeOrder({
      signer: '0xdddddddddddddddddddddddddddddddddddddddd',
    });
    const sig = await sign(order); // signed by SIGNER, claims to be 0xdd…
    expect(
      await verifySignedOfferSignature(order, sig, CHAIN_ID, DIAMOND),
    ).toBe(false);
  });

  it('treats malformed signature bytes as a clean failure, not a throw', async () => {
    const order = makeOrder();
    expect(
      await verifySignedOfferSignature(order, '0x1234' as Hex, CHAIN_ID, DIAMOND),
    ).toBe(false);
  });
});

describe('ceilingOf — mirrors SignedOfferFacet._ceiling', () => {
  it('amountMax 0 collapses to amount; otherwise amountMax', () => {
    expect(ceilingOf('100', '0')).toBe(100n);
    expect(ceilingOf('100', '500')).toBe(500n);
  });
});

describe('validateOrder — the POST shape gate', () => {
  it('accepts a canonical order and lowercases addresses', () => {
    const raw = makeOrder({
      lendingAsset: '0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    }) as unknown as Record<string, unknown>;
    const out = validateOrder(raw, NOW);
    expect('order' in out).toBe(true);
    if ('order' in out) {
      expect(out.order.lendingAsset).toBe(
        '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      );
    }
  });

  function expectError(raw: Record<string, unknown>, error: string) {
    const out = validateOrder(raw, NOW);
    expect(out).toEqual({ error });
  }

  it('#3327 — checks the maker-protection fields and keeps a named taker and co-signer', () => {
    const r = (o: Partial<SignedOrderWire>) => makeOrder(o) as unknown as Record<string, unknown>;
    expectError(r({ maxTreasuryFeeBps: '65536' }), 'invalid-maxTreasuryFeeBps');
    expectError(r({ maxLoanInitiationFeeBps: '-1' }), 'invalid-maxLoanInitiationFeeBps');
    expectError(r({ allowedTaker: '0x12' }), 'invalid-allowedTaker');
    expectError(r({ coSigner: 'nope' }), 'invalid-coSigner');
    const out = validateOrder(
      r({
        maxTreasuryFeeBps: '0',
        maxLoanInitiationFeeBps: '65535',
        allowedTaker: '0xCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC',
        coSigner: '0xDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD',
        // #4810: the book holds only orders that become public, so a named
        // taker carries a time to open to everyone within the order's life.
        openToAllAt: String(NOW + 3600),
      }),
      NOW,
    );
    expect('order' in out && out.order.allowedTaker).toBe('0xcccccccccccccccccccccccccccccccccccccccc');
    expect('order' in out && out.order.coSigner).toBe('0xdddddddddddddddddddddddddddddddddddddddd');
    expect('order' in out && out.order.maxTreasuryFeeBps).toBe('0');
  });

  it('#3328 — refuses a collection order and any non-zero collection field', () => {
    const r = (o: Partial<SignedOrderWire>) => makeOrder(o) as unknown as Record<string, unknown>;
    expectError(r({ setKind: '1', loans: '3' }), 'unsupported-collection');
    expectError(r({ loans: '3' }), 'invalid-loans');
    expectError(
      r({ exclusionsHash: `0x${'1'.repeat(64)}` }),
      'invalid-exclusionsHash',
    );
    expectError(r({ startTime: '1' }), 'invalid-startTime');
  });

  it('#3328 — the collection fields change the order hash', () => {
    const base = orderHashOf(makeOrder());
    expect(orderHashOf(makeOrder({ setKind: '1' }))).not.toBe(base);
    expect(orderHashOf(makeOrder({ setRoot: `0x${'2'.repeat(64)}` }))).not.toBe(base);
    expect(orderHashOf(makeOrder({ startTime: '1' }))).not.toBe(base);
  });

  it('rejects a missing / extra field (exact 52-key contract)', () => {
    const missing = makeOrder() as unknown as Record<string, unknown>;
    delete missing.nonce;
    expectError(missing, 'order-field-count');

    const extra = {
      ...(makeOrder() as unknown as Record<string, unknown>),
    };
    delete extra.nonce;
    extra.bogus = '1';
    expectError(extra, 'order-unknown-field-bogus');
  });

  it('rejects out-of-range enums', () => {
    expectError(
      makeOrder({ offerType: '2' }) as unknown as Record<string, unknown>,
      'invalid-offerType',
    );
    expectError(
      makeOrder({ fillMode: '3' }) as unknown as Record<string, unknown>,
      'invalid-fillMode',
    );
    expectError(
      makeOrder({ periodicInterestCadence: '5' }) as unknown as Record<
        string,
        unknown
      >,
      'invalid-periodicInterestCadence',
    );
  });

  it('rejects non-canonical decimals and oversized uints', () => {
    expectError(
      makeOrder({ amount: '01' }) as unknown as Record<string, unknown>,
      'invalid-amount',
    );
    expectError(
      makeOrder({ nonce: String(2n ** 256n) }) as unknown as Record<
        string,
        unknown
      >,
      'invalid-nonce',
    );
  });

  it('rejects a zero principal (unfillable by contract construction)', () => {
    expectError(
      makeOrder({ amount: '0' }) as unknown as Record<string, unknown>,
      'invalid-amount',
    );
  });

  it('bounds durationDays to the 1..4385 governance ceiling', () => {
    expectError(
      makeOrder({ durationDays: '0' }) as unknown as Record<string, unknown>,
      'invalid-durationDays',
    );
    expectError(
      makeOrder({ durationDays: '4386' }) as unknown as Record<string, unknown>,
      'invalid-durationDays',
    );
  });

  it('rejects lapsed deadline / expiresAt; 0 stays GTC-valid', () => {
    expectError(
      makeOrder({ deadline: String(NOW - 1) }) as unknown as Record<
        string,
        unknown
      >,
      'invalid-deadline',
    );
    expectError(
      makeOrder({ expiresAt: String(NOW) }) as unknown as Record<string, unknown>,
      'invalid-expiresAt',
    );
    const gtc = validateOrder(
      makeOrder({ deadline: '0', expiresAt: '0' }) as unknown as Record<
        string,
        unknown
      >,
      NOW,
    );
    expect('order' in gtc).toBe(true);
  });

  // #1145 round-2 — non-zero deadlines the order's own expiresAt does
  // not cover are horizon-capped at now + 30d (the API-abuse cap; the
  // ticket's own GTC policy is chainNow + 7d). `deadline = 0` keeps its
  // contract-GTC semantics (pinned above); a deadline ≤ expiresAt is
  // exempt — the signature dies with the advertised GTT expiry and
  // on-chain exposure is min(deadline, expiresAt) anyway.
  it('caps uncovered non-zero deadlines at now + 30d; expiresAt-covered ones pass', () => {
    // GTC + far deadline: effectively-unbounded signature → rejected.
    expectError(
      makeOrder({ deadline: String(FUTURE) }) as unknown as Record<
        string,
        unknown
      >,
      'deadline-above-horizon',
    );
    expectError(
      makeOrder({ deadline: String(NOW + 31 * 86_400) }) as unknown as Record<
        string,
        unknown
      >,
      'deadline-above-horizon',
    );
    // A deadline outliving a shorter expiresAt AND the horizon: the
    // uncovered tail is the same unbounded shape → rejected.
    expectError(
      makeOrder({
        expiresAt: String(NOW + 10 * 86_400),
        deadline: String(FUTURE),
      }) as unknown as Record<string, unknown>,
      'deadline-above-horizon',
    );
    // deadline == expiresAt at 90d (the ticket's GTT policy): covered,
    // beyond-horizon is fine.
    const gtt = validateOrder(
      makeOrder({
        expiresAt: String(NOW + 90 * 86_400),
        deadline: String(NOW + 90 * 86_400),
      }) as unknown as Record<string, unknown>,
      NOW,
    );
    expect('order' in gtt).toBe(true);
    // Exactly at the horizon boundary: allowed (cap is strict-greater).
    const atCap = validateOrder(
      makeOrder({ deadline: String(NOW + 30 * 86_400) }) as unknown as Record<
        string,
        unknown
      >,
      NOW,
    );
    expect('order' in atCap).toBe(true);
  });

  // #1145 round-3 — non-zero expiresAt is capped at the contract's create
  // horizon (LibVaipakam.MAX_OFFER_EXPIRY_HORIZON = 365 days): every fill
  // attempted before the horizon catches up reverts OfferExpiryAboveCap
  // in OfferCreateFacet._writeOfferPrincipalFields, so a beyond-horizon
  // row is guaranteed-unfillable depth at ingest time.
  it('caps non-zero expiresAt at now + 365d (OfferExpiryAboveCap mirror)', () => {
    const YEAR = 365 * 86_400;
    expectError(
      makeOrder({ expiresAt: String(NOW + YEAR + 1) }) as unknown as Record<
        string,
        unknown
      >,
      'expiry-above-horizon',
    );
    // Exactly at the horizon: allowed — the contract's cap is
    // strict-greater, same as the deadline cap above.
    const atCap = validateOrder(
      makeOrder({ expiresAt: String(NOW + YEAR) }) as unknown as Record<
        string,
        unknown
      >,
      NOW,
    );
    expect('order' in atCap).toBe(true);
    // The deadline exemption (deadline <= expiresAt) is now transitively
    // bounded: a 2-year deadline == expiresAt fails on the EXPIRY first.
    expectError(
      makeOrder({
        expiresAt: String(NOW + 2 * YEAR),
        deadline: String(NOW + 2 * YEAR),
      }) as unknown as Record<string, unknown>,
      'expiry-above-horizon',
    );
  });

  it('rejects a wrongly-typed bool', () => {
    expectError(
      makeOrder({
        allowsPartialRepay: 'true' as unknown as boolean,
      }) as unknown as Record<string, unknown>,
      'invalid-allowsPartialRepay',
    );
  });

  // ── Static fill-path materialization invariants (Codex #1145 r1) ──
  // Each mirrors the contract error `createSignedOfferVault`'s path
  // would revert with — a stored violation would advertise an order a
  // taker signs + approves for that can NEVER fill.
  describe('materialization invariants', () => {
    const raw = (o: Partial<SignedOrderWire>) =>
      makeOrder(o) as unknown as Record<string, unknown>;

    it('takes a zero amountMax as the one amount, and keeps it as signed', () => {
      const res = validateOrder(raw({ amountMax: '0', fillMode: '1' }), NOW);
      expect('order' in res && res.order.amountMax).toBe('0');
    });

    it('rejects amountMax below amount (InvalidAmountRange)', () => {
      expectError(
        raw({ amount: '100', amountMax: '99' }),
        'amount-range',
      );
    });

    it('rejects an inverted rate range (InvalidRateRange); a zero-zero rate stays valid', () => {
      expectError(
        raw({ interestRateBps: '800', interestRateBpsMax: '500' }),
        'rate-range',
      );
      // No-interest shape: zero on both ends is structurally meaningful.
      const zeroRate = validateOrder(
        raw({ interestRateBps: '0', interestRateBpsMax: '0' }),
        NOW,
      );
      expect('order' in zeroRate).toBe(true);
    });

    it('rejects a rate ceiling above 10000 bps (InterestRateAboveCeiling)', () => {
      expectError(
        raw({ interestRateBps: '500', interestRateBpsMax: '10001' }),
        'rate-above-ceiling',
      );
    });

    it('rejects AON with a non-trivial amount range (AonRequiresSingleValueAmount)', () => {
      // Explicit range — the base fixture is single-value since #1145 r3.
      expectError(
        raw({ fillMode: '1', amount: '1000000000000000000' }),
        'aon-single-value',
      );
      const single = validateOrder(
        raw({ fillMode: '1', amount: '5', amountMax: '5' }),
        NOW,
      );
      expect('order' in single).toBe(true);
    });

    it('rejects IOC without an expiry (IocRequiresExpiry)', () => {
      expectError(
        raw({ fillMode: '2', amount: '5', amountMax: '5', expiresAt: '0' }),
        'ioc-requires-expiry',
      );
      const withExpiry = validateOrder(
        raw({ fillMode: '2', expiresAt: String(NOW + 86_400) }),
        NOW,
      );
      expect('order' in withExpiry).toBe(true);
    });

    it('rejects a mixed-zero collateral pair; both-zero (explicit no-collateral) passes', () => {
      expectError(
        raw({ collateralAmount: '0', collateralAmountMax: '5' }),
        'invalid-collateralAmount', // CollateralMustBePositive
      );
      expectError(
        raw({ collateralAmount: '5', collateralAmountMax: '0' }),
        'invalid-collateralAmountMax', // CollateralAmountMaxMustBePositive
      );
      const noCollateral = validateOrder(
        raw({ collateralAmount: '0', collateralAmountMax: '0' }),
        NOW,
      );
      expect('order' in noCollateral).toBe(true);
    });

    it('rejects collateralAmountMax below collateralAmount (InvalidCollateralAmountRange)', () => {
      expectError(
        raw({
          offerType: '1',
          collateralAmount: '10',
          collateralAmountMax: '9',
        }),
        'collateral-range',
      );
    });

    it('rejects a RANGED lender collateral (LenderCollateralRangeNotAllowed); borrower ranges pass', () => {
      expectError(
        raw({
          offerType: '0',
          collateralAmount: '10',
          collateralAmountMax: '20',
        }),
        'lender-collateral-range',
      );
      const borrowerRange = validateOrder(
        raw({
          offerType: '1',
          collateralAmount: '10',
          collateralAmountMax: '20',
        }),
        NOW,
      );
      expect('order' in borrowerRange).toBe(true);
    });

    it('rejects non-ERC-20 legs and refinance tags (SignedOfferUnsupportedShape, v0.5 scope)', () => {
      expectError(raw({ assetType: '1' }), 'unsupported-asset-type');
      expectError(raw({ collateralAssetType: '2' }), 'unsupported-asset-type');
      expectError(
        raw({ refinanceTargetLoanId: '7' }),
        'unsupported-refinance',
      );
    });

    it('rejects allowsParallelSale (needs NFT collateral — impossible under the v0.5 ERC-20 shape)', () => {
      expectError(raw({ allowsParallelSale: true }), 'unsupported-parallel-sale');
    });

    it('rejects zero lendingAsset / collateralAsset / signer; prepayAsset keeps the zero sentinel', () => {
      // Codex #1145 r2 — a zero leg is guaranteed-unfillable: every fill
      // path classifies both legs via OracleFacet.checkLiquidity, which
      // reverts InvalidAsset() on address(0). Zero signer can never recover
      // from a signature; per-field error beats an opaque bad-signature.
      const ZERO = '0x0000000000000000000000000000000000000000';
      expectError(raw({ lendingAsset: ZERO }), 'zero-lendingAsset');
      expectError(raw({ collateralAsset: ZERO }), 'zero-collateralAsset');
      expectError(raw({ signer: ZERO }), 'zero-signer');
      // prepayAsset zero is the contract's "no prepay asset" sentinel — the
      // base fixture already carries it and must keep validating.
      const zeroPrepay = validateOrder(raw({ prepayAsset: ZERO }), NOW);
      expect('order' in zeroPrepay).toBe(true);
    });

    it('rejects a ranged row with a non-constant collateral ratio (SignedOfferRatioNotConstant)', () => {
      // #1145 r3 — mirrors SignedOfferFacet._vetSignedOfferForMatch:
      // `collateralAmount * ceiling == effCollMax * amount`, ranged rows
      // only (they are matcher-only depth).
      expectError(
        raw({
          offerType: '1',
          amount: '100',
          amountMax: '1000',
          collateralAmount: '10',
          collateralAmountMax: '20',
        }),
        'ranged-collateral-ratio',
      );
      // Ranged LENDER + constant non-zero collateral is the same dead
      // shape (lender collateral is structurally single-value, so the
      // ratio can never hold across the range).
      expectError(
        raw({ amount: '1000000000000000000' }),
        'ranged-collateral-ratio',
      );
      // Proportional borrower range slices cleanly: 10*1000 == 100*100.
      const proportional = validateOrder(
        raw({
          offerType: '1',
          amount: '100',
          amountMax: '1000',
          collateralAmount: '10',
          collateralAmountMax: '100',
        }),
        NOW,
      );
      expect('order' in proportional).toBe(true);
      // Both-zero no-collateral carve-out: 0*ceiling == 0*amount on-chain
      // too, so the ranged no-collateral shape stays accepted.
      const noCollateral = validateOrder(
        raw({
          amount: '100',
          amountMax: '1000',
          collateralAmount: '0',
          collateralAmountMax: '0',
        }),
        NOW,
      );
      expect('order' in noCollateral).toBe(true);
    });

    it('rejects a self-collateralized pair (SelfCollateralizedOffer)', () => {
      expectError(
        raw({
          collateralAsset: '0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        }),
        'self-collateralized', // lendingAsset is the same 0xaa… address
      );
    });
  });
});
