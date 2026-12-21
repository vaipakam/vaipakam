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
const rpc = process.env.BASE_SEPOLIA_RPC_URL
delete process.env.BASE_SEPOLIA_RPC_URL
if (!rpc) throw Error('Set BASE_SEPOLIA_RPC_URL to a Base Sepolia archive endpoint')
const recent = process.argv.includes('--recent')
if (recent && process.argv.includes('--browser')) throw Error('Browser fixtures require the pinned regression block')
const cache = await forkCache({
  recent,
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
console.log(recent ? 'Recent finalized fork' : 'Regression fork', Number(cache.block.number), cache.block.hash)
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
      '3',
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
    await smoke(url, cache.block)
  } else {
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
      await run(url, visit)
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
