// Run one isolated historical rehearsal. Only the read relay sees the upstream URL.
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { build } from 'vite'
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
const archiveFetch = globalThis.fetch
const rpc = process.env.BASE_SEPOLIA_RPC_URL
delete process.env.BASE_SEPOLIA_RPC_URL
if (!rpc) throw Error('Set BASE_SEPOLIA_RPC_URL to a Base Sepolia archive endpoint')
const token = '/' + randomUUID()
const relay = createServer(async (req, res) => {
  try {
    if (req.method !== 'POST' || req.url !== token) throw Error()
    let body = ''
    for await (const chunk of req) body += chunk
    if (
      ![JSON.parse(body)]
        .flat()
        .every((x) =>
          /^eth_(chainId|blockNumber|get(BlockByNumber|BlockByHash|StorageAt|Balance|TransactionCount|Code|Proof|TransactionByHash|TransactionReceipt))$/.test(
            x.method,
          ),
        )
    )
      throw Error()
    const upstream = await archiveFetch(rpc, {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/json' },
      signal: AbortSignal.timeout(30000),
    })
    if (!upstream.ok) throw Error()
    res.setHeader('Content-Type', 'application/json')
    res.end(await upstream.text())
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
      '73702120',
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
    const code = process.argv.includes("--upgrade") ? {} : undefined
    if (code) {
      for (const name of ["ClaimFacet","StandingInstructionFacet","StandingInstructionPlanFacet"]) {
        const artifact = JSON.parse(await readFile("../../contracts/out/" + name + ".sol/" + name + ".json", "utf8"))
        code[name] = artifact.deployedBytecode.object
      }
    }
    await run(url, visit, code)
  } finally {
    globalThis.fetch = archiveFetch
  }
} finally {
  if (child?.pid && child.exitCode === null) {
    const exited = once(child, 'exit')
    child.kill()
    await exited
  }
  relay.close()
  await rm(tmp, { recursive: true, force: true })
}
