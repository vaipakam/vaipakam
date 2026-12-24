// Verify actual production chunks. bootstrap imports main after checking browser
// storage, so both are part of startup even though main is a dynamic import.
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { build } from 'vite'

const result = await build({ logLevel: 'error', build: { write: false } })
const chunks = result.output.filter(file => file.type === 'chunk')
const byName = new Map(chunks.map(chunk => [chunk.fileName, chunk]))
const initial = new Set()
function visit(chunk) {
  if (initial.has(chunk)) return
  initial.add(chunk)
  for (const name of chunk.imports) if (byName.has(name)) visit(byName.get(name))
}
const contains = (chunk, name) => chunk.moduleIds.some(id => id.replaceAll('\\', '/').endsWith('/src/' + name))
for (const name of ['bootstrap.ts', 'main.tsx']) {
  const entry = chunks.find(chunk => contains(chunk, name))
  assert.ok(entry, 'Missing startup module ' + name)
  visit(entry)
}
for (const name of ['transactionText.ts', 'advancedText.ts', 'repaymentCopy.ts']) {
  const providers = chunks.filter(chunk => contains(chunk, name))
  assert.ok(providers.length, 'Missing transaction copy ' + name)
  assert.ok(providers.every(chunk => !initial.has(chunk)), name + ' loaded at startup')
}
const dialogModules = chunks.filter(chunk => chunk.moduleIds.some(
  id => id.replaceAll('\\', '/').includes('/node_modules/connectkit/'),
))
assert.ok(dialogModules.length, 'Missing ConnectKit picker')
assert.ok(dialogModules.every(chunk => !initial.has(chunk)), 'ConnectKit loaded while browsing')
assert.ok([...initial].some(chunk => contains(chunk, 'explicitWallet.ts')), 'Missing selection guard at startup')
const total = size => [...initial].reduce((sum, chunk) => sum + size(chunk.code), 0)
console.log('Startup JavaScript bytes', total(code => Buffer.byteLength(code)), 'gzip', total(code => gzipSync(code).length))
