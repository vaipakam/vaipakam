/**
 * #4207 — the read-only link messages are signed by the owner and rebuilt
 * by the agent, so their bytes are pinned here and kept distinct per
 * action.
 */
import { describe, expect, it } from 'vitest';
import { keccak256 } from 'viem';
import {
  buildViewLinkCreateMessage,
  buildViewLinkListMessage,
  buildViewLinkWithdrawMessage,
  isViewLinkId,
  isViewLinkSecret,
  newViewLinkSecret,
  viewLinkExpiryProblem,
  viewLinkId,
  viewLinkLabelProblem,
  VIEW_LINK_MAX_SECONDS,
} from './viewLinkMessage';

const WALLET = '0x1DAefA360ED370285f003Fa2d92DB75628088282';
const ID = `0x${'ab'.repeat(32)}`;
const KEY_HASH = `0x${'CD'.repeat(32)}`;
const TRAILER = [
  'Wallet: 0x1daefa360ed370285f003fa2d92db75628088282',
  'Chain id: 84532',
  'Issued at (unix): 1700000000',
  `Request key hash (only the requesting browser holds the key): 0x${'cd'.repeat(32)}`,
];

describe('read-only link messages', () => {
  it('create produces the frozen bytes', () => {
    expect(buildViewLinkCreateMessage(WALLET, 84532, { id: ID.toUpperCase().replace('0X', '0x'), label: 'Accountant', expiresAt: 1700604800 }, 1700000000, KEY_HASH)).toBe(
      [
        'Vaipakam — Create a read-only link',
        '',
        'I create a link that shows the wallet below on the network below,',
        'read-only, to whoever opens it, until it expires or I withdraw it.',
        'It cannot sign or move anything. Signing this message is not a',
        'transaction and costs no gas.',
        '',
        `Link id: ${ID}`,
        'Label: Accountant',
        'Expires at (unix): 1700604800',
        ...TRAILER,
      ].join('\n'),
    );
  });
  it('list and withdraw produce their frozen bytes', () => {
    expect(buildViewLinkListMessage(WALLET, 84532, 1700000000, KEY_HASH)).toBe(
      [
        'Vaipakam — Show my read-only links',
        '',
        'I ask to see the read-only links made for the wallet below, with',
        'their labels. Signing this message is not a transaction and costs',
        'no gas.',
        '',
        ...TRAILER,
      ].join('\n'),
    );
    const head = [
      'Vaipakam — Withdraw read-only links',
      '',
      'I withdraw the read-only link named below. A withdrawn link stops',
      'opening at once and its record is deleted. Signing this message is',
      'not a transaction and costs no gas.',
      '',
    ];
    expect(buildViewLinkWithdrawMessage(WALLET, 84532, { id: ID }, 1700000000, KEY_HASH)).toBe([...head, `Withdraw: ${ID}`, ...TRAILER].join('\n'));
    expect(buildViewLinkWithdrawMessage(WALLET, 84532, 'all', 1700000000, KEY_HASH)).toBe([...head, 'Withdraw: every link', ...TRAILER].join('\n'));
  });
  it('keeps every action distinct', () => {
    const all = [
      buildViewLinkCreateMessage(WALLET, 84532, { id: ID, label: '', expiresAt: 1700604800 }, 1700000000, KEY_HASH),
      buildViewLinkListMessage(WALLET, 84532, 1700000000, KEY_HASH),
      buildViewLinkWithdrawMessage(WALLET, 84532, { id: ID }, 1700000000, KEY_HASH),
      buildViewLinkWithdrawMessage(WALLET, 84532, 'all', 1700000000, KEY_HASH),
    ];
    expect(new Set(all).size).toBe(all.length);
  });
});

describe('link secrets, ids, labels and expiry', () => {
  it('draws a well-shaped secret whose id is its keccak hash', () => {
    const s = newViewLinkSecret();
    expect(isViewLinkSecret(s)).toBe(true);
    expect(viewLinkId(s)).toBe(keccak256(s));
    expect(isViewLinkId(viewLinkId(s))).toBe(true);
    expect(isViewLinkSecret('0xAB')).toBe(false);
  });
  it('refuses a long label or one with line breaks', () => {
    expect(viewLinkLabelProblem('Accountant')).toBeNull();
    expect(viewLinkLabelProblem('x'.repeat(61))).not.toBeNull();
    expect(viewLinkLabelProblem('a\nb')).not.toBeNull();
  });
  it('bounds the expiry between an hour and 366 days', () => {
    expect(viewLinkExpiryProblem(1000 + 3600, 1000)).toBeNull();
    expect(viewLinkExpiryProblem(1000 + 3599, 1000)).not.toBeNull();
    expect(viewLinkExpiryProblem(1000 + VIEW_LINK_MAX_SECONDS + 1, 1000)).not.toBeNull();
    expect(viewLinkExpiryProblem(1.5, 0)).not.toBeNull();
  });
});
