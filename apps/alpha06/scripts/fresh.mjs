import { mineFixtureBlocks } from './fixtureBlocks.mjs'
import { createPublicClient, http } from 'viem'
import { registeredActions, registrationReport } from './deploymentActions.mjs'
import { verifyCases } from './rehearsalMatrix.mjs'
import { ScenarioChain } from '@vaipakam/anvil-harness/scenarioChain'
import { termsHash } from '../src/terms.ts'
// Run with the workspace harness's TS loader. No production RPCs, deployments or keys.
import { spawnAnvil } from '@vaipakam/anvil-harness/process'
import {
  deployFromSource,
  proveFixtureCollateral,
  bundleWith,
  stampFixtureConfidence,
} from '@vaipakam/anvil-harness/fixture'
import { build } from 'vite'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { visit } from './browser.mjs'
import assert from 'node:assert/strict'
process.chdir(fileURLToPath(new URL('..', import.meta.url)))
const collateral = process.argv.includes('--collateral')
const rentals = process.argv.includes('--rentals')
const joint = process.argv.includes('--joint')
const chainId = joint ? 421614 : 84532
const url = joint ? 'http://127.0.0.1:8551' : 'http://127.0.0.1:8548'
const tmp = await mkdtemp(join(tmpdir(), 'alpha06-fresh-'))
const node = await spawnAnvil({ url, chainId: 31337, genesisNumber: 2_000_000, gasLimit: 60_000_000 })
const original = globalThis.fetch
try {
  globalThis.fetch = (input, init) => {
    if (new URL(input instanceof Request ? input.url : input).origin !== url) throw Error('External network disabled')
    return original(input, init)
  }
  await mineFixtureBlocks(node.control)
  const { diamond, artifact, adminKey } = await deployFromSource(url,{presentAs:chainId})
  const client = createPublicClient({ transport: http(url, { retryCount: 0 }) })
  const blockNumber = await client.getBlockNumber()
  const routes = registrationReport(await registeredActions(client, diamond, blockNumber))
  console.log('Local Anvil', blockNumber, routes.summary)
  assert.ok(routes.complete, routes.summary)
  const tokens = await proveFixtureCollateral(url, diamond, artifact)
  const sc = new ScenarioChain(node, { diamond, artifact, adminKey, confident: tokens }, chainId)
  await sc.diamondWrite('admin', 'publishTos', [1, termsHash])
  await sc.diamondWrite('admin', 'setLenderIntentEnabled', [true])
  await sc.diamondWrite('admin', 'setInstantMarketEnabled', [true])
  console.log('Local deployment ready', diamond)
  if (rentals || collateral) assert.match(artifact.testnetMocks.rentalNft, /^0x[0-9a-f]{40}$/i)
  const file = join(tmp, 'deployments.json')
  const local = bundleWith(artifact)
  if (joint) {
    local[chainId] = {...artifact,chainId,chainSlug:'arbitrum-sepolia'}
    process.env.VITE_DEFAULT_CHAIN_ID = String(chainId)
  }
  await writeFile(file, JSON.stringify(local))
  // Alpha06 imports the JSON subpath directly. Alias only in these temporary builds.
  const config = {
    configFile: false,
    logLevel: 'error',
    resolve: { alias: { '@vaipakam/contracts/deployments.json': file } },
  }
  const bundle = join(tmp, 'site')
  await build({ ...config, build: { outDir: bundle, target: 'es2022' } })
  const output = await build({
    ...config,
    define: { __ALPHA06_ANVIL_BATCH__: 'true' },
    build: {
      target: 'node22',
      write: false,
      lib: { entry: 'scripts/freshJourney.ts', formats: ['es'] },
      rolldownOptions: { external: ['node:assert/strict'], output: { codeSplitting: false } },
    },
  })
  const script = join(tmp, 'journey.mjs')
  await writeFile(script, output[0].output[0].code)
  const { run } = await import(pathToFileURL(script).href)
  const completed = []
  const owners = new Map()
  await run(
    url,
    diamond,
    () => stampFixtureConfidence(url, diamond, tokens),
    async (stage, session, fixture) => {
      if (joint && stage !== 'freshJoint') return
      if (stage === 'freshJoint') owners.set(session.account,'borrower')
      if (stage === 'freshTerms') owners.set(session.account, fixture.id === 0 ? 'lender' : 'borrower')
      if (stage === 'rentalListing' || stage === 'rentalOwner' || stage === 'supplyRental')
        owners.set(session.account, 'owner')
      if (stage === 'rentalRequest' || stage === 'renter' || stage === 'takeRental')
        owners.set(session.account, 'renter')
      if (stage === 'freshLend' || stage === 'nftLend' || stage === 'lendTake') owners.set(session.account, 'lender')
      if (stage === 'freshBorrow' || stage === 'nftRequest' || stage === 'pledgeTake')
        owners.set(session.account, 'borrower')
      if (stage === 'multiBorrower') owners.set(session.account, 'borrower')
      if (stage === 'multiLender') owners.set(session.account, 'lender')
      if (stage === 'multiRenter') owners.set(session.account, 'renter')
      if (stage === 'multiOwner') owners.set(session.account, 'owner')
      assert.ok(owners.has(session.account))
      const side = owners.get(session.account)
      for (const theme of ['dark', 'light'])
        for (const width of [1366, 390]) {
          const id = await node.control.rpc('evm_snapshot')
          try {
            await visit(bundle, stage, session, {
              ...fixture,
              width,
              theme,
              captureRole: side,
              fixtureDiamond: diamond,
              fixtureTokens: artifact.testnetMocks,
            })
          } finally {
            assert.ok(await node.control.rpc('evm_revert', [id]))
          }
          const key = [stage, side, width, theme].join('-')
          completed.push(key)
          console.log('Rehearsal passed', key)
        }
    },
    rentals,
    collateral,
    joint,
  )
  if (joint) {
    assert.deepEqual(completed.sort(), ['dark','light'].flatMap(theme => [390,1366].map(width => 'freshJoint-borrower-'+width+'-'+theme)).sort())
    console.log('Verified joint browser cases', completed.length)
  } else if (collateral || rentals) {
    const expected = []
    for (const [stage, side] of collateral
      ? [
          ['multiBorrower', 'borrower'],
          ['multiLender', 'lender'],
          ['nftLend', 'lender'],
          ['pledgeTake', 'borrower'],
          ['nftRequest', 'borrower'],
          ['protectedTransfer', 'borrower'],
          ['lendTake', 'lender'],
          ['pledger', 'borrower'],
          ['nftLender', 'lender'],
          ['pledgeGrace', 'borrower'],
          ['pledgeLate', 'lender'],
          ['noPayout', 'borrower'],
          ['defaultClaim', 'lender'],
          ['pledgeReturn', 'borrower'],
          ['proceeds', 'lender'],
        ]
      : [
          ['multiRenter', 'renter'],
          ['multiOwner', 'owner'],
          ['rentalCharge', 'owner'],
          ['rentalLate', 'renter'],
          ['rentalGrace', 'renter'],
          ['rentalRefund', 'renter'],
          ['rentalClaim', 'owner'],
          ['supplyRental', 'owner'],
          ['takeRental', 'renter'],
          ['rentalListing', 'owner'],
          ['rentalRequest', 'renter'],
          ['rentalOwner', 'owner'],
          ['renter', 'renter'],
        ])
      for (const theme of ['dark', 'light'])
        for (const width of [1366, 390]) expected.push([stage, side, width, theme].join('-'))
    assert.deepEqual(completed.sort(), expected.sort())
    console.log(collateral ? 'Verified collateral browser cases' : 'Verified rental browser cases', completed.length)
  } else console.log('Verified browser cases', verifyCases(completed))
} finally {
  globalThis.fetch = original
  await node.stop()
  await rm(tmp, { recursive: true, force: true })
}
