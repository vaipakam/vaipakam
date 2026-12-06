import { describe, expect, it } from 'vitest';
import { isWalletModule, walletModulesReachedFrom, type ChunkInfo } from './walletFree';

const chunk = (fileName: string, p: Partial<ChunkInfo> = {}): ChunkInfo => ({ fileName, name: fileName, isEntry: false, imports: [], dynamicImports: [], moduleIds: [], ...p });

describe('the read-only link page loads no wallet code', () => {
  it('names wallet libraries and the app’s own wallet modules', () => {
    expect(isWalletModule('/x/node_modules/wagmi/dist/index.js')).toBe(true);
    expect(isWalletModule('/x/node_modules/.pnpm/connectkit@1/node_modules/connectkit/build/index.js')).toBe(true);
    expect(isWalletModule('/x/node_modules/@walletconnect/core/index.js')).toBe(true);
    expect(isWalletModule('/repo/apps/alpha05/src/chain/wagmi.ts')).toBe(true);
    expect(isWalletModule('/repo/apps/alpha05/src/shared/tx/send.ts')).toBe(true);
    expect(isWalletModule('/x/node_modules/viem/_esm/index.js')).toBe(false);
    expect(isWalletModule('/repo/apps/alpha05/src/chain/readTransport.ts')).toBe(false);
  });

  it('walks static and dynamic imports from the entry', () => {
    const chunks = [
      chunk('view.js', { name: 'view', isEntry: true, imports: ['shared.js'], moduleIds: ['/a/src/view/main.tsx'] }),
      chunk('shared.js', { dynamicImports: ['lazy.js'], moduleIds: ['/x/node_modules/viem/index.js'] }),
      chunk('lazy.js', { moduleIds: ['/x/node_modules/@wagmi/core/index.js'] }),
      chunk('main.js', { name: 'main', isEntry: true, moduleIds: ['/x/node_modules/wagmi/index.js'] }),
    ];
    expect(walletModulesReachedFrom('view', chunks)).toEqual(['/x/node_modules/@wagmi/core/index.js']);
    expect(walletModulesReachedFrom('view', chunks.filter((c) => c.fileName !== 'lazy.js'))).toEqual([]);
  });

  it('refuses a build with no view entry rather than passing it', () => {
    expect(() => walletModulesReachedFrom('view', [chunk('main.js', { name: 'main', isEntry: true })])).toThrow(/no entry chunk/);
  });
});
