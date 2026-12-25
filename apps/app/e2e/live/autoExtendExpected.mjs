/**
 * THE EXPECTED PAYLOADS AND PAGE TEXT FOR THE AUTO-EXTEND LIVE DRIVE (#2814).
 *
 * `live-auto-extend.mjs` signs on two dev wallets through one ordered write
 * plan (`writePlan.mjs`). Each step here is the WHOLE request the app must
 * ask to sign, built from the drive's own intent (the limits it types, the
 * reserve it adds) and the chain's facts, never from what the page sends:
 *
 *   borrower  setAutoExtendBorrowerCaps(borrowing or loan, true, 0, maxRate, latestEnd, …)
 *   lender    setAutoExtendLenderCaps(loanId, true, minRate, MAX_INTEREST_BPS, latestEnd)
 *   borrower  approve(Diamond, 0)?  approve(Diamond, exactly amount)?  sign Reserve  fundBorrowingReserve(borrowing or loan, 0, amount, proof)
 *   borrower  withdrawBorrowingReserve(borrower, borrowingId, 0, amount)
 *
 * #3808 — the borrower's limits and the reserve are the loan's BORROWING's
 * (a group of one owner's loans sharing reserves and standing instructions).
 * The app names the borrowing its review shows, and the loan only while it
 * counts in none: `borrowingTarget`, the library rule the app itself uses, so
 * this module is loaded through `importWithLib`. The first step, the
 * borrower's limits, opens a borrowing for a loan that counts in none, so every
 * later step names that one. The drive passes the borrowing as a getter: null
 * while unread (nothing is judged), 0 for none, else its id.
 *
 * The caps mirror the app's `capsArgs` (src/data/autoExtend.ts): the side a
 * party does not bound is left open, 0 below and the protocol's maximum
 * above. The approvals mirror erc20.ts `ensureAllowance`: none when the
 * allowance already covers the deposit, a reset to 0 only for a smaller
 * leftover, then exactly the deposit.
 *
 * #3379 B3 part 2c-3a — a reserve is set aside only under the holder's own
 * `Reserve` commitment, signed in the holder's vault's EIP-712 domain right
 * before the deposit (`signReserveProof`): its header names the reserve's
 * asset and the amount (token id 0), then the borrowing or the loan as the
 * call names it and the kind. The deposit carries `proof` = { SIG, that
 * nonce, that deadline, that signature }.
 *
 * The text helpers mirror the app's own formatting (src/lib/format.ts) and
 * fill the en catalogue's templates, so the drive compares what the page
 * states with what the chain and the catalogue say it should state.
 *
 * Pure; `autoExtendExpected.test.mjs` pins it.
 */
import { formatUnits } from 'viem';
import { borrowingTarget } from '@vaipakam/lib/borrowingTarget';
import { TX_DEADLINE_SEC, approvalBetween, expectedApproveCall, expectedTx } from './refinanceExpected.mjs';
import { is, optional } from './expectedPayload.mjs';
import { VAULT_HEADER_FIELDS, proofFromSigned } from './offerPostExpected.mjs';

/** The `Reserve` commitment's members (LibVaultCommitmentTypes.RESERVE_TYPE),
 *  header first. `autoExtendExpected.test.mjs` pins them to the contract. */
export const RESERVE_TYPES = {
  Reserve: [
    ...VAULT_HEADER_FIELDS,
    { name: 'borrowingId', type: 'uint256' },
    { name: 'loanId', type: 'uint256' },
    { name: 'reserveKind', type: 'uint8' },
  ],
};

/** The `(borrowingId, loanId)` pair a step names, or null while the drive has
 *  not read the loan's borrowing. `borrowingId` is the drive's getter. */
function targetOf(borrowingId, loanId) {
  const b = borrowingId();
  if (b == null) return null;
  const [named, loan] = borrowingTarget(BigInt(b), BigInt(loanId));
  return { borrowingId: named, loanId: loan };
}

/** The transaction deadline the app signs: read from chain time at the send
 *  (`readTxValidUntil`, TX_DEADLINE_SEC ahead). Judged against the local
 *  clock with ten minutes' slack either way, since the drive reads no anchor
 *  for the deposit. */
const SEND_DEADLINE = is(`the transaction deadline (about ${TX_DEADLINE_SEC}s ahead)`, (v) => {
  const now = BigInt(Math.floor(Date.now() / 1000));
  const x = BigInt(v);
  return x >= now + TX_DEADLINE_SEC - 600n && x <= now + TX_DEADLINE_SEC + 600n;
});

/**
 * The whole `eth_signTypedData_v4` request for one deposit's `Reserve`
 * commitment, in the holder's vault's domain. `vault()` is the holder's
 * vault read by the drive (null while unknown: the step matches nothing).
 */
export function expectedReserveTypedData({ chainId, vault, signer, asset, loanId, borrowingId, amount, deadline = SEND_DEADLINE }) {
  const v = vault();
  const target = targetOf(borrowingId, loanId);
  if (v == null || target == null) return null;
  return {
    signer,
    typedData: {
      domain: { name: 'Vaipakam Vault', version: '1', chainId, verifyingContract: v },
      types: {
        EIP712Domain: optional([
          { name: 'name', type: 'string' },
          { name: 'version', type: 'string' },
          { name: 'chainId', type: 'uint256' },
          { name: 'verifyingContract', type: 'address' },
        ]),
        ...RESERVE_TYPES,
      },
      primaryType: 'Reserve',
      message: {
        nonce: is('a fresh random nonce above zero', (x) => BigInt(x) > 0n),
        deadline,
        setAsideAsset: asset,
        setAsideTokenId: 0n,
        setAsideAmount: amount,
        ...target,
        reserveKind: 0,
      },
    },
  };
}

/** src/lib/offerSchema.ts MAX_INTEREST_BPS — the lender's open upper bound. */
export const MAX_INTEREST_BPS = 10_000;

/** The setter call the app sends for one side's limits (`capsArgs`); null for
 *  the borrower's while the loan's borrowing is unread. `maxExtensionFee`, on
 *  the borrower's side, is `quoteExtensionFee`'s fee for that end. */
export function expectedCapsCall({ side, loanId, borrowingId, rateBps, latestEnd, maxExtensionFee }) {
  if (side !== 'borrower' && side !== 'lender') throw new Error(`not a side: ${side}`);
  const target = side === 'borrower' ? targetOf(borrowingId, loanId) : { loanId: BigInt(loanId) };
  if (target == null) return null;
  return {
    functionName: side === 'borrower' ? 'setAutoExtendBorrowerCaps' : 'setAutoExtendLenderCaps',
    args: {
      ...target,
      enabled: true,
      minRateBps: side === 'borrower' ? 0 : rateBps,
      maxRateBps: side === 'borrower' ? rateBps : MAX_INTEREST_BPS,
      maxNewExpiry: BigInt(latestEnd),
      ...(side === 'borrower' ? { maxExtensionFee } : {}),
    },
  };
}

/** The caps a getter must return after that call, from `setter`. */
export function capsMismatches({ side, rateBps, latestEnd, maxExtensionFee, setter }, caps) {
  const want = {
    enabled: true,
    minRateBps: side === 'borrower' ? 0 : rateBps,
    maxRateBps: side === 'borrower' ? rateBps : MAX_INTEREST_BPS,
    maxNewExpiry: BigInt(latestEnd),
    ...(side === 'borrower' ? { maxExtensionFee } : {}),
    setter: String(setter).toLowerCase(),
  };
  const got = {
    enabled: caps?.enabled,
    minRateBps: Number(caps?.minRateBps),
    maxRateBps: Number(caps?.maxRateBps),
    maxNewExpiry: BigInt(caps?.maxNewExpiry ?? -1),
    maxExtensionFee: BigInt(caps?.maxExtensionFee ?? -1),
    setter: String(caps?.setter).toLowerCase(),
  };
  return Object.keys(want)
    .filter((k) => got[k] !== want[k])
    .map((k) => `${k} ${String(got[k])} (want ${String(want[k])})`);
}

/**
 * One reserve deposit's steps: the optional approval pair, the `Reserve`
 * commitment's signature, then the deposit carrying it. `suffix` keeps a
 * second deposit's ids distinct from the first's. `vault()` is the holder's
 * vault; `signed(id)` the consumed sign step's record (null until signed).
 */
export function fundSteps({ suffix = '', borrower, diamond, asset, loanId, borrowingId, amount, chainId, vault, signed, deadline }) {
  const tx = (to, call) => expectedTx({ from: borrower, to, call, chainId });
  const why = 'the reserve deposit';
  return [
    {
      id: `b-approve-reset${suffix}`,
      role: 'borrower',
      kind: 'tx',
      optional: true,
      requires: `b-approve-set${suffix}`,
      purpose: `approve(Diamond, 0) on ${why} — reset of a leftover allowance`,
      expected: tx(asset, expectedApproveCall({ spender: diamond, why, reset: true })),
    },
    {
      id: `b-approve-set${suffix}`,
      role: 'borrower',
      kind: 'tx',
      optional: true,
      purpose: `approve(Diamond, exactly ${amount}) on ${why}`,
      expected: tx(asset, { functionName: 'approve', args: { spender: diamond, amount: approvalBetween(amount, amount, why) } }),
    },
    {
      id: `b-reserve-sign${suffix}`,
      role: 'borrower',
      kind: 'typed',
      purpose: `sign the Reserve commitment for ${amount} on loan ${loanId} in the borrower's vault domain`,
      expected: () => expectedReserveTypedData({ chainId, vault, signer: borrower, asset, loanId, borrowingId, amount, deadline }),
    },
    {
      id: `b-fund${suffix}`,
      role: 'borrower',
      kind: 'tx',
      purpose: `fundBorrowingReserve(<the loan's borrowing>, 0, ${amount}) with exactly the signed commitment`,
      expected: () => {
        const proof = proofFromSigned(signed(`b-reserve-sign${suffix}`));
        const target = targetOf(borrowingId, loanId);
        if (proof == null || target == null) return null;
        return tx(diamond, {
          functionName: 'fundBorrowingReserve',
          args: { ...target, kind: 0, amount, proof },
        });
      },
    },
  ];
}

/** The borrowing a withdrawal must name, from the drive's getter: none until
 *  one is known, which refuses every withdrawal. */
function borrowingMatcher(borrowingId) {
  return is('the borrowing the deposit funded', (v) => {
    const want = borrowingId();
    return want != null && BigInt(want) > 0n && BigInt(v) === BigInt(want);
  });
}

/** The withdrawal of the whole reserve, as the app sends it. */
export function withdrawStep({ suffix = '', borrower, diamond, borrowingId, amount, chainId, where }) {
  return {
    id: `b-withdraw${suffix}`,
    role: 'borrower',
    kind: 'tx',
    purpose: `withdrawBorrowingReserve(borrower, <the loan's borrowing>, 0, ${amount}) from ${where}`,
    expected: expectedTx({
      from: borrower,
      to: diamond,
      call: {
        functionName: 'withdrawBorrowingReserve',
        args: { account: borrower, borrowingId: borrowingMatcher(borrowingId), kind: 0, amount },
      },
      chainId,
    }),
  };
}

/** The drive's whole plan, in order. */
export function autoExtendPlanSteps({
  borrower,
  lender,
  diamond,
  asset,
  loanId,
  borrowingId,
  amount,
  chainId,
  borrowerCaps,
  lenderCaps,
  vault,
  signed,
  deadline,
}) {
  const capsStep = (side, who, caps) => ({
    id: side === 'borrower' ? 'b-caps' : 'l-caps',
    role: side,
    kind: 'tx',
    purpose: `${side === 'borrower' ? 'setAutoExtendBorrowerCaps' : 'setAutoExtendLenderCaps'}(${loanId}, …) — the ${side}'s limits`,
    expected: () => {
      const call = expectedCapsCall({ side, loanId, borrowingId, ...caps });
      return call && expectedTx({ from: who, to: diamond, call, chainId });
    },
  });
  const common = { borrower, diamond, loanId, borrowingId, amount, chainId, vault, signed, deadline };
  return [
    capsStep('borrower', borrower, borrowerCaps),
    capsStep('lender', lender, lenderCaps),
    ...fundSteps({ ...common, asset }),
    withdrawStep({ ...common, where: 'the loan page' }),
    ...fundSteps({ ...common, asset, suffix: '-2' }),
    withdrawStep({ ...common, suffix: '-2', where: 'Claims' }),
  ];
}

// ── The app's formatting, mirrored ───────────────────────────────────────

/** src/lib/format.ts formatBpsAsPercent. */
export function formatBpsAsPercent(bps) {
  return `${Number((Number(bps) / 100).toFixed(2))}%`;
}

/** src/lib/format.ts formatTokenAmount (maxFraction 4). */
export function formatTokenAmount(raw, decimals) {
  const asString = formatUnits(BigInt(raw), decimals);
  const num = Number(asString);
  if (!Number.isFinite(num)) return asString;
  if (num !== 0 && Math.abs(num) < 1) return num.toLocaleString('en-US', { maximumSignificantDigits: 4 });
  return num.toLocaleString('en-US', { maximumFractionDigits: 4 });
}

/** src/lib/format.ts formatTokenAmountExact. */
export function formatTokenAmountExact(raw, decimals) {
  const value = BigInt(raw);
  if (value < 0n) return `-${formatTokenAmountExact(-value, decimals)}`;
  const [int, frac = ''] = formatUnits(value, decimals).split('.');
  const intText = BigInt(int).toLocaleString('en-US');
  return frac ? `${intText}.${frac}` : intText;
}

/** Fill an i18next `{{name}}` template. A placeholder with no value throws,
 *  so a renamed key cannot quietly compare against a half-filled line. */
export function fill(template, values = {}) {
  if (typeof template !== 'string') throw new Error(`not a template: ${JSON.stringify(template)}`);
  return template.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (_, k) => {
    if (!(k in values)) throw new Error(`template value "${k}" missing for: ${template}`);
    return String(values[k]);
  });
}

/** Whitespace-collapsed text, as the page's innerText is compared. */
export const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/**
 * The reserve panel's figure lines, each against the template it is built
 * from. `bounds` maps a figure to the chain's value at the two reads that
 * bracket the page's own read, `[first, last]`. The page read falls between
 * them, and every figure only grows over time (an accruing charge) or holds
 * still, so a line passes when its amount, as the page rounds it, lies
 * between those two values rounded the same way. That holds wherever the
 * page's read landed in the bracket, not only at its two ends.
 *
 * A figure whose bound is `null` must not be listed at all: the panel names
 * the charge of an extension "now" only while the window is open.
 * Returns what does not hold, one entry per figure.
 */
export function reserveFigureMismatches(lines, templates, bounds, decimals, symbol) {
  const text = lines.map(squash);
  const out = [];
  for (const key of ['reserved', 'otherFree', 'chargeNow', 'chargeAtEnd']) {
    const [head, tail] = squash(templates[key]).split('{{amount}}');
    const line = text.find((t) => t.startsWith(head) && t.endsWith(`${symbol}${tail ?? ''}`));
    if (bounds[key] === null) {
      if (line !== undefined) out.push(`${key}: must not be listed now; the panel lists ${JSON.stringify(line)}`);
      continue;
    }
    const shownNum = (v) => Number(formatTokenAmount(v, decimals).replace(/,/g, ''));
    const [a, b] = bounds[key].map(shownNum);
    const [lo, hi] = a <= b ? [a, b] : [b, a];
    const want = `${fill(templates[key], { amount: `${formatTokenAmount(bounds[key][0], decimals)} ${symbol}` })} … ${formatTokenAmount(bounds[key][1], decimals)}`;
    if (line === undefined) {
      out.push(`${key}: want ${JSON.stringify(want)}; the panel lists ${JSON.stringify(text)}`);
      continue;
    }
    const amount = line.slice(head.length, line.length - `${symbol}${tail ?? ''}`.length).trim();
    const n = /^[0-9][0-9,]*(\.[0-9]+)?$/.test(amount) ? Number(amount.replace(/,/g, '')) : NaN;
    if (!(n >= lo && n <= hi)) out.push(`${key}: want ${JSON.stringify(want)}; the panel lists ${JSON.stringify(line)}`);
  }
  return out;
}

/** An indexer row's arguments, parsed when served as a JSON string. */
function argsOf(e) {
  if (typeof e?.args !== 'string') return e?.args ?? {};
  try {
    return JSON.parse(e.args);
  } catch {
    return {};
  }
}

/**
 * The one indexer row a deposit must produce: kind BorrowingReserveFunded,
 * this borrowing, filed under the depositor, from the deposit's own
 * transaction.
 */
export function fundedRowFor(events, { borrowingId, txHash, holder }) {
  return (Array.isArray(events) ? events : []).find(
    (e) =>
      e?.kind === 'BorrowingReserveFunded' &&
      String(argsOf(e).borrowingId) === String(borrowingId) &&
      String(e.txHash).toLowerCase() === String(txHash).toLowerCase() &&
      String(e.actor ?? '').toLowerCase() === String(holder).toLowerCase(),
  ) ?? null;
}
