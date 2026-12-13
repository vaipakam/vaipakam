import { useQuery } from '@tanstack/react-query';
import { useCopy } from '../copy/useCopy';
import { AGENT, type AgentClient } from './agentClient';

/** The settings the alert service keeps, as it names them. `vault-outflow`
 *  is the #3434 vault outflow choice. */
export type SettingsField = 'vault-outflow';

/** What the service said about its optional settings. */
export interface SettingsFields {
  /** The settings it keeps. */
  fields: SettingsField[];
  /** Per setting, whether it sends alerts for it now: `false` = a saved
   *  choice is kept but nothing is sent yet; `null` = the service did not
   *  say (a service from before #4340). */
  sending: Record<SettingsField, boolean | null>;
}

const isField = (f: string): f is SettingsField => f === 'vault-outflow';

/**
 * The service's `GET /thresholds/fields` answer, read strictly:
 * `{ fields: string[], sending?: { [field]: boolean } }`. A 404 with no
 * error code of its own is a service from before the route, which keeps
 * none of them; any other answer, or a `sending` that is not a map of
 * booleans, is not understood and is `null`.
 */
export function parseSettingsFields(status: number, data: unknown): SettingsFields | null {
  const body = data as { fields?: unknown; sending?: unknown; error?: unknown } | null;
  const none: SettingsFields = { fields: [], sending: { 'vault-outflow': null } };
  if (status === 404 && (body === null || typeof body?.error !== 'string')) return none;
  if (status !== 200 || !body || !Array.isArray(body.fields) || !body.fields.every((f) => typeof f === 'string')) return null;
  const sending = { ...none.sending };
  if (body.sending !== undefined) {
    if (body.sending === null || typeof body.sending !== 'object' || Array.isArray(body.sending)) return null;
    for (const [k, v] of Object.entries(body.sending as Record<string, unknown>)) {
      if (typeof v !== 'boolean') return null;
      if (isField(k)) sending[k] = v;
    }
  }
  return { fields: (body.fields as string[]).filter(isField), sending };
}

export interface SettingsFieldsRead {
  /** The answer, only while the latest read succeeded. */
  current: SettingsFields | null;
  state: 'pending' | 'error' | 'success';
  error: string | null;
}

/** #3434 — which optional settings the alert service keeps, read before a
 *  control for one is offered: the wallet signs the setting into its
 *  message, so a service that does not keep it would refuse the signature
 *  and the choice would never save. */
export function useSettingsFields(client: AgentClient = AGENT): SettingsFieldsRead {
  const { text } = useCopy();
  const q = useQuery({
    queryKey: ['alerts', 'settingsFields', client.origin],
    queryFn: async () => {
      const res = await client.request('GET', '/thresholds/fields');
      const fields = parseSettingsFields(res.status, res.data);
      if (fields === null) throw new Error(text('alertChannels.fieldsShape'));
      return fields;
    },
    enabled: client.origin !== null,
    staleTime: 60_000,
    retry: 1,
  });
  return { current: q.status === 'success' ? q.data : null, state: q.status, error: q.status === 'error' ? (q.error as Error).message : null };
}
