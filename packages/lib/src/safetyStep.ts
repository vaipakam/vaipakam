/**
 * Signed safety steps (#4201): the one statement of the typed messages signed
 * so that someone else may pay the network fee. A position holder signs a
 * repayment, a collateral top-up or a claim into the holder's own vault: the
 * platform's relayer carries these three. An account's signer signs a
 * co-signature or a cancel of a waiting payout: any wallet of theirs may send
 * those, and the platform's relayer does not carry them.
 *
 * Design: `docs/DesignsAndPlans/SignedSafetyStepDesign.md` §3.2–§3.3. The
 * contract host is `SafetyStepFacet` / `LibSafetyStep`; this module is what
 * every off-chain reader uses so the app (which asks the wallet to sign), the
 * agent (which admits a message to the relayer's queue) and the relayer
 * (which re-checks every queued row before it sends) compute one digest.
 *
 * Three things this module decides, and nothing else:
 *   - the domain (`Vaipakam SafetyStep`, version `1`, the network id and the
 *     Diamond), separate from the signed-offer domain so a wallet shows what
 *     kind of message it is and no safety message reads as an offer;
 *   - the message types, field for field in the order the type strings
 *     fix (the order is load-bearing: it fixes the type hash);
 *   - the wire form: how a message travels as JSON (amounts and ids as
 *     decimal strings, addresses lower-case), and the parse that refuses any
 *     other shape.
 *
 * What it does NOT decide: whether the signer's key or contract wallet
 * accepts the digest (a read call for a contract wallet), whether the nonce
 * is unused, or whether the step would run. Those are chain reads, made by
 * the agent before the queue write and again by the relayer before a send.
 *
 * Plain values only; no chain access. Tests pin the type strings here to the
 * design's text, and, once the facet is built, to its `hashSafety*` reads.
 */
import { getAddress, hashTypedData, isAddress, type Address, type Hex, type TypedDataDomain } from 'viem';

export const SAFETY_STEP_DOMAIN_NAME = 'Vaipakam SafetyStep';
export const SAFETY_STEP_DOMAIN_VERSION = '1';

/** The three steps the queue carries, by their name on the wire. */
export const SAFETY_STEP_KINDS = ['repay', 'addCollateral', 'claim'] as const;
export type SafetyStepKind = (typeof SAFETY_STEP_KINDS)[number];

/** The two payout steps, which the queue does not carry. */
export const SAFETY_PAYOUT_STEP_KINDS = ['cosignPayout', 'cancelPayout'] as const;
export type SafetyPayoutStepKind = (typeof SAFETY_PAYOUT_STEP_KINDS)[number];

/** The EIP-712 primary type of each step. */
export const SAFETY_STEP_PRIMARY_TYPE = {
  repay: 'SafetyRepay',
  addCollateral: 'SafetyAddCollateral',
  claim: 'SafetyClaim',
  cosignPayout: 'SafetyCosignPayout',
  cancelPayout: 'SafetyCancelPayout',
} as const satisfies Record<SafetyStepKind | SafetyPayoutStepKind, string>;

/** The fields of each message, in type-string order. */
export const SAFETY_STEP_TYPES = {
  SafetyRepay: [
    { name: 'signer', type: 'address' },
    { name: 'loanId', type: 'uint256' },
    { name: 'asset', type: 'address' },
    { name: 'principalAmount', type: 'uint256' },
    { name: 'maxTotal', type: 'uint256' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
  SafetyAddCollateral: [
    { name: 'signer', type: 'address' },
    { name: 'loanId', type: 'uint256' },
    { name: 'asset', type: 'address' },
    { name: 'amount', type: 'uint256' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
  SafetyClaim: [
    { name: 'signer', type: 'address' },
    { name: 'loanId', type: 'uint256' },
    { name: 'side', type: 'uint8' },
    { name: 'transferCount', type: 'uint256' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
  SafetyCosignPayout: [
    { name: 'signer', type: 'address' },
    { name: 'account', type: 'address' },
    { name: 'payoutId', type: 'uint256' },
    { name: 'kind', type: 'uint8' },
    { name: 'asset', type: 'address' },
    { name: 'tokenId', type: 'uint256' },
    { name: 'maxAmount', type: 'uint256' },
    { name: 'recipient', type: 'address' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
  SafetyCancelPayout: [
    { name: 'signer', type: 'address' },
    { name: 'account', type: 'address' },
    { name: 'payoutId', type: 'uint256' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
} as const;

/** The type string of a step's message, as the facet hashes it. */
export function safetyStepTypeString(kind: SafetyStepKind | SafetyPayoutStepKind): string {
  const primary = SAFETY_STEP_PRIMARY_TYPE[kind];
  return `${primary}(${SAFETY_STEP_TYPES[primary].map((f) => `${f.type} ${f.name}`).join(',')})`;
}

/** The claim side: the lender position or the borrower position. */
export const SAFETY_CLAIM_SIDE = { Lender: 0, Borrower: 1 } as const;

interface Common {
  signer: Address;
  loanId: bigint;
  nonce: bigint;
  deadline: bigint;
}
export interface SafetyRepay extends Common {
  /** Zero repays the loan in full; otherwise the principal of a part repayment. */
  asset: Address;
  principalAmount: bigint;
  /** The most the step may take from the signer's vault in all. */
  maxTotal: bigint;
}
export interface SafetyAddCollateral extends Common {
  asset: Address;
  /** Exact. */
  amount: bigint;
}
export interface SafetyClaim extends Common {
  side: 0 | 1;
  /** How often the position had moved when the message was signed: one more
   *  transfer ends the message. */
  transferCount: bigint;
}

/** Co-sign one waiting payout as stated here: a signer sees only this. */
export interface SafetyCosignPayout {
  signer: Address;
  /** Whose payout it is. */
  account: Address;
  payoutId: bigint;
  /** 0 an ERC-20, 1 an ERC-721, 2 an ERC-1155. */
  kind: 0 | 1 | 2;
  asset: Address;
  tokenId: bigint;
  /** The most that may still be waiting when it runs. */
  maxAmount: bigint;
  recipient: Address;
  nonce: bigint;
  deadline: bigint;
}
/** Cancel one waiting payout. */
export interface SafetyCancelPayout {
  signer: Address;
  account: Address;
  payoutId: bigint;
  nonce: bigint;
  deadline: bigint;
}

/** One payout step to sign: which network and Diamond, and the message. */
export type SafetyPayoutStep =
  | { kind: 'cosignPayout'; chainId: number; diamond: Address; message: SafetyCosignPayout }
  | { kind: 'cancelPayout'; chainId: number; diamond: Address; message: SafetyCancelPayout };

/** One signed step: which network and Diamond it is for, the message and the
 *  signature over its digest. */
export type SafetyStep =
  | { kind: 'repay'; chainId: number; diamond: Address; message: SafetyRepay; signature: Hex }
  | { kind: 'addCollateral'; chainId: number; diamond: Address; message: SafetyAddCollateral; signature: Hex }
  | { kind: 'claim'; chainId: number; diamond: Address; message: SafetyClaim; signature: Hex };

/** The domain: computed per network and Diamond, never cached. */
export function safetyStepDomain(chainId: number, diamond: Address): TypedDataDomain {
  return { name: SAFETY_STEP_DOMAIN_NAME, version: SAFETY_STEP_DOMAIN_VERSION, chainId, verifyingContract: diamond };
}

/** The typed data a wallet signs for `step` (also what a contract wallet is
 *  asked about). */
export function safetyStepTypedData(step: Omit<SafetyStep, 'signature'> | SafetyPayoutStep) {
  const primaryType = SAFETY_STEP_PRIMARY_TYPE[step.kind];
  return {
    domain: safetyStepDomain(step.chainId, step.diamond),
    types: { [primaryType]: SAFETY_STEP_TYPES[primaryType] } as Record<string, readonly { name: string; type: string }[]>,
    primaryType,
    message: step.message as unknown as Record<string, unknown>,
  };
}

/** The digest the signer signs. */
export function safetyStepDigest(step: Omit<SafetyStep, 'signature'> | SafetyPayoutStep): Hex {
  return hashTypedData(safetyStepTypedData(step) as never);
}

/** The largest signature the wire accepts (a contract wallet's may be long).
 *  The empty signature `0x` is a valid shape: a Safe that approved the digest
 *  on-chain answers a signing request with it, and only the account's own
 *  check can decide it. */
export const MAX_SAFETY_SIGNATURE_BYTES = 4096;

const UINT256_MAX = (1n << 256n) - 1n;
const DECIMAL = /^(0|[1-9][0-9]{0,77})$/;
const HEX_BYTES = /^0x(?:[0-9a-fA-F]{2})*$/;

/** Why a wire message was refused: the field and what was wrong with it. */
export interface SafetyStepShapeRefusal {
  field: string;
  problem: string;
}

/**
 * Read one wire message. The wire form is
 * `{ kind, chainId, diamond, message: { ...fields as decimal strings or addresses }, signature }`.
 * Every field the type names must be present and nothing else may be: a
 * field the wallet never showed must not ride along. Returns the step, or the
 * first field that is wrong. A payout step is refused by its name.
 */
export function parseSafetyStep(raw: unknown): { step: SafetyStep } | { refused: SafetyStepShapeRefusal } {
  const no = (field: string, problem: string) => ({ refused: { field, problem } });
  if (!isRecord(raw)) return no('body', 'is not an object');
  const extra = Object.keys(raw).filter((k) => !['kind', 'chainId', 'diamond', 'message', 'signature'].includes(k));
  if (extra.length > 0) return no(extra[0], 'is not a field of a safety step');
  const kind = raw.kind;
  if (typeof kind === 'string' && (SAFETY_PAYOUT_STEP_KINDS as readonly string[]).includes(kind)) {
    return no('kind', `${kind} is not carried by the platform's relayer: send it from any wallet`);
  }
  if (typeof kind !== 'string' || !(SAFETY_STEP_KINDS as readonly string[]).includes(kind)) {
    return no('kind', `must be one of ${SAFETY_STEP_KINDS.join(', ')}`);
  }
  const chainId = raw.chainId;
  if (typeof chainId !== 'number' || !Number.isSafeInteger(chainId) || chainId <= 0) return no('chainId', 'must be a positive whole number');
  const diamond = address(raw.diamond);
  if (diamond === null) return no('diamond', 'must be an address');
  const signature = raw.signature;
  if (typeof signature !== 'string' || !HEX_BYTES.test(signature)) return no('signature', 'must be hex bytes');
  if ((signature.length - 2) / 2 > MAX_SAFETY_SIGNATURE_BYTES) return no('signature', `is longer than ${MAX_SAFETY_SIGNATURE_BYTES} bytes`);
  const m = raw.message;
  if (!isRecord(m)) return no('message', 'is not an object');
  const fields = SAFETY_STEP_TYPES[SAFETY_STEP_PRIMARY_TYPE[kind as SafetyStepKind]];
  const names = fields.map((f) => f.name as string);
  const unknown = Object.keys(m).filter((k) => !names.includes(k));
  if (unknown.length > 0) return no(`message.${unknown[0]}`, `is not a field of ${SAFETY_STEP_PRIMARY_TYPE[kind as SafetyStepKind]}`);
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    const v = m[f.name];
    if (v === undefined) return no(`message.${f.name}`, 'is missing');
    if (f.type === 'address') {
      const a = address(v);
      if (a === null) return no(`message.${f.name}`, 'must be an address');
      out[f.name] = a;
    } else if (f.type === 'uint8') {
      if (v !== 0 && v !== 1) return no(`message.${f.name}`, 'must be 0 (lender) or 1 (borrower)');
      out[f.name] = v;
    } else {
      if (typeof v !== 'string' || !DECIMAL.test(v)) return no(`message.${f.name}`, 'must be a whole number written in decimal, as a string');
      const n = BigInt(v);
      if (n > UINT256_MAX) return no(`message.${f.name}`, 'is larger than a uint256');
      out[f.name] = n;
    }
  }
  return {
    step: { kind, chainId, diamond, message: out, signature: signature.toLowerCase() as Hex } as unknown as SafetyStep,
  };
}

/** The wire form of `step`: the one serialization the queue stores and the
 *  relayer reads back. `parseSafetyStep(JSON.parse(safetyStepWire(s)))`
 *  returns `s`. */
export function safetyStepWire(step: SafetyStep): string {
  const fields = SAFETY_STEP_TYPES[SAFETY_STEP_PRIMARY_TYPE[step.kind]];
  const msg = step.message as unknown as Record<string, unknown>;
  const message = Object.fromEntries(
    fields.map((f) => {
      const v = msg[f.name];
      return [f.name, typeof v === 'bigint' ? v.toString() : typeof v === 'string' ? v.toLowerCase() : v];
    }),
  );
  return JSON.stringify({ kind: step.kind, chainId: step.chainId, diamond: step.diamond.toLowerCase(), message, signature: step.signature });
}

/** The position a step needs the signer to hold: the borrower position for a
 *  repayment or a top-up, the named side for a claim. */
export function safetyStepSide(step: SafetyStep): 0 | 1 {
  return step.kind === 'claim' ? step.message.side : SAFETY_CLAIM_SIDE.Borrower;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function address(v: unknown): Address | null {
  if (typeof v !== 'string' || !isAddress(v, { strict: false })) return null;
  return getAddress(v);
}
