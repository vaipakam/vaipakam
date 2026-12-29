/**
 * `previewAsCloseOut`, answered from a fake's own per-view answers: each ask is
 * put to `read` under the name of the view it stands for, and encoded as the
 * chain would. A read that throws a revert is that ask's refusal; one that
 * throws anything else fails the whole call, as an RPC failure does.
 */
import {
  BaseError,
  decodeFunctionData,
  encodeAbiParameters,
  encodeErrorResult,
  encodeFunctionResult,
  toFunctionSelector,
  type AbiFunction,
  type AbiParameter,
  type Hex,
} from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { CLOSE_OUT_ASK, CLOSE_OUT_VIEWS, type CloseOutAskName, type CloseOutView, type RawCloseOutAnswer } from '@vaipakam/lib/closeOutPreview';

type AbiItem = { type: string; name?: string; inputs?: readonly AbiParameter[] };
const ABI = DIAMOND_ABI_VIEM as unknown as readonly AbiItem[];
const NAMES = Object.keys(CLOSE_OUT_ASK) as CloseOutAskName[];

// `calculateLTV` has a second form, for a pair of assets: the read asks the loan's.
const byId = (x: AbiItem): boolean => x.name === 'previewAsCloseOut' || x.inputs?.[0]?.type === 'uint256';
const FUNCTIONS = new Map(ABI.filter((x) => x.type === 'function' && byId(x)).map((x) => [x.name!, x as unknown as AbiFunction]));
const viewItem = (name: string): AbiFunction => FUNCTIONS.get(name)!;
const SELECTORS = new Map(Object.values(CLOSE_OUT_VIEWS).flat().map((v) => [v, toFunctionSelector(viewItem(v))]));
export const PREVIEW_AS_CLOSE_OUT = viewItem('previewAsCloseOut');
export const PREVIEW_AS_CLOSE_OUT_SELECTOR = toFunctionSelector(PREVIEW_AS_CLOSE_OUT).toLowerCase();

/** `value` with every field the fake left out set to zero. */
function filled(p: AbiParameter, value: unknown): unknown {
  if (p.type === 'tuple') {
    const parts = (p as { components: readonly AbiParameter[] }).components;
    const given = (value ?? {}) as Record<string, unknown>;
    return Object.fromEntries(parts.map((c) => [c.name!, filled(c, given[c.name!])]));
  }
  if (p.type.endsWith('[]')) return ((value as unknown[]) ?? []).map((v) => filled({ ...p, type: p.type.slice(0, -2) } as AbiParameter, v));
  if (value !== undefined) return value;
  if (p.type === 'bool') return false;
  if (p.type === 'address') return `0x${'0'.repeat(40)}`;
  if (p.type === 'string') return '';
  if (p.type === 'bytes') return '0x';
  if (p.type.startsWith('bytes')) return `0x${'0'.repeat(2 * Number(p.type.slice(5)))}`;
  return Number(p.type.replace(/\D/g, '')) <= 48 ? 0 : 0n;
}

/** What `view` returns for `value`, encoded. Several outputs take an array. */
export function encodeViewAnswer(view: CloseOutView, value: unknown): Hex {
  const { outputs } = viewItem(view);
  const values = outputs.length === 1 ? [value] : (value as unknown[]);
  return encodeAbiParameters(outputs, outputs.map((o, i) => filled(o, values[i])) as never);
}

/** The revert `err` carries, or null when it is no revert. A plain error reading
 *  `execution reverted: <Name>` stands for that error of the Diamond. */
function revertData(err: unknown): Hex | null {
  let data: unknown;
  if (err instanceof BaseError) err.walk((e) => ((data ??= (e as { raw?: unknown }).raw), false));
  data ??= (err as { data?: unknown } | null)?.data;
  if (typeof data === 'string' && data.startsWith('0x')) return data as Hex;
  const name = /^execution reverted: (\w+)/.exec(String((err as Error | null)?.message))?.[1];
  const item = name === undefined ? undefined : ABI.find((x) => x.type === 'error' && x.name === name);
  if (!item) return null;
  return encodeErrorResult({ abi: [item], errorName: name, args: (item.inputs ?? []).map((i) => filled(i, undefined)) } as never);
}

type Ask = { id: bigint; kind: number };
/** A fake's answer of one view; `view` overrides the one it was asked under,
 *  the way a basket answers with its own. */
export type ViewRead = (req: { functionName: CloseOutView; args: readonly unknown[]; blockNumber?: bigint }) => unknown;
/** A fake's answer given by another view than the kind's first; an Error as
 *  its value is that view's refusal. */
export class AnsweredBy {
  constructor(readonly view: CloseOutView, readonly value: unknown) {}
}

export async function answerAsks(asks: readonly Ask[], read: ViewRead, blockNumber?: bigint): Promise<RawCloseOutAnswer[]> {
  const out: RawCloseOutAnswer[] = [];
  for (const ask of asks) {
    let view: CloseOutView = CLOSE_OUT_VIEWS[NAMES.find((n) => CLOSE_OUT_ASK[n] === ask.kind)!][0];
    const kindArg = { 2: 1, 3: 2, 4: 3 }[ask.kind];
    let ok = true;
    let data: Hex;
    try {
      // eslint-disable-next-line no-await-in-loop
      let value = await read({ functionName: view, args: kindArg === undefined ? [ask.id] : [ask.id, kindArg], blockNumber });
      if (value instanceof AnsweredBy) [view, value] = [value.view, value.value];
      if (value instanceof Error) throw value;
      data = encodeViewAnswer(view, value);
    } catch (err) {
      const reason = revertData(err);
      if (reason === null) throw err;
      ok = false;
      data = reason;
    }
    out.push({ ok, view_: SELECTORS.get(view)!, data });
  }
  return out;
}

/** A fake client's `simulateContract`: the close-out read from `read`, every
 *  other call from `other`. */
export function withCloseOutReads<R>(read: ViewRead, other?: (req: never) => Promise<R>) {
  return async (req: { functionName: string; args: readonly unknown[]; blockNumber?: bigint }): Promise<R | { result: RawCloseOutAnswer[] }> => {
    if (req.functionName === 'previewAsCloseOut') return { result: await answerAsks(req.args[0] as Ask[], read, req.blockNumber) };
    if (!other) throw new Error(`unexpected simulation ${req.functionName}`);
    return other(req as never);
  };
}

/** The loan ids and kinds an encoded call asks about. */
export const asksIn = (data: Hex): readonly Ask[] => decodeFunctionData({ abi: [PREVIEW_AS_CLOSE_OUT], data }).args![0] as readonly Ask[];

/** The encoded result of an `eth_call` of `previewAsCloseOut`. */
export const encodeAnswers = (answers: readonly RawCloseOutAnswer[]): Hex =>
  encodeFunctionResult({ abi: [PREVIEW_AS_CLOSE_OUT], functionName: 'previewAsCloseOut', result: answers } as never);
