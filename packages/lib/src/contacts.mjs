/**
 * #4471 — the platform's published contact addresses, in ONE place.
 *
 * The connected app, the site, the new app and the helpdesk service read
 * the support and security addresses from here; nothing else writes an
 * address out. Copy that names an address carries a placeholder
 * (`{{supportEmail}}`) filled from `CONTACT_VARIABLES`, so a future change
 * is this file, not a sweep through every language.
 *
 * Plain JavaScript (with `contacts.d.mts`) so a Node script, such as a live
 * e2e driver, can import it without a TypeScript loader.
 *
 * Only the published addresses live here. A retired address that still
 * reaches the same mailbox is the mail provider's setting, not the code's,
 * and is never written out (the wording check refuses it).
 */

/** The one support address users see, and the one replies come from. */
export const SUPPORT_EMAIL = 'helpdesk@vaipakam.com';

/** Security disclosures, kept apart from support. */
export const SECURITY_EMAIL = 'security@vaipakam.com';

/** The values copy placeholders take (`{{supportEmail}}`, `{{securityEmail}}`). */
export const CONTACT_VARIABLES = Object.freeze({
  supportEmail: SUPPORT_EMAIL,
  securityEmail: SECURITY_EMAIL,
});

/**
 * Fill the contact placeholders in a string, leaving every other
 * `{{name}}` as it is (for a renderer that fills those itself).
 */
export function fillContacts(text) {
  return text.replace(/\{\{\s*(supportEmail|securityEmail)\s*\}\}/g, (_whole, key) => CONTACT_VARIABLES[key]);
}

/** A `mailto:` link to the support address, with an optional subject and body. */
export function supportMailto(opts = {}) {
  const parts = [];
  if (opts.subject) parts.push(`subject=${encodeURIComponent(opts.subject)}`);
  if (opts.body) parts.push(`body=${encodeURIComponent(opts.body)}`);
  return `mailto:${SUPPORT_EMAIL}${parts.length ? `?${parts.join('&')}` : ''}`;
}
