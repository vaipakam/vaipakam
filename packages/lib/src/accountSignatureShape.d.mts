export const MAX_ACCOUNT_SIGNATURE_BYTES: 4096;
export function isAccountSignatureShape(s: unknown): s is `0x${string}`;
export const ERC6492_SUFFIX: string;
export function isErc6492Wrapped(signature: `0x${string}`): boolean;
/** An account signature that is not an EIP-6492 wrapper: what a route stores. */
export function isStoredSignatureShape(s: unknown): s is `0x${string}`;
