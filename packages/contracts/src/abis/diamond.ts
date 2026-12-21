import type { Abi } from 'viem';
import DiamondAbiUnion from '../diamondAbi.json';

/** Combined ABI — all facet functions routed through the Diamond proxy.
 *
 *  UX3-008 — built at export time by `scripts/build-diamond-abi.mjs` from
 *  the facets listed in `scripts/diamond-facets.json`, plus the errors and
 *  events of the Diamond proxy contract itself (#2399), with EXACT duplicate
 *  entries removed. It used to be every facet ABI spread into one array
 *  here; each facet carries the shared errors and events it can surface, so
 *  three quarters of that array was repeats, shipped to every connected
 *  session. Dropping a byte-identical repeat cannot change what the ABI
 *  encodes or decodes. The per-facet ABIs above stay exported for consumers
 *  that want one facet's surface.
 *
 *  Kept as the JSON-inferred shape because the ethers `Interface`/
 *  `Contract` constructors want `JsonFragment[]` (which the JSON import
 *  matches), while viem wants the narrower `Abi`. Viem consumers cast via
 *  `DIAMOND_ABI_VIEM` below; ethers consumers pass `DIAMOND_ABI`
 *  directly. */
export const DIAMOND_ABI = DiamondAbiUnion;

/** Viem-typed alias for hooks using `encodeFunctionData` /
 *  `decodeFunctionResult` / `useReadContract`. Same data, narrower
 *  type so viem's type inference is happy. */
export const DIAMOND_ABI_VIEM = DIAMOND_ABI as unknown as Abi;
