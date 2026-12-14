import { describe, expect, it } from 'vitest';
import { CONTACT_VARIABLES, SECURITY_EMAIL, SUPPORT_EMAIL, fillContacts, supportMailto } from './contacts.mjs';

describe('contact addresses (#4471)', () => {
  it('publishes the helpdesk address for support and keeps security apart', () => {
    expect(SUPPORT_EMAIL).toBe('helpdesk@vaipakam.com');
    expect(SECURITY_EMAIL).toBe('security@vaipakam.com');
    expect(CONTACT_VARIABLES).toEqual({ supportEmail: SUPPORT_EMAIL, securityEmail: SECURITY_EMAIL });
  });

  it('fills only the contact placeholders', () => {
    expect(fillContacts('Email {{supportEmail}} about {{network}}.')).toBe('Email helpdesk@vaipakam.com about {{network}}.');
    expect(fillContacts('Report to {{ securityEmail }}.')).toBe('Report to security@vaipakam.com.');
  });

  it('builds the support mail link from the setting', () => {
    expect(supportMailto()).toBe('mailto:helpdesk@vaipakam.com');
    expect(supportMailto({ subject: 'A b', body: 'x&y' })).toBe('mailto:helpdesk@vaipakam.com?subject=A%20b&body=x%26y');
  });
});
