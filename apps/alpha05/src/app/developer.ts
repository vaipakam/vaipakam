import { keccak256, stringToHex } from 'viem';

// A display preference only. The panel must never grant privileges or contain secrets.
export function developerDigest(address: string): string {
  return keccak256(stringToHex(address.toLowerCase()));
}

export function developerVisible(address: string | undefined, status: string, digests: readonly string[]): boolean {
  return status === 'connected' && !!address && /^0x[\da-f]{40}$/i.test(address) &&
    digests.includes(developerDigest(address));
}
