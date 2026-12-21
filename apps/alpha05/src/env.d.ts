/// <reference types="vite/client" />

/** The `VITE_*` variables this build reads. Every one is optional: a missing
 *  value is a stated posture (no indexer, no proxy), never a crash, and the
 *  build-time guards in vite.config.ts refuse the combinations that would
 *  ship a key or serve a mainnet unproxied. */
interface ImportMetaEnv {
  readonly VITE_BUILD_HASH?: string;
  readonly VITE_BUILD_TIME?: string;
  readonly VITE_INDEXER_ORIGIN?: string;
  /** #4427 A5 — further indexer origins, comma-separated; the app reads the
   *  freshest one whose health proves this build's contract. */
  readonly VITE_INDEXER_FALLBACK_ORIGINS?: string;
  readonly VITE_AGENT_ORIGIN?: string;
  readonly VITE_RPC_PROXY_ORIGIN?: string;
  readonly VITE_WALLETCONNECT_PROJECT_ID?: string;
  readonly VITE_DEFAULT_CHAIN_ID?: string;
  /** #3761 — how the Lend form asks: `choose` shows two options with neither
   *  selected; anything else (the default) opens on the pre-selected one. */
  readonly VITE_LEND_CONSENT_FORM?: string;
  /** #4786 — `on` offers signed lender orders as "Borrow now" sources, filled
   *  in one batch with the instant borrow and grouped into one borrowing.
   *  Anything else (the default) leaves them out. */
  readonly VITE_GROUPED_BORROW?: string;
  /** #4203 — the passkey account's relays, in order: route names the RPC
   *  proxy serves, or (a testnet build without the proxy) full URLs with
   *  `{chainId}`. Empty: every passkey step is sent from an ordinary wallet. */
  readonly VITE_PASSKEY_BUNDLERS?: string;
}
