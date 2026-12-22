/**
 * #4431 — what `connectkit` resolves to in the chain-only build
 * (`vite.config.ts` aliases it here).
 *
 * ConnectKit injects style elements at runtime, which the copy's page
 * policy refuses, and it brings styled-components with it. The copy never
 * reaches it: `chain/wagmi.ts`, `chain/walletModal.tsx` and
 * `components/ConnectButton.tsx` take their chain-only branch first. This
 * stub keeps the package out of the bundle entirely (the bundle check
 * refuses a style-injecting dependency), and fails loudly if a later
 * change reaches it in the copy anyway.
 */
function unavailable(name: string): never {
  throw new Error(`[chain-only] connectkit.${name} is not part of the chain-only copy`);
}

export function getDefaultConfig(): never {
  return unavailable('getDefaultConfig');
}

export function ConnectKitProvider(): never {
  return unavailable('ConnectKitProvider');
}

export function useModal(): never {
  return unavailable('useModal');
}

export const ConnectKitButton = {
  Custom: (): never => unavailable('ConnectKitButton.Custom'),
};
