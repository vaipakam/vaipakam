import { describe, expect, it } from 'vitest';
import { parseSettingsFields } from './useSettingsFields';

describe('parseSettingsFields', () => {
  it('reads the fields the service names, keeping only those this app knows', () => {
    expect(parseSettingsFields(200, { fields: ['vault-outflow', 'later-thing'] })).toEqual({ fields: ['vault-outflow'], sending: { 'vault-outflow': null } });
    expect(parseSettingsFields(200, { fields: [] })).toEqual({ fields: [], sending: { 'vault-outflow': null } });
  });
  it('keeps whether the service sends each setting, and says unknown when it does not say', () => {
    expect(parseSettingsFields(200, { fields: ['vault-outflow'], sending: { 'vault-outflow': false } })?.sending['vault-outflow']).toBe(false);
    expect(parseSettingsFields(200, { fields: ['vault-outflow'], sending: { 'vault-outflow': true, later: false } })?.sending['vault-outflow']).toBe(true);
    expect(parseSettingsFields(200, { fields: ['vault-outflow'], sending: {} })?.sending['vault-outflow']).toBeNull();
  });
  it('does not read a sending answer of the wrong shape', () => {
    expect(parseSettingsFields(200, { fields: ['vault-outflow'], sending: { 'vault-outflow': 'no' } })).toBeNull();
    expect(parseSettingsFields(200, { fields: ['vault-outflow'], sending: [true] })).toBeNull();
    expect(parseSettingsFields(200, { fields: ['vault-outflow'], sending: null })).toBeNull();
  });
  it('reads a bare 404 as a service from before the route, which keeps none', () => {
    expect(parseSettingsFields(404, null)?.fields).toEqual([]);
    expect(parseSettingsFields(404, { message: 'not found' })?.fields).toEqual([]);
  });
  it('does not read a refusal with its own code, a failure or a strange shape as an answer', () => {
    expect(parseSettingsFields(404, { error: 'not-here' })).toBeNull();
    expect(parseSettingsFields(500, { fields: ['vault-outflow'] })).toBeNull();
    expect(parseSettingsFields(200, { fields: 'vault-outflow' })).toBeNull();
    expect(parseSettingsFields(200, { fields: [1] })).toBeNull();
  });
});
