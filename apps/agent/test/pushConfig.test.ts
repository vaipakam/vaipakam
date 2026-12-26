/**
 * Whether Push alerts are offered and whether the Worker holds the Push
 * signer are ONE setting, made in one commit: the committed config binds
 * `PUSH_CHANNEL_PK` exactly when `PUSH_ALERTS_OFFERED` is "true". A switch
 * turned on alone would report a missing key; a key bound while the switch
 * is off is a credential nothing uses.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error the repo's one JSONC reader is plain JavaScript
import { parseJsonc } from '../../keeper/scripts/lib/jsonc.mjs';

interface AgentConfig {
  vars: Record<string, string>;
  secrets_store_secrets: { binding: string }[];
}

const config = parseJsonc(
  readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'),
) as AgentConfig;

describe('the committed Push setting', () => {
  it('states whether Push alerts are offered', () => {
    expect(['true', 'false']).toContain(config.vars.PUSH_ALERTS_OFFERED);
  });

  it('binds the Push signer exactly when Push alerts are offered', () => {
    const bound = config.secrets_store_secrets.some((s) => s.binding === 'PUSH_CHANNEL_PK');
    expect(bound).toBe(config.vars.PUSH_ALERTS_OFFERED === 'true');
  });
});
