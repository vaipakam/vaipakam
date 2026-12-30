/**
 * The auto-pause watcher's check of collateral sold to a buyer: the pairing of
 * a payment with the collateral it bought, what is said, and the block scan.
 */
import { describe, expect, it } from 'vitest';
import { parseAbiItem, type AbiEvent, type Address, type Hex } from 'viem';
import { BUYER_PAYMENT, readBuyerMovements } from '../host/autoPauseChain';
import { buyerLines, purchases, type BuyerCollateral, type BuyerMovement, type BuyerPayment } from '../src/autoPauseBuyers';
import { runAssetWatch } from '../src/autoPause';
import { adoptedHere, ASSET, DIAMOND, fakeChain, memMarks, memStore, settings, VAULT } from './helpers/autoPauseRun';

const LENT = '0x3333333333333333333333333333333333333333' as Address;
const OTHER = '0x4444444444444444444444444444444444444444' as Address;
const BUYER = '0x5555555555555555555555555555555555555555' as Address;
const TX = `0x${'aa'.repeat(32)}` as Hex;
const TX2 = `0x${'bb'.repeat(32)}` as Hex;

const paid = (logIndex: number, over: Partial<BuyerPayment> = {}): BuyerPayment => ({ kind: 'payment', hash: TX, block: 101n, logIndex, loanId: 7n, asset: LENT, amount: 500n, payer: BUYER, ...over });
const left = (logIndex: number, over: Partial<BuyerCollateral> = {}): BuyerCollateral => ({ kind: 'collateral', hash: TX, block: 101n, logIndex, loanId: 7n, asset: ASSET, tokenId: 0n, amount: 90n, vault: VAULT, to: BUYER, ...over });

async function run(moves: BuyerMovement[] | null, marks = memMarks({ diamond: DIAMOND.toLowerCase(), 'buyer-scan': '100', 'buyer-scan-hash': '0x64' })) {
  const chain = fakeChain({ buyers: moves ?? [] });
  if (moves === null) chain.buyerMovements = async () => null;
  chain.next();
  const alerts: string[] = [];
  const logs: string[] = [];
  const deps = {
    chains: [chain], store: memStore(), marks, settings: settings(), armed: true, adopted: adoptedHere, holdLease: async () => true,
    alert: async (_c: number | null, _k: string, t: string) => void alerts.push(t), nowSec: () => 1_000, log: (l: string) => void logs.push(l),
  };
  await runAssetWatch(deps);
  return { chain, alerts, logs, marks, deps };
}

describe("a buyer's payment set beside the collateral it bought", () => {
  it('is silent for a payment followed by the collateral, and logs one line per asset', async () => {
    const { alerts, logs, marks } = await run([paid(3), left(5)]);
    expect(alerts).toEqual([]);
    expect(logs.join('\n')).toContain(`collateral ${ASSET}: 90 to buyers in 1 movement; received for the loans it came from: 500 of ${LENT}`);
    expect(marks.m.get('1|buyer-scan')).toBe('101');
  });

  it('alerts for collateral with no payment, once, and never pauses', async () => {
    const { chain, alerts } = await run([left(5)]);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatch(/^COLLATERAL WITHOUT PAYMENT on testnet: loan 7's collateral .* 90 of 0x1111.* to 0x5555.*No payment for the loan was recorded/);
    expect(chain.sent).toEqual([]);
  });

  it('alerts for collateral that left before its payment', async () => {
    const { alerts } = await run([left(3), paid(5)]);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatch(/recorded only after it: 500 of 0x3333/);
  });

  it('takes one payment for every asset of its loan, and never for another loan or another transaction', () => {
    const two = purchases([paid(1), left(2), left(3, { asset: OTHER, tokenId: 9n, amount: 1n })]);
    expect(two[0].unpaid).toEqual([]);
    expect(buyerLines(two).join('\n')).toContain('1 of token 9 to buyers');
    expect(purchases([paid(1, { loanId: 8n }), left(2)])[0].unpaid).toHaveLength(1);
    expect(purchases([paid(1, { hash: TX2 }), left(2)])[0].unpaid).toHaveLength(1);
    expect(purchases([paid(1)])).toEqual([]);
  });

  it('a payment of nothing pays for nothing', () => {
    expect(purchases([paid(1, { amount: 0n }), left(2)])[0].unpaid).toHaveLength(1);
  });

  it('names only the part that left unpaid', () => {
    const [p] = purchases([left(1), paid(2), left(3, { asset: OTHER })]);
    expect(p.unpaid.map((c) => c.asset)).toEqual([ASSET]);
  });
});

describe('the scan', () => {
  it('starts at the first run and says blocks it could not read, then reads them again', async () => {
    const marks = memMarks({ diamond: DIAMOND.toLowerCase() });
    const first = await run([left(5)], marks);
    expect(first.alerts).toEqual([]);
    expect(marks.m.get('1|buyer-scan')).toBe('101');

    const again = memMarks({ diamond: DIAMOND.toLowerCase(), 'buyer-scan': '100', 'buyer-scan-hash': '0x64' });
    const { chain, alerts, deps } = await run([], again);
    again.m.set('1|buyer-scan', '100');
    again.m.set('1|buyer-scan-hash', '0x64');
    const read = chain.buyerMovements;
    chain.buyerMovements = async () => { throw new Error('no answer'); };
    await runAssetWatch(deps);
    expect(alerts.at(-1)).toMatch(/buyers' payments and the collateral they bought from block 101 could not be read/);
    expect(again.m.get('1|buyer-scan')).toBe('100');
    chain.buyerMovements = read;
    await runAssetWatch(deps);
    expect(again.m.get('1|buyer-scan')).toBe('101');
  });

  it('is not judged where the contracts record no payment', async () => {
    const { alerts, logs } = await run(null);
    expect(alerts).toEqual([]);
    expect(logs.join('\n')).toMatch(/record no buyer's payment/);
  });
});

describe('the chain read', () => {
  const EVENT = [parseAbiItem('event BuyerPaymentReceived(uint256 indexed loanId, address indexed payer, address indexed asset, uint256 amount)')] as AbiEvent[];
  const outflow = (class_: number, over: object = {}) => ({ transactionHash: TX, blockNumber: 5n, logIndex: 2, eventName: 'VaultOutflow', args: { vault: VAULT, asset: ASSET, tokenId: 0n, amount: 91n, delivered: 90n, to: BUYER, class_, ref: 7n, ...over } });

  it('keeps payments and only the movements to a buyer, in bounded requests', async () => {
    const asked: [bigint, bigint][] = [];
    const client = {
      getLogs: async (a: { fromBlock: bigint; toBlock: bigint }) => {
        asked.push([a.fromBlock, a.toBlock]);
        return a.fromBlock === 1n
          ? [{ transactionHash: TX, blockNumber: 5n, logIndex: 1, eventName: 'BuyerPaymentReceived', args: { loanId: 7n, payer: BUYER, asset: LENT, amount: 500n } }, outflow(9), outflow(0)]
          : [];
      },
    };
    const moves = await readBuyerMovements(client, DIAMOND, 1n, 2_500n, EVENT);
    expect(asked).toEqual([[1n, 2_000n], [2_001n, 2_500n]]);
    expect(moves).toEqual([paid(1, { block: 5n }), left(2, { block: 5n })]);
  });

  it('refuses a movement it cannot read in full', async () => {
    const client = { getLogs: async () => [outflow(9, { ref: undefined })] };
    await expect(readBuyerMovements(client, DIAMOND, 1n, 2n, EVENT)).rejects.toThrow(/has no ref/);
  });

  it('reads nothing where the contracts carry no payment event, and the event as declared where they do', async () => {
    expect(await readBuyerMovements({ getLogs: async () => { throw new Error('asked'); } }, DIAMOND, 1n, 2n, [])).toBeNull();
    if (BUYER_PAYMENT.length === 0) return;
    const inputs = (BUYER_PAYMENT[0] as { inputs: { name: string; type: string }[] }).inputs.map((i) => `${i.type} ${i.name}`);
    expect(inputs).toEqual(['uint256 loanId', 'address payer', 'address asset', 'uint256 amount']);
  });
});
