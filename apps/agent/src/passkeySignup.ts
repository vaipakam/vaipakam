/**
 * The passkey sign-up switch (alpha05).
 *
 * One switch, read by the app at run time, that decides whether the app
 * OFFERS new passkey accounts. Flipping it is a dashboard var change on this
 * Worker (`PASSKEY_SIGNUP_ENABLED`), so it needs no rebuild of the app and no
 * redeploy of the agent: `keep_vars` keeps the var across deploys, and the
 * app asks this route each time it opens the passkey dialog.
 *
 * Scope, stated so nobody widens it by accident: the switch governs only the
 * OFFER of a new account. It does not touch an existing passkey account's
 * signing, its relays (the relayer carries its own switch), the any-wallet
 * route or its way out, and nothing on-chain reads it. A user who already
 * holds a passkey account keeps every route they had.
 *
 * Reading of the var, which fails closed on anything it does not recognise:
 *   - unset or empty  → open (the default; the feature shipped open);
 *   - `"true"`        → open;
 *   - `"false"`       → closed, reason `switched-off`;
 *   - anything else   → closed, reason `misconfigured`, so a typo closes
 *                       sign-ups and says so instead of reading as either.
 */
import type { Env } from './env';

/** Why sign-ups are open or not. `misconfigured` names a var whose value
 *  this route does not recognise; the app shows it as closed. */
export type PasskeySignupReason = 'open' | 'switched-off' | 'misconfigured';

export interface PasskeySignupStatus {
  open: boolean;
  reason: PasskeySignupReason;
}

/** Read the switch from the var's raw value (case and surrounding space
 *  ignored). Pure, so the rule is tested without a Worker. */
export function readPasskeySignupSwitch(raw: string | undefined): PasskeySignupStatus {
  const value = (raw ?? '').trim().toLowerCase();
  if (value === '' || value === 'true') return { open: true, reason: 'open' };
  if (value === 'false') return { open: false, reason: 'switched-off' };
  return { open: false, reason: 'misconfigured' };
}

/** `GET /passkey/signup`: the switch as `{ open, reason }`. A public read
 *  that spends nothing and names no setting's value; never cached, so a flip
 *  reaches the next dialog the app opens. */
export function handlePasskeySignupStatus(
  env: Pick<Env, 'PASSKEY_SIGNUP_ENABLED'>,
  corsOrigin: string,
): Response {
  const body = readPasskeySignupSwitch(env.PASSKEY_SIGNUP_ENABLED);
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': corsOrigin,
      'Cache-Control': 'no-store',
    },
  });
}
