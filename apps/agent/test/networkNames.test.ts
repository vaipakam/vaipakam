/** Every reply names a network, never its number. */
import { describe, expect, it } from 'vitest';
import { DEPLOYMENTS } from '@vaipakam/contracts/deployments';
import { chatStatus, handshakeLinked, lockUnanswered, SUPPORTED_LOCALES } from '../src/i18n';
import { networkName } from '../src/networkNames';

describe('network names in the bot texts', () => {
  it('every network with a deployment has a name', () => {
    const ids = Object.keys(DEPLOYMENTS).map(Number);
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) expect(networkName(id), String(id)).not.toBe(String(id));
  });

  it.each(SUPPORTED_LOCALES)('%s names Base Sepolia', (locale) => {
    for (const text of [
      handshakeLinked(locale, '0xaaa…', 84532),
      chatStatus(locale, [{ walletShort: '0xaaa…', chainId: 84532 }]),
      lockUnanswered(locale, '0xaaa…', 84532),
    ]) {
      expect(text).toContain('Base Sepolia');
      expect(text).not.toContain('84532');
    }
  });
});
