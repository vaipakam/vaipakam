/// <reference types="vite/client" />

/** #4431 — true only in the chain-only copy's build (`vite.config.ts`). */
declare const __CHAIN_ONLY__: boolean;

/** #4431 — the Terms text the chain-only copy carries (see `src/chainOnly/termsBundle.ts`). */
declare module 'virtual:chain-only-terms' {
  const terms: readonly import('./chainOnly/termsBundle').BundledTerms[];
  export default terms;
}
