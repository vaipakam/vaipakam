/**
 * Whether this service offers NEW passkey accounts: the agent's sign-up
 * switch (`GET /passkey/signup`), read at run time so the operator can flip it
 * without a rebuild.
 *
 * The gate governs one thing only: the offer to create a new account. It is
 * never asked by a route an existing passkey account uses (continue, find,
 * resume a funded account, the owner-found path, signing, relays, the
 * any-wallet route, the way out), so closing it cannot strand anyone.
 *
 * It fails CLOSED: a build with no agent, an answer that did not arrive, a
 * non-200 status or a body this parser does not recognise all mean "not
 * offered", and the dialog says which of those it is rather than offering a
 * create step it could not vouch for.
 */
import { useQuery } from '@tanstack/react-query';
import { AGENT, type AgentClient } from '../alerts/agentClient';

/** The agent's answer, as the route sends it. */
export interface PasskeySignupAnswer {
  open: boolean;
  reason: 'open' | 'switched-off' | 'misconfigured';
}

/** What the dialog shows: `checking` while the first read is in flight,
 *  `open` only on an answer that says so, `closed` when the service says it
 *  is off (or misconfigured), `unknown` when it could not be asked. */
export type SignupGate = 'checking' | 'open' | 'closed' | 'unknown';

const REASONS = new Set(['open', 'switched-off', 'misconfigured']);

/** Parse the route's body; `null` for any shape this build does not know,
 *  which the gate reads as closed. `open` must agree with `reason`. */
export function parsePasskeySignup(data: unknown): PasskeySignupAnswer | null {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return null;
  const { open, reason } = data as Record<string, unknown>;
  if (typeof open !== 'boolean' || typeof reason !== 'string' || !REASONS.has(reason)) return null;
  if (open !== (reason === 'open')) return null;
  return { open, reason: reason as PasskeySignupAnswer['reason'] };
}

/** The gate from one read's state. Pure, so the fail-closed rule is tested
 *  without React. */
export function signupGateOf(state: 'pending' | 'error' | 'success', answer: PasskeySignupAnswer | null | undefined): SignupGate {
  if (state === 'pending') return 'checking';
  if (state === 'error' || answer === null || answer === undefined) return 'unknown';
  return answer.open ? 'open' : 'closed';
}

/** Read the switch once per dialog opening (never cached across openings,
 *  so a flip reaches the next one). A build with no agent reads `unknown`. */
export function usePasskeySignupGate(client: AgentClient = AGENT): SignupGate {
  const q = useQuery({
    queryKey: ['passkey', 'signup', client.origin],
    queryFn: async () => {
      const res = await client.request('GET', '/passkey/signup', undefined, { timeoutMs: 10_000 });
      if (res.status !== 200) throw new Error(`passkey sign-up status ${res.status}`);
      const answer = parsePasskeySignup(res.data);
      if (answer === null) throw new Error('passkey sign-up answer not recognised');
      return answer;
    },
    enabled: client.origin !== null,
    staleTime: 0,
    gcTime: 0,
    retry: 1,
  });
  if (client.origin === null) return 'unknown';
  return signupGateOf(q.status, q.status === 'success' ? q.data : null);
}
