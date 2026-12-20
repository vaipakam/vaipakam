import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const asset = (path: string) => readFileSync(new URL('../public/' + path, import.meta.url), 'utf8')

test('Safe custom app metadata and icon are accessible only to the approved cross-origin host', () => {
  const manifest = JSON.parse(asset('manifest.json'))
  assert.ok(manifest.name && manifest.description)
  assert.equal(manifest.iconPath, 'mark.svg')
  assert.match(asset(manifest.iconPath), /<svg /)
  const rules = asset('_headers').trim().split(/\n\n/)
  const cors = rules.filter((rule) => /Access-Control-Allow-Origin/i.test(rule))
  assert.deepEqual(cors.map((rule) => rule.split('\n')[0]), ['/manifest.json', '/mark.svg'])
  for (const rule of cors) assert.match(rule, /Access-Control-Allow-Origin: https:\/\/app\.safe\.global$/m)
  assert.match(rules[0], /^\/\*\n  Content-Security-Policy: frame-ancestors https:\/\/app\.safe\.global$/)
})
