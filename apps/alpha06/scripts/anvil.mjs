// Run one isolated fork. Only the read relay sees the upstream URL.
import { forkCache } from './forkCache.mjs'
import { smoke } from './recent.mjs'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { build } from 'vite'
import { cp, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
const archiveFetch = globalThis.fetch
const sources = { 84532: 'BASE_SEPOLIA_RPC_URL', 97: 'BNB_TESTNET_RPC_URL', 421614: 'ARB_SEPOLIA_RPC_URL' }
const args = process.argv.slice(2).filter((s) => s.startsWith('--chain'))
if (args.length && (args.length !== 1 || !/^--chain=(84532|421614|97)$/.test(args[0])))
  throw Error('Specify one supported --chain=ID')
const chain = Number(args[0]?.split('=')[1] ?? 84532)
const rpc = process.env[sources[chain]]
for (const name of Object.values(sources)) delete process.env[name]
if (!rpc) throw Error('Set ' + sources[chain] + ' to an archive endpoint')
const evaluate = process.argv.includes('--candidate')
const recent = process.argv.includes('--recent')
if (process.argv.includes('--visuals') && (!recent || chain === 84532))
  throw Error('Visual matrix requires a recent fork of chain 97 or 421614')
if (evaluate && !process.argv.includes('--browser')) throw Error('Candidate requires browser coverage')
if (recent && process.argv.includes('--browser')) throw Error('Browser fixtures require the pinned regression block')
const cache = await forkCache({
  recent,
  evaluate,
  chain,
  async read(request) {
    try {
      const upstream = await archiveFetch(rpc, {
        method: 'POST',
        redirect: 'error',
        body: JSON.stringify(request),
        headers: { 'content-type': 'application/json' },
        signal: AbortSignal.timeout(30000),
      })
      if (upstream.ok) return await upstream.json()
    } catch {}
    throw Error('Archive request failed. Check quota and historical access.')
  },
})
console.log(evaluate ? 'Candidate only, not release evidence' : recent ? 'Recent finalized fork' : 'Regression fork', Number(cache.block.number), cache.block.hash)
const token = '/' + randomUUID()
const relay = createServer(async (req, res) => {
  try {
    if (req.method !== 'POST' || req.url !== token) throw Error()
    let body = ''
    for await (const chunk of req) body += chunk
    const response = await cache.relay(JSON.parse(body))
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(response))
  } catch {
    res.writeHead(502)
    res.end()
  }
})
async function listen(server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server.address().port
}
const tmp = await mkdtemp(join(tmpdir(), 'alpha06-'))
let child,
  ready = false
try {
  const upstream = await listen(relay)
  const probe = createServer()
  const port = await listen(probe)
  await new Promise((r) => probe.close(r))
  child = spawn(
    'anvil',
    [
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
      '--fork-url',
      'http://127.0.0.1:' + upstream + token,
      '--fork-block-number',
      String(Number(cache.block.number)),
      '--accounts',
      '4',
      '--mnemonic-random',
      '12',
      '--silent',
      '--no-rate-limit',
    ],
    { env: { PATH: process.env.PATH, HOME: tmp }, stdio: 'ignore' },
  )
  child.on('error', () => console.error('Install Anvil on PATH'))
  const url = 'http://127.0.0.1:' + port
  for (let n = 0; n < 100; n++) {
    if (child.exitCode !== null) throw Error('Anvil failed to start. Check archive support.')
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ method: 'web3_clientVersion', jsonrpc: '2.0', params: [], id: 1 }),
      })
      if (/anvil/i.test((await r.json()).result)) {
        ready = true
        break
      }
    } catch {}
    await sleep(200)
  }
  if (!ready) throw Error('Local Anvil did not start')
  if (recent) {
    await smoke(url, cache.block, chain)
    if (process.argv.includes('--visuals')) await (await import('./visuals.mjs')).visuals(url, chain, cache.block)
  } else {
    if (evaluate) await smoke(url, cache.block, chain)
    const out = await build({
      configFile: false,
      logLevel: 'error',
      build: {
        target: 'node22',
        write: false,
        lib: { entry: 'scripts/rehearsal.ts', formats: ['es'], fileName: 'rehearsal' },
        minify: false,
        rolldownOptions: { external: ['node:assert/strict'], output: { codeSplitting: false } },
      },
    })
    const code = out[0].output[0].code
    const { writeFile } = await import('node:fs/promises')
    const file = join(tmp, 'run.mjs')
    await writeFile(file, code)
    const { run } = await import(pathToFileURL(file).href)
    // Keep the app's optional indexer checks offline during the rehearsal.
    globalThis.fetch = async (input, init) => {
      const target = new URL(input instanceof Request ? input.url : input)
      if (target.origin !== url) throw Error('External service unavailable during fork tests')
      return archiveFetch(input, init)
    }
    try {
      let visit
      if (process.argv.includes('--browser')) {
        // Keep lazy chunks from the same build even if dist is rebuilt during a long rehearsal.
        const bundle = join(tmp, 'dist')
        await cp('dist', bundle, { recursive: true })
        visit = (await import('./browser.mjs')).visit.bind(null, bundle)
      }
      try {
        await run(url, visit, cache.block.number, cache.block.hash, evaluate)
      } catch (error) {
        // Preserve only verified, immutable archive reads even for a rejected candidate.
        if (evaluate) await cache.verify()
        throw error
      }
    } finally {
      globalThis.fetch = archiveFetch
    }
  }
  await cache.verify()
} finally {
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, 'exit')
    child.kill()
    await exited
  }
  relay.close()
  cache.close()
  console.log('Historical cache hits', cache.stats.hits, '· Archive requests', cache.stats.upstream)
  await rm(tmp, { recursive: true, force: true })
}

// Module evaluation reaches this point only after rollback, archive verification and cleanup.
export const verifiedFork = !evaluate && !recent && chain === 84532 && process.argv.includes('--browser')
  ? { number: cache.block.number, hash: cache.block.hash }
  : undefined
