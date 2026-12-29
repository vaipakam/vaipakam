import { randomUUID } from 'node:crypto'
import { fingerprint, modes, snapshots } from './cache.mjs'
import { execFileSync } from 'node:child_process'
import { access, constants, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { spawnAnvil } from '@vaipakam/anvil-harness/process'
import {
  deployFromSource,
  proveFixtureCollateral,
  stampFixtureConfidence,
  bundleWith,
} from '@vaipakam/anvil-harness/fixture'
import { ScenarioChain } from '@vaipakam/anvil-harness/scenarioChain'
import { termsHash } from '../../src/terms.ts'
import { build } from 'vite'

process.chdir(fileURLToPath(new URL('../..', import.meta.url)))
const url = 'http://127.0.0.1:8545',
  web = 'http://127.0.0.1:4317'
const { fresh, resume, check } = modes(process.argv.slice(2))
const versions = []
for (const port of [8545, 4317])
  await new Promise((ok, fail) => {
    const probe = createServer()
    probe.once('error', () =>
      fail(
        Error(
          'Port ' +
            port +
            ' unavailable. Stop the conflicting server first if disposable. This command starts both services.',
        ),
      ),
    )
    probe.listen(port, '127.0.0.1', () => probe.close(ok))
  })
for (const name of ['anvil', 'forge']) {
  const version = execFileSync(name, ['--version'], { encoding: 'utf8' })
  versions.push(version)
  if (!/\b1\.10\.1\b/.test(version))
    throw Error(
      'Found ' +
        version.split('\n')[0] +
        '. Select Foundry 1.10.1 for both anvil and forge. Run foundryup --install v1.10.1 and check both versions.',
    )
}
const original = globalThis.fetch
globalThis.fetch = (input, init) => {
  const target = new URL(input instanceof Request ? input.url : input)
  if (![url, web].includes(target.origin)) throw Error('Only local preview connections allowed')
  return original(input, { ...init, redirect: 'error' })
}
// Never fall through to a system executable without the private cache and no-CORS wrapper.
const dir = await mkdtemp(join(tmpdir(), 'alpha06-preview-'))
const bin = fileURLToPath(new URL('../rehearsal-bin/', import.meta.url))
await access(join(bin, 'anvil'), constants.X_OK)
process.env.ALPHA06_ORIGINAL_PATH = process.env.PATH
process.env.ALPHA06_ANVIL_RUN = dir
process.env.ALPHA06_PREVIEW_LOCAL = '1'
process.env.PATH = bin + ':' + process.env.PATH
let node, server, timer
const stopped = Promise.withResolvers()
for (const signal of ['SIGHUP', 'SIGINT', 'SIGTERM'])
  process.once(signal, () => {
    stopped.resolve()
    void node?.stop()
  })

const cache = snapshots(fingerprint(versions))
const file = join(dir, 'deployments.json')
const config = {
  configFile: false,
  envFile: false,
  logLevel: 'error',
  resolve: { alias: { '@vaipakam/contracts/deployments.json': file } },
}

async function spawn(saved) {
  const options = { url, chainId: 31337, genesisNumber: 2000000 }
  if (saved) {
    options.loadStatePath = join(dir, 'state.json')
    options.chainId = 84532
    delete options.genesisNumber
    await writeFile(options.loadStatePath, saved.raw, { mode: 0o600 })
  }
  node = await spawnAnvil(options)
  if (saved) {
    const block = await node.control.rpc('eth_getBlockByNumber', ['latest', false])
    assert.equal(BigInt(block.timestamp), saved.timestamp)
    await node.control.rpc('evm_setNextBlockTimestamp', [Number(saved.timestamp) + 1])
    await node.control.rpc('evm_mine')
  }
}
async function seed() {
  await node.control.rpc('anvil_mine', ['0x400', '0x1'])
  const { diamond, artifact, adminKey } = await deployFromSource(url)
  const tokens = await proveFixtureCollateral(url, diamond, artifact)
  const sc = new ScenarioChain(node, { diamond, artifact, adminKey, confident: tokens }, 84532)
  await sc.diamondWrite('admin', 'publishTos', [1, termsHash])
  await sc.diamondWrite('admin', 'setLenderIntentEnabled', [true])
  await sc.diamondWrite('admin', 'setInstantMarketEnabled', [true])
  await writeFile(file, JSON.stringify(bundleWith(artifact)))
  const output = await build({
    ...config,
    build: {
      target: 'node22',
      write: false,
      lib: { entry: 'scripts/seedLocal.ts', formats: ['es'] },
      rolldownOptions: { external: ['node:assert/strict'], output: { codeSplitting: false } },
    },
  })
  const script = join(dir, 'seed.mjs')
  await writeFile(script, output[0].output[0].code)
  const { run } = await import(pathToFileURL(script).href)
  const accounts = await run(url, diamond, () => stampFixtureConfidence(url, diamond, tokens))
  for (const account of accounts) await node.control.rpc('anvil_stopImpersonatingAccount', [account])

  return artifact
}
async function verify(artifact, session) {
  const accounts = await node.control.rpc('eth_accounts')
  const { market } = await import('./data.mjs')
  const data = market(url, accounts, artifact)
  const book = await data.readBook()

  if (!session) {
    assert.deepEqual(book.stats, { lending: 15, borrowing: 15, rules: 10, funded: '2500' })
    assert.equal(book.capacity(7).lenders, 5)
    assert.equal(book.capacity(7).total, String(2500n * 10n ** 18n))
  }
  return { data, book }
}
try {
  let baseline, session
  if (!fresh) {
    try {
      baseline = await cache.load('baseline')
    } catch (err) {
      if (resume)
        throw Error('Cannot resume without a valid matching baseline. Run pnpm preview:anvil to start clean.', {
          cause: err,
        })
      console.log('Building a clean Anvil market.', err.code === 'ENOENT' ? 'No cached baseline.' : err.message)
    }
  }
  if (resume) {
    session = await cache.load('session').catch((err) => {
      throw Error('No usable saved session. Start without --resume and make a wallet transaction first.', {
        cause: err,
      })
    })
    if (session.generation !== baseline.generation)
      throw Error('Session belongs to an older deployment. Start without --resume.')
  }
  if (!baseline) {
    await spawn()
    const artifact = await seed()
    await verify(artifact, false)
    console.log('Saving verified baseline…')
    await cache.save('baseline', artifact, randomUUID(), node.control.rpc)
    baseline = await cache.load('baseline')
    await node.stop()
  }
  const saved = session ?? baseline
  await spawn(saved)
  node.child.once('exit', () => stopped.resolve())
  await writeFile(file, JSON.stringify(bundleWith(saved.artifact)))
  const { data, book } = await verify(saved.artifact, session)
  console.log(session ? 'Resumed saved Anvil session.' : 'Loaded clean Anvil baseline.')
  let pending = Promise.resolve()
  function checkpoint() {
    pending = pending
      .then(() => cache.save('session', saved.artifact, saved.generation, node.control.rpc))
      .then(() => console.log('Session saved.'))
      .catch((err) => console.error('Session save failed:', err.message))
    return pending
  }
  const site = join(dir, 'site')
  const { preview } = await import('./build.mjs')
  await preview(config, site)
  const { serve } = await import('./server.mjs')
  server = await serve(data, site, checkpoint)
  await new Promise((ok, fail) => server.once('error', fail).listen(4317, '127.0.0.1', ok))
  assert.equal((await (await fetch(web + '/api/market')).json()).offers.length, book.orders.length)
  const refusal = await fetch(web + '/rpc/84532', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 1, method: 'anvil_nodeInfo', params: [] }),
  })
  assert.equal((await refusal.json()).error.code, -32601)
  assert.equal((await fetch(web + '/rules', { headers: { origin: 'https://example.invalid' } })).status, 403)
  console.log(
    'Verified ' +
      book.orders.length +
      ' orders and ' +
      book.stats.rules +
      ' rules. Open ' +
      web +
      '/ and select mUSDC / mWETH. Ctrl+C stops both services.',
  )
  if (!check) {
    timer = setInterval(() => node.control.rpc('evm_mine', []).catch(() => stopped.resolve()), 15000)
    await stopped.promise
  }
} finally {
  clearInterval(timer)
  server?.close()
  await node?.stop()
  await rm(dir, { recursive: true, force: true })
}
