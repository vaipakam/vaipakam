// Compare both input and output layouts against the application surface.
// Usage: node scripts/contractAudit.mjs <base git ref>
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import ts from 'typescript'
import { formatAbiItem } from 'viem/utils'
const ref = process.argv[2]
if (!ref || !/^[\w./-]+$/.test(ref) || ref.startsWith('-')) throw Error('Supply a base revision')
const list = 'packages/contracts/src/diamondAbi.json'
const before = JSON.parse(execFileSync('git', ['show', ref + ':' + list], { maxBuffer: 5e6 }))
const after = JSON.parse(fs.readFileSync('../../' + list))
const names = new Map()
for (const dir of ['src', 'scripts']) {
  for (const file of fs
    .readdirSync(dir, { recursive: true })
    .filter((f) => /\.[mt]sx?$/.test(f) && f !== 'contractAudit.mjs')) {
    const path = dir + '/' + file
    const ast = ts.createSourceFile(path, fs.readFileSync(path, 'utf8'), ts.ScriptTarget.Latest)
    function visit(node) {
      if (ts.isStringLiteralLike(node)) {
        const name = node.text.match(/^(?:(?:event|error|function) )?(\w+)(?:\(|$)/)?.[1]
        if (name) {
          if (!names.has(name)) names.set(name, new Set())
          names.get(name).add(path)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(ast)
  }
}
function shape(p) {
  return [p.name, p.type, p.indexed, p.components?.map(shape)]
}
const counts = { read: 0, write: 0, event: 0, error: 0 }
const seen = new Set()
for (const item of before) {
  if (!names.has(item.name) || !['function', 'event', 'error'].includes(item.type)) continue
  const key = item.type + formatAbiItem(item)
  if (seen.has(key)) continue
  seen.add(key)
  const category =
    item.type === 'function' ? (['view', 'pure'].includes(item.stateMutability) ? 'read' : 'write') : item.type
  counts[category]++
  const candidates = after.filter((x) => x.type === item.type && x.name === item.name)
  const current = candidates.find((x) => formatAbiItem(x) === formatAbiItem(item))
  const reason = !candidates.length
    ? 'removed'
    : !current
      ? 'signature'
      : JSON.stringify(item.outputs?.map(shape)) !== JSON.stringify(current.outputs?.map(shape))
        ? 'returns'
        : JSON.stringify(item.inputs.map(shape)) !== JSON.stringify(current.inputs.map(shape))
          ? 'fields'
          : item.stateMutability !== current.stateMutability
            ? 'mutability'
            : ''
  if (reason) console.log(category, item.name, reason, [...names.get(item.name)].join(', '))
}
console.log('Unique literal references, including test scripts', counts)
