import { describe, expect, it } from 'vitest';
import { getAddress } from 'viem';
import { linkNetworkName, readPaste, resolveTokenLink } from './nftPaste';

const LOWER = '0x' + 'ab12'.repeat(10);
const CHECKSUMMED = getAddress(LOWER);
const NFT = getAddress('0x' + '5f'.repeat(20));
const OTHER = getAddress('0x' + '7e'.repeat(20));

/** Flip the case of one letter so the checksum no longer matches. */
function breakChecksum(addr: string): string {
  const i = [...addr].findIndex((c, k) => k > 1 && /[a-fA-F]/.test(c));
  const c = addr[i]!;
  const flipped = c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase();
  return addr.slice(0, i) + flipped + addr.slice(i + 1);
}

describe('readPaste (#4358)', () => {
  it('reads a wallet: checksummed, all-lowercase, with spaces around it', () => {
    expect(readPaste(CHECKSUMMED)).toEqual({ kind: 'wallet', address: CHECKSUMMED });
    expect(readPaste(`  ${LOWER}\n`)).toEqual({ kind: 'wallet', address: CHECKSUMMED });
  });

  it('refuses a mixed-case address whose EIP-55 checksum fails', () => {
    expect(readPaste(breakChecksum(CHECKSUMMED))).toEqual({ kind: 'badChecksum' });
  });

  it('asks for a link when given a bare token id', () => {
    expect(readPaste('42')).toEqual({ kind: 'bareTokenId' });
    expect(readPaste('#42')).toEqual({ kind: 'bareTokenId' });
  });

  it('reads explorer links', () => {
    expect(readPaste(`https://sepolia.basescan.org/nft/${NFT}/7`)).toEqual({
      kind: 'link',
      chainId: 84532,
      contract: NFT,
      tokenId: '7',
      site: 'sepolia.basescan.org',
    });
    expect(readPaste(`https://basescan.org/token/${NFT.toLowerCase()}?a=12`)).toMatchObject({
      kind: 'link',
      chainId: 8453,
      contract: NFT,
      tokenId: '12',
    });
    expect(readPaste(`base.blockscout.com/token/${NFT}/instance/3`)).toMatchObject({
      kind: 'link',
      chainId: 8453,
      tokenId: '3',
    });
  });

  it('reads marketplace links', () => {
    expect(readPaste(`https://opensea.io/assets/base/${NFT}/9`)).toMatchObject({ chainId: 8453, tokenId: '9' });
    expect(readPaste(`https://opensea.io/item/arbitrum/${NFT}/9`)).toMatchObject({ chainId: 42161 });
    expect(readPaste(`https://testnets.opensea.io/assets/base_sepolia/${NFT}/9`)).toMatchObject({ chainId: 84532 });
    expect(readPaste(`https://magiceden.io/item-details/base/${NFT}/5`)).toMatchObject({ chainId: 8453, tokenId: '5' });
    expect(readPaste(`https://rarible.com/token/base/${NFT}:5`)).toMatchObject({ chainId: 8453, tokenId: '5' });
    expect(readPaste(`https://rarible.com/token/${NFT}:5`)).toMatchObject({ chainId: 1, tokenId: '5' });
  });

  it('names a site it cannot read a token from, and refuses token id 0', () => {
    expect(readPaste('https://example.com/some/page')).toEqual({ kind: 'unknownLink', site: 'example.com' });
    expect(readPaste(`https://basescan.org/nft/${NFT}/0`)).toEqual({ kind: 'unknownLink', site: 'basescan.org' });
    expect(readPaste('not a thing')).toEqual({ kind: 'unreadable' });
    expect(readPaste('https://sepolia.basescan.org/nft/%/1')).toEqual({ kind: 'unreadable' });
    expect(readPaste('')).toEqual({ kind: 'empty' });
  });
});

describe('resolveTokenLink (#4358)', () => {
  const deployed = [{ chainId: 84532, nft: NFT }];
  const at = (chainId: number, contract: `0x${string}`) =>
    ({ kind: 'link', chainId, contract, tokenId: '7', site: 'x' }) as const;

  it('accepts our contract on a network we serve', () => {
    expect(resolveTokenLink(at(84532, NFT), deployed)).toEqual({ kind: 'ours', chainId: 84532, tokenId: '7' });
  });

  it('names the contract found when it is not ours', () => {
    expect(resolveTokenLink(at(84532, OTHER), deployed)).toEqual({
      kind: 'foreignContract',
      chainId: 84532,
      contract: OTHER,
      ours: NFT,
    });
  });

  it('says when the network carries no Vaipakam contracts here', () => {
    expect(resolveTokenLink(at(137, NFT), deployed)).toEqual({ kind: 'foreignNetwork', chainId: 137, contract: NFT });
    expect(linkNetworkName(137)).toBe('Polygon');
  });
});
