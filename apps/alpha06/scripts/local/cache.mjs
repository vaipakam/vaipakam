import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { mkdir, readFile, writeFile, rename, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { createGunzip, gzipSync, gunzipSync } from 'node:zlib'

export const cacheDir = join(homedir(), '.cache', 'vaipakam', 'alpha06')
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
export function fingerprint(versions, root = process.cwd()) {
  const hash = createHash('sha256').update(JSON.stringify(['alpha06-v1', versions]))
  function include(path) {
    hash.update(JSON.stringify([path, digest(readFileSync(resolve(root, path)))]))
  }
  function tree(path, match) {
    for (const item of readdirSync(resolve(root, path), { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    )) {
      if (item.name.startsWith('.') || ['node_modules', 'out', 'cache', 'broadcast'].includes(item.name)) continue
      const child = join(path, item.name)
      if (item.isDirectory()) tree(child, match)
      else if (match.test(item.name)) include(child)
    }
  }
  for (const path of [
    '../../contracts/src',
    '../../contracts/script',
    '../../contracts/lib',
    '../../contracts/test/mocks',
  ])
    tree(path, /\.sol$/)
  for (const path of [
    '../../packages/anvil-harness/src',
    '../../packages/contracts/src/abis',
    '../../contracts/storage-layout',
  ])
    tree(path, /./)
  for (const path of [
    '../../contracts/foundry.toml',
    '../../contracts/remappings.txt',
    '../../contracts/foundry.lock',
    '../../pnpm-lock.yaml',
    'scripts/seedLocal.ts',
    'src/terms.ts',
  ])
    include(path)
  return hash.digest('hex')
}

export function modes(args) {
  if (
    args.some((x) => !['--fresh', '--check', '--resume'].includes(x)) ||
    (args.includes('--fresh') && args.includes('--resume'))
  )
    throw Error('Usage: pnpm preview:anvil [--fresh | --resume] [--check]')
  return { fresh: args.includes('--fresh'), resume: args.includes('--resume'), check: args.includes('--check') }
}

// Keep deployment addresses and state together. Rename a complete file only after verification.
export function snapshots(key, base = cacheDir) {
  const path = (kind) => join(base, kind + '.snapshot')
  function decode(bytes) {
    const cut = bytes.indexOf(10)
    if (cut < 0 || digest(bytes.subarray(cut + 1)) !== bytes.subarray(0, cut).toString())
      throw Error('snapshot checksum mismatch')
    const split = bytes.indexOf(10, cut + 1)
    const meta = JSON.parse(bytes.subarray(cut + 1, split))
    if (meta.key !== key) throw Error('snapshot inputs changed')
    const raw = gunzipSync(bytes.subarray(split + 1), { maxOutputLength: 128 * 1024 * 1024 })
    const state = JSON.parse(raw)
    if (!state.accounts[meta.artifact.diamond.toLowerCase()]?.code || !state.block.timestamp || !meta.generation)
      throw Error('invalid snapshot')
    return { ...meta, raw, timestamp: BigInt(state.block.timestamp) }
  }
  async function load(kind) {
    return decode(await readFile(path(kind)))
  }
  async function save(kind, artifact, generation, rpc) {
    const state = await compact(Buffer.from((await rpc('anvil_dumpState', [])).slice(2), 'hex'))
    const body = Buffer.concat([Buffer.from(JSON.stringify({ key, artifact, generation }) + '\n'), state])
    const file = path(kind)
    await mkdir(base, { recursive: true, mode: 0o700 })
    const tmp = file + '.' + randomUUID()
    try {
      await writeFile(tmp, Buffer.concat([Buffer.from(digest(body) + '\n'), body]), { mode: 0o600, flag: 'wx' })
      decode(await readFile(tmp))
      await rename(tmp, file)
    } finally {
      await unlink(tmp).catch(() => {})
    }
  }
  return { load, save }
}

// Anvil 1.10.1 emits current state before historical blocks. Stop inflating
// at that boundary to avoid materialising hundreds of MB of deployment traces.
export async function compact(dump) {
  const stream = createGunzip()
  stream.end(dump)
  const marker = Buffer.from(',"blocks":')
  const parts = []
  let length = 0,
    tail = Buffer.alloc(0)
  for await (const chunk of stream) {
    parts.push(chunk)
    const joined = Buffer.concat([tail, chunk])
    const index = joined.indexOf(marker)
    if (index >= 0) {
      const prefix = Buffer.concat(parts).subarray(0, length - tail.length + index)
      return gzipSync(Buffer.concat([prefix, Buffer.from(',"blocks":[],"transactions":[],"historical_states":null}')]))
    }
    length += chunk.length
    if (length > 128 * 1024 * 1024) break
    tail = joined.subarray(-marker.length)
  }
  throw Error('Unsupported Anvil state format')
}
