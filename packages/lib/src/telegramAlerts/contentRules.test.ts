import { describe, expect, it } from 'vitest';
import { alertContentProblems, appLink, linkOrigin, plainField } from './contentRules';

const APP = 'https://app.example';
const en = { appOrigin: APP, english: true };

describe('linkOrigin (#4889)', () => {
  it('accepts a plain https origin and a local http one', () => {
    expect(linkOrigin('https://app.example')).toBe('https://app.example');
    expect(linkOrigin('https://app.example/')).toBe('https://app.example');
    expect(linkOrigin('http://localhost:5173')).toBe('http://localhost:5173');
    expect(linkOrigin('http://127.0.0.1:8080')).toBe('http://127.0.0.1:8080');
  });

  it('refuses anything that is not a bare origin', () => {
    for (const bad of ['', 'not a url', 'http://app.example', 'https://app.example/path', 'https://app.example?x=1', 'https://app.example#a', 'https://user:pw@app.example', 'javascript:alert(1)', 'ftp://app.example']) {
      expect(linkOrigin(bad), bad).toBeNull();
    }
  });
});

describe('appLink (#4889)', () => {
  it('writes a path on the configured origin', () => {
    expect(appLink(APP, '/loans/3')).toBe('https://app.example/loans/3');
    expect(appLink(APP, '/vault#vault-code')).toBe('https://app.example/vault#vault-code');
    expect(appLink(APP, '/')).toBe('https://app.example');
  });

  it('gives the path alone when the origin is not a plain origin', () => {
    expect(appLink('', '/vault')).toBe('/vault');
    expect(appLink('https://app.example/x', '/vault')).toBe('/vault');
  });

  it('throws on a query, a non-page path or a signing step', () => {
    expect(() => appLink(APP, '/vault?utm_source=tg')).toThrow(RangeError);
    expect(() => appLink(APP, 'vault')).toThrow(RangeError);
    expect(() => appLink(APP, '//evil.example/vault')).toThrow(RangeError);
    expect(() => appLink(APP, '/sign/3')).toThrow(RangeError);
    expect(() => appLink(APP, '/vault/approve')).toThrow(RangeError);
    expect(() => appLink(APP, '/connect-wallet')).toThrow(RangeError);
    expect(() => appLink(APP, '/vault#sign')).toThrow(RangeError);
  });
});

describe('plainField (#4889)', () => {
  it('leaves no link in a free field', () => {
    expect(plainField('USDC https://evil.example/claim')).not.toMatch(/https?:|\//);
    expect(plainField('   ')).toBeNull();
  });
});

describe('alertContentProblems (#4889)', () => {
  it('passes a message with one view link on the origin', () => {
    expect(alertContentProblems('Your loan #3 is near its due date. Open https://app.example/loans/3.', en)).toEqual([]);
    expect(alertContentProblems('Your vault: https://app.example/vault — and again https://app.example/vault', en)).toEqual([]);
  });

  it('refuses links off the origin, a second link, a query, a step path and deep links', () => {
    expect(alertContentProblems('See https://evil.example/loans/3', en).join()).toContain('outside the app origin');
    expect(alertContentProblems('See www.evil.example', en).join()).toContain('outside the app origin');
    expect(alertContentProblems('https://app.example/vault and https://app.example/loans/3', en).join()).toContain('at most one view link');
    expect(alertContentProblems('https://app.example/vault?utm_source=tg', en).join()).toContain('query');
    expect(alertContentProblems('https://app.example/sign/3', en).join()).toContain('signing or connecting step');
    expect(alertContentProblems('Open wc:abc@2?relay=x now', en).join()).toContain('deep link');
    expect(alertContentProblems('Open metamask://dapp/x', en).join()).toContain('deep link');
    // Bare domains: clients link them without a scheme (Codex #4897).
    expect(alertContentProblems('Review your position: evil.com', en).join()).toContain('outside the app origin');
    expect(alertContentProblems('Review at evil.example/loans/3 now.', en).join()).toContain('outside the app origin');
    expect(alertContentProblems('Your vault is ready.Open it', en).join()).toContain('outside the app origin');
    expect(alertContentProblems('Open app.example/sign/3', en).join()).toContain('signing or connecting step');
    // A bare link keeps its port, query and path (Codex #4897 r2).
    expect(alertContentProblems('Open app.example?utm_source=tg', en).join()).toContain('query');
    expect(alertContentProblems('Open app.example:8443/sign', en).join()).toContain('outside the app origin');
    expect(alertContentProblems('Open https://app.example:8443/vault', en).join()).toContain('outside the app origin');
    // Another host or scheme of the same length as the origin is still another origin.
    expect(alertContentProblems('See https://bad.example/vault', en).join()).toContain('outside the app origin');
    expect(alertContentProblems('See http://evil.example/vault', en).join()).toContain('outside the app origin');
    expect(alertContentProblems('See http://app.example/vault', en).join()).toContain('outside the app origin');
    expect(alertContentProblems('See https://app.example@bad.example/vault', en).join()).toContain('outside the app origin');
    // The origin's own case does not make it another origin.
    expect(alertContentProblems('See HTTPS://APP.EXAMPLE/vault', en)).toEqual([]);
    expect(alertContentProblems('app.example?a=1 and app.example?b=2', en).join()).toContain('at most one view link');
    expect(alertContentProblems('Open app.example: your vault is ready.', en)).toEqual([]);
    expect(alertContentProblems('Open app.example/vault.', en)).toEqual([]);
    expect(alertContentProblems('https://app.example/vault and app.example/loans/3', en).join()).toContain('at most one view link');
    expect(alertContentProblems('Open app.example/loans/3.', en)).toEqual([]);
    expect(alertContentProblems('Health 1.25, rate 4.5%, e.g. later. See https://app.example/loans/3', en)).toEqual([]);
    // A link is refused whatever the language.
    expect(alertContentProblems('https://evil.example', { appOrigin: APP, english: false }).length).toBeGreaterThan(0);
    // No origin configured: every link is off-origin.
    expect(alertContentProblems('https://app.example/vault', { appOrigin: '', english: true }).length).toBeGreaterThan(0);
  });

  it('refuses requests for secrets or steps (rule 1)', () => {
    for (const t of [
      'Sign the message to keep your loan open.',
      'Your loan is at risk. Approve the transaction now.',
      'Please connect your wallet.',
      '\u2022 Verify your wallet to continue',
      'Tap the button below to sign.',
      'Reply with your seed phrase to restore access.',
      'Enter your private key to unlock.',
    ]) {
      expect(alertContentProblems(t, en), t).not.toEqual([]);
    }
  });

  it('lets facts about signing through: the negative and the past', () => {
    for (const t of [
      'Vaipakam never asks you to sign anything from an alert.',
      'If you did not sign this, lock your vault from the Vault protection page.',
      'The change was signed by 0x12…34.',
    ]) {
      expect(alertContentProblems(t, en), t).toEqual([]);
    }
  });

  it('refuses status words the platform cannot know (rule 3)', () => {
    for (const t of ['Your alert was delivered.', 'This test reached your chat.', 'This confirms the channel actually works.', 'Telegram alerts are working.']) {
      expect(alertContentProblems(t, en), t).not.toEqual([]);
    }
    expect(alertContentProblems('The test message was accepted by the alert service.', en)).toEqual([]);
    expect(alertContentProblems('Test message sent.', en)).toEqual([]);
  });

  it('reads the word rules in English only', () => {
    expect(alertContentProblems('Sign the message now.', { appOrigin: APP, english: false })).toEqual([]);
  });
});

describe('trailing punctuation is cut in linear time (#4889, CodeQL js/polynomial-redos)', () => {
  it('a link followed by a long run of punctuation is read without it, quickly', () => {
    const tail = '!'.repeat(200_000);
    const t0 = Date.now();
    const problems = alertContentProblems(`see https://evil.example/x${tail}`, { appOrigin: 'https://app.example', english: true });
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(problems).toContain('links outside the app origin: https://evil.example/x');
  });

  it('a deep link and a bare domain lose their trailing punctuation too', () => {
    const problems = alertContentProblems('wc:abc?!. and evil.com.,;', { appOrigin: 'https://app.example', english: false });
    expect(problems).toContain('carries a wallet or app deep link: wc:abc');
    expect(problems).toContain('links outside the app origin: evil.com');
  });
});
