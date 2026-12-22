// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { chainOnlyPolicy, inlineStyles, policyOrigin, styleHash, withPolicyMeta } from './csp';
import { walletIcon } from '../components/ChainOnlyWalletPicker';

describe('chain-only page policy (#4431)', () => {
  it('reduces a source to its exact origin and refuses anything but https or wss', () => {
    expect(policyOrigin('https://sepolia.base.org/some/path?x=1')).toBe('https://sepolia.base.org');
    expect(policyOrigin('https://host.example:8545/')).toBe('https://host.example:8545');
    expect(policyOrigin('wss://ws.example/')).toBe('wss://ws.example');
    expect(() => policyOrigin('http://plain.example')).toThrow(/not https or wss/);
    expect(() => policyOrigin('data:text/plain,x')).toThrow();
  });

  it('hashes a style as a sha256 source', () => {
    // sha256('') in base64.
    expect(styleHash('')).toBe("'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU='");
  });

  it('is pinned: any change to the policy is a reviewed change', () => {
    const policy = chainOnlyPolicy({
      connect: ['https://a.example/rpc', 'https://a.example/other', 'wss://b.example'],
      styleHashes: [styleHash('')],
    });
    expect(policy).toBe(
      "default-src 'none'; script-src 'self'; " +
        "style-src 'self' 'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU='; " +
        "img-src 'self' data:; font-src 'self'; manifest-src 'self'; " +
        "connect-src 'self' https://a.example wss://b.example; " +
        "frame-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'",
    );
    expect(policy).not.toMatch(/unsafe-|\*/);
  });

  it('finds inline style text', () => {
    expect(inlineStyles('<head><style>a{b:c}</style><style media="x">d{}</style></head>')).toEqual(['a{b:c}', 'd{}']);
  });

  it('puts the policy first in head, and refuses a page that has one or has no head', () => {
    const out = withPolicyMeta('<html><head lang="en"><meta charset="utf-8" /></head></html>', "default-src 'none'");
    const head = out.slice(out.indexOf('<head'));
    const firstElement = /<head[^>]*>\s*(<[^>]+>)/.exec(head)?.[1];
    expect(firstElement).toBe(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'" />`);
    expect(() => withPolicyMeta(out, 'x')).toThrow(/already carries/);
    expect(() => withPolicyMeta('<html><body></body></html>', 'x')).toThrow(/no <head>/);
  });
});

describe('wallet icon (#4431)', () => {
  it('keeps only a data:image URI', () => {
    expect(walletIcon('data:image/svg+xml;base64,AAAA')).toBe('data:image/svg+xml;base64,AAAA');
    expect(walletIcon('https://evil.example/icon.svg')).toBeUndefined();
    expect(walletIcon('data:text/html,<script>')).toBeUndefined();
    expect(walletIcon('javascript:alert(1)')).toBeUndefined();
    expect(walletIcon(undefined)).toBeUndefined();
  });
});
