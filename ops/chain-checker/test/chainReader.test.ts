import { describe, expect, it } from 'vitest';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { encodeAbiParameters, type AbiFunction, type AbiParameter } from 'viem';
import { chainReader } from '../src/chainReader';
import { compareLoans } from '../src/compare';
import { statedText, type Rpc } from '@vaipakam/lib/nodeRpc';
import { chainLoan, DIAMOND, indexLoan, POSITION_NFT } from './model';

const C = 84532;

/** The value a storage read of an empty slot decodes to, for any ABI type. */
function zero(p: AbiParameter): unknown {
  if (/\[\]$/.test(p.type)) return [];
  const fixed = /^(.*)\[(\d+)\]$/.exec(p.type);
  if (fixed) return Array.from({ length: Number(fixed[2]) }, () => zero({ ...p, type: fixed[1]! } as AbiParameter));
  if ('components' in p) return Object.fromEntries(p.components.map((x) => [x.name, zero(x)]));
  if (p.type === 'address') return `0x${'0'.repeat(40)}`;
  if (p.type === 'bool') return false;
  if (p.type === 'string') return '';
  if (p.type === 'bytes') return '0x';
  const bytes = /^bytes(\d+)$/.exec(p.type);
  if (bytes) return `0x${'00'.repeat(Number(bytes[1]))}`;
  return Number(/\d+$/.exec(p.type)?.[0] ?? 256) <= 48 ? 0 : 0n;
}

const outputs = (DIAMOND_ABI_VIEM as readonly AbiFunction[]).find((x) => x.type === 'function' && x.name === 'getLoanDetails')!.outputs;

/** The real reader over a node that answers `getLoanDetails` with this record. */
function readerAnswering(over: Record<string, unknown>) {
  const data = encodeAbiParameters(outputs, [{ ...(zero(outputs[0]!) as object), ...over }]);
  const rpc = { call: async () => data } as unknown as Rpc;
  return chainReader(rpc, { diamond: DIAMOND, positionNft: POSITION_NFT });
}

describe('one loan read from the chain', () => {
  it('reads the all-zero record of a loan that does not exist as no loan, so the index row is reported as not on the chain', async () => {
    const loan = await readerAnswering({}).loan(1n, 42n);
    expect(loan).toBeNull();
    const f = compareLoans({ chainId: C, chainOpen: [], indexActive: [indexLoan(chainLoan(42))], indexById: new Map(), chainById: new Map([[42, loan]]), chainListedNoRecord: [] });
    expect(f.map((x) => x.key)).toEqual([`loan:${C}:42:not-on-chain`]);
  });

  it('keeps an Active loan missing from the active list apart from a loan that does not exist', async () => {
    const loan = await readerAnswering({ id: 42n, principal: 7n }).loan(1n, 42n);
    expect(loan).toMatchObject({ id: 42n, status: 0, principal: 7n });
    const f = compareLoans({ chainId: C, chainOpen: [], indexActive: [indexLoan(chainLoan(42))], indexById: new Map(), chainById: new Map([[42, loan]]), chainListedNoRecord: [] });
    expect(f.map((x) => x.key)).toEqual([`loan:${C}:42:not-listed`]);
  });

  it('takes nothing but numbers and hex from the node', async () => {
    const mark = 'MARKER-7f3a';
    const reader = (answer: unknown) => chainReader({ call: async () => answer } as unknown as Rpc, { diamond: DIAMOND, positionNft: POSITION_NFT });
    const said = async (p: Promise<unknown>) => statedText(await p.catch((e: unknown) => e));
    expect(await said(reader({ number: mark, timestamp: '0x1' }).latest())).toBe('eth_getBlockByNumber: the answer is not in the expected form');
    expect(await said(reader({ timestamp: mark }).blockTimestamp(1n))).toBe('eth_getBlockByNumber: the answer is not in the expected form');
    expect(await said(reader({ logs: [{ address: mark, topics: [], data: '0x', blockNumber: '0x1', logIndex: '0x3' }] }).receiptLog('0xaa', 3))).toBe('eth_getTransactionReceipt: the answer is not in the expected form');
    expect(await said(reader(mark).activeLoanIds(1n))).toMatch(/^getActiveLoansCount: the answer does not decode/);
  });

  it('refuses an answer for another loan', async () => {
    await expect(readerAnswering({ id: 41n }).loan(1n, 42n)).rejects.toThrow('getLoanDetails: asked for loan 42, answered with loan 41');
  });
});
