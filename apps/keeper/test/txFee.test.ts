/**
 * #2760 item 3 / #2697 — the whole fee of a keeper transaction, and its value
 * through the chain's wrapped native token.
 */
import { describe, expect, it } from 'vitest';
import { createPublicClient, custom, encodeAbiParameters, toFunctionSelector, type Address } from 'viem';
import { baseSepolia } from 'viem/chains';
import {
  estimateTxFeeWei,
  estimateNonGasFeeWei,
  feeNumeraireValue,
  receiptNonGasFeeWei,
  gasPricingReadiness,
  txFeeConfigRefusal,
  txFeeModel,
  txFeeUnpricedReason,
  wrappedNativeToken,
} from '../src/txFee';
import { getDeployment } from '@vaipakam/contracts/deployments';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const DIAMOND = '0x0000000000000000000000000000000000000001' as Address;
const WETH_BASE_SEPOLIA = '0x4200000000000000000000000000000000000006';

const UNLISTED = 999_999;
const WBNB_TESTNET = '0xae13d989dac2f0debff460ac112a837c89baa7cd';

describe('wrappedNativeToken (#4855: from the deployment record)', () => {
  it('values ETH-gas chains through their WETH', () => {
    expect(wrappedNativeToken(84532)?.toLowerCase()).toBe(WETH_BASE_SEPOLIA);
  });
  it("values BNB Testnet gas through canonical WBNB, never the deployment's mock weth", () => {
    expect(wrappedNativeToken(97)?.toLowerCase()).toBe(WBNB_TESTNET);
    expect(wrappedNativeToken(97)?.toLowerCase()).not.toBe(getDeployment(97)?.weth?.toLowerCase());
  });
  it('has no figure for a chain with no record', () => {
    expect(wrappedNativeToken(UNLISTED)).toBeNull();
  });
});

describe('txFeeModel', () => {
  it('reads the fee model from the record, and knows none for an unlisted chain', () => {
    expect(txFeeModel(84532)).toBe('opStack');
    for (const id of [421614, 97]) expect(txFeeModel(id)).toBe('gasOnly');
    expect(txFeeModel(UNLISTED)).toBeNull();
  });
  it('names why a chain cannot be valued, by its public code', () => {
    expect(txFeeUnpricedReason(84532)).toBeNull();
    expect(txFeeUnpricedReason(97)).toBeNull();
    expect(txFeeConfigRefusal(UNLISTED)?.code).toBe('GAS_TOKEN_UNCONFIGURED');
    expect(txFeeUnpricedReason(UNLISTED)).toMatch(/^GAS_TOKEN_UNCONFIGURED: /);
  });
});

describe('the deployment record matches network-gas.json (#4855)', () => {
  it('carries every active network its entry, exactly', () => {
    const file = JSON.parse(
      readFileSync(fileURLToPath(new URL('../../../contracts/deployments/network-gas.json', import.meta.url)), 'utf8'),
    ) as { networks: Record<string, { wrappedNativeToken: string; feeModel: string }> };
    const bundle = JSON.parse(
      readFileSync(fileURLToPath(new URL('../../../packages/contracts/src/deployments.json', import.meta.url)), 'utf8'),
    ) as Record<string, { gas?: { wrappedNativeToken: string; feeModel: string } }>;
    for (const [id, dep] of Object.entries(bundle)) {
      const row = file.networks[id];
      expect(row, `network-gas.json has no entry for active chain ${id}`).toBeDefined();
      expect(dep.gas).toEqual({ wrappedNativeToken: row!.wrappedNativeToken, feeModel: row!.feeModel });
    }
  });
});

describe('gasPricingReadiness (#4855)', () => {
  const client = (opts: { price?: bigint | 'throw'; value?: bigint | 'throw' | 'hang' }) => ({
    getGasPrice: async () => {
      if (opts.price === 'throw') throw new Error('rpc down');
      return opts.price ?? 1n;
    },
    readContract: async () => {
      if (opts.value === 'throw') throw new Error('PriceStale');
      if (opts.value === 'hang') return new Promise<bigint>(() => {});
      return opts.value ?? 600n;
    },
  });
  it('is ready when the record is complete, the gas price reads and the Diamond prices the token', async () => {
    expect(await gasPricingReadiness(client({}) as never, DIAMOND, 97)).toBeNull();
  });
  it('names a missing record before reading anything', async () => {
    const c = { getGasPrice: async () => { throw new Error('must not read'); }, readContract: async () => { throw new Error('must not read'); } };
    expect((await gasPricingReadiness(c as never, DIAMOND, UNLISTED))?.code).toBe('GAS_TOKEN_UNCONFIGURED');
  });
  it('refuses with GAS_PRICE_UNAVAILABLE when the gas price or the value cannot be read, or reads as zero', async () => {
    for (const opts of [{ price: 'throw' as const }, { price: 0n }, { value: 'throw' as const }, { value: 0n }]) {
      expect((await gasPricingReadiness(client(opts) as never, DIAMOND, 97))?.code).toBe('GAS_PRICE_UNAVAILABLE');
    }
  });
  it('gives up within its bound when a read never answers', async () => {
    const r = await gasPricingReadiness(client({ value: 'hang' }) as never, DIAMOND, 97, 20);
    expect(r?.code).toBe('GAS_PRICE_UNAVAILABLE');
    expect(r?.detail).toMatch(/did not answer/);
  });
});

describe('estimateTxFeeWei', () => {
  const request = {
    address: DIAMOND,
    abi: [
      { type: 'function', name: 'rollIntentLoan', inputs: [{ type: 'uint256' }], outputs: [], stateMutability: 'nonpayable' },
    ] as never,
    functionName: 'rollIntentLoan',
    args: [1n],
    account: { address: DIAMOND, type: 'json-rpc' } as never,
  };
  it('is gas times price where the chain charges nothing else', async () => {
    const c = { estimateContractGas: async () => 50_000n, getGasPrice: async () => 3n };
    expect(await estimateTxFeeWei(c as never, 421614, request)).toBe(150_000n);
  });
  it('refuses a chain whose fee model is unknown instead of returning the gas alone', async () => {
    const c = { estimateContractGas: async () => 50_000n, getGasPrice: async () => 3n };
    await expect(estimateTxFeeWei(c as never, UNLISTED, request)).rejects.toThrow(/fee model/);
  });
  /** A Base Sepolia client over a fake RPC: execution gas 50_000 at 3 wei, an
   *  L1 data fee of 7_000 wei, operator scalar 2_000_000 (2x) and constant 11. */
  function opClient(failOperatorFee = false) {
    const word = (v: bigint) => encodeAbiParameters([{ type: 'uint256' }], [v]);
    const sel = (sig: string) => toFunctionSelector(sig).slice(0, 10);
    return createPublicClient({
      chain: baseSepolia,
      transport: custom({
        async request({ method, params }: { method: string; params?: unknown }) {
          if (method === 'eth_estimateGas') return '0xc350';
          if (method === 'eth_gasPrice') return '0x3';
          if (method === 'eth_chainId') return '0x14a34';
          if (method === 'eth_call') {
            const data = ((params as [{ data: string }])[0].data ?? '').slice(0, 10);
            if (data === sel('getL1Fee(bytes)')) return word(7_000n);
            if (failOperatorFee) throw new Error('fetch failed');
            if (data === sel('operatorFeeScalar()')) return word(2_000_000n);
            if (data === sel('operatorFeeConstant()')) return word(11n);
          }
          throw new Error(`unexpected ${method}`);
        },
      }),
    });
  }

  it('on an OP-stack chain adds the L1 data fee and the operator fee to the gas', async () => {
    // 50_000 x 3 + 7_000 + (50_000 x 2_000_000 / 1e6 + 11)
    expect(await estimateTxFeeWei(opClient() as never, 84532, request)).toBe(150_000n + 7_000n + 100_011n);
  });

  it('fails closed when the operator fee cannot be read, instead of taking it as zero (Codex #2807 r3)', async () => {
    await expect(estimateTxFeeWei(opClient(true) as never, 84532, request)).rejects.toThrow();
  });

  it('passes the estimate revert through, so an undelegated owner is still recognised', async () => {
    const c = {
      estimateContractGas: async () => {
        throw new Error('reverted: KeeperAccessRequired');
      },
      getGasPrice: async () => 1n,
    };
    await expect(estimateTxFeeWei(c as never, 421614, request)).rejects.toThrow(/KeeperAccessRequired/);
  });
});

describe('feeNumeraireValue', () => {
  const reader = (perUnit: bigint | 'throw') => {
    const calls: unknown[] = [];
    return {
      calls,
      readContract: async (req: { args: readonly [Address, bigint, boolean] }) => {
        calls.push(req.args);
        if (perUnit === 'throw') throw new Error('NoPriceFeed');
        return req.args[1] * perUnit;
      },
    };
  };
  it('values the fee through the wrapped native token, rounding up', async () => {
    const c = reader(3n);
    expect(await feeNumeraireValue(c as never, DIAMOND, 84532, 100n)).toEqual({ kind: 'priced', value: 300n });
    expect((c.calls[0] as [string, bigint, boolean])[0].toLowerCase()).toBe(WETH_BASE_SEPOLIA);
    expect((c.calls[0] as [string, bigint, boolean])[2]).toBe(true);
  });
  it('has no value on a chain with no known wrapped native token, or when the price is unreadable', async () => {
    expect((await feeNumeraireValue(reader(1n) as never, DIAMOND, UNLISTED, 1n)).kind).toBe('unpriced');
    expect((await feeNumeraireValue(reader('throw') as never, DIAMOND, 84532, 1n)).kind).toBe('unpriced');
  });
});

describe('the fee parts outside gas x price (#4201, Codex #4260 r2)', () => {
  const tx = { account: DIAMOND, to: DIAMOND, data: '0x' as const, gas: 50_000n };
  it('is nothing on a gas-only chain and refuses an unknown fee model', async () => {
    expect(await estimateNonGasFeeWei({} as never, 421614, tx)).toBe(0n);
    await expect(estimateNonGasFeeWei({} as never, UNLISTED, tx)).rejects.toThrow(/fee model/);
    expect(await receiptNonGasFeeWei({} as never, 97, { gasUsed: 1n, blockNumber: 1n })).toBe(0n);
    await expect(receiptNonGasFeeWei({} as never, UNLISTED, { gasUsed: 1n, blockNumber: 1n })).rejects.toThrow(/fee model/);
  });

  it("settles an OP-stack receipt with its L1 data fee and the operator fee from the receipt's own fields", async () => {
    const none = { readContract: async () => { throw new Error('not read'); } };
    const r = { gasUsed: 50_000n, blockNumber: 9n, l1Fee: '0x1b58', operatorFeeScalar: '0x1e8480', operatorFeeConstant: '0xb' };
    expect(await receiptNonGasFeeWei(none as never, 84532, r)).toBe(7_000n + 100_011n);
  });

  it('reads the operator fee parameters at the block when the receipt leaves them out', async () => {
    const seen: unknown[] = [];
    const c = {
      readContract: async (q: { functionName: string; blockNumber?: bigint }) => {
        seen.push(q.blockNumber);
        return q.functionName === 'operatorFeeScalar' ? 2_000_000 : 11n;
      },
    };
    expect(await receiptNonGasFeeWei(c as never, 84532, { gasUsed: 50_000n, blockNumber: 9n, l1Fee: 7_000n } as never)).toBe(7_000n + 100_011n);
    expect(seen).toEqual([9n, 9n]);
  });

  it('fails closed when a part cannot be read, never settling a fee that leaves it out', async () => {
    const down = { readContract: async () => { throw new Error('fetch failed'); } };
    await expect(receiptNonGasFeeWei(down as never, 84532, { gasUsed: 1n, blockNumber: 1n, l1Fee: '0x1' } as never)).rejects.toThrow();
    await expect(receiptNonGasFeeWei(down as never, 84532, { gasUsed: 1n, blockNumber: 1n })).rejects.toThrow(/L1 data fee/);
    await expect(receiptNonGasFeeWei(down as never, 84532, { gasUsed: 1n, blockNumber: 1n, l1Fee: 'ten' } as never)).rejects.toThrow(/does not read as an amount/);
  });
});
