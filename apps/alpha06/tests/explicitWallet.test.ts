import { rememberWallet, returningWallet, restoreSelection, requireWalletSelection } from '../src/explicitWallet.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createConfig, http } from 'wagmi'
import { connect, disconnect, getAccount } from 'wagmi/actions'
import { baseSepolia } from 'wagmi/chains'
import { injected } from 'wagmi/connectors'

const first = '0x1111111111111111111111111111111111111111'
const second = '0x2222222222222222222222222222222222222222'

function extension(id: string) {
  const provider = {
    on() {},
    removeListener() {},
    async request({ method }: { method: string }) {
      if (method === 'eth_chainId') return '0x14a34'
      if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [first]
      throw Error(method)
    },
  }
  return injected({ target: { id, name: id, provider }, shimDisconnect: false })
}

test('only explicit picker connections can activate an extension, including after disconnect', async (t) => {
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {} })
  t.after(() => Reflect.deleteProperty(globalThis, 'window'))
  const config = createConfig({
    chains: [baseSepolia],
    connectors: [extension('chosen'), extension('other')],
    transports: { [baseSepolia.id]: http() },
    storage: null,
    multiInjectedProviderDiscovery: false,
  })
  requireWalletSelection(config)
  const [chosen, other] = config.connectors
  const unsolicited = () => other.emitter.emit('connect', { accounts: [second], chainId: baseSepolia.id })
  unsolicited()
  assert.equal(getAccount(config).status, 'disconnected')
  await connect(config, { connector: chosen })
  unsolicited()
  assert.equal(getAccount(config).connector?.uid, chosen.uid)
  chosen.emitter.emit('change', { accounts: [second] })
  assert.equal(getAccount(config).address, second)
  await disconnect(config)
  chosen.emitter.emit('connect', { accounts: [first], chainId: baseSepolia.id })
  assert.equal(getAccount(config).status, 'disconnected')
  await connect(config, { connector: other })
  assert.equal(getAccount(config).connector?.uid, other.uid)
  other.emitter.emit('disconnect')
  unsolicited()
  assert.equal(getAccount(config).status, 'disconnected')
})

test('restore only a unique remembered connector and forget it on disconnect', async t => {
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {} })
  t.after(() => Reflect.deleteProperty(globalThis, 'window'))
  const storage = new Map<string, string>()
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
    getItem: (key: string) => storage.get(key),
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  } })
  t.after(() => Reflect.deleteProperty(globalThis, 'sessionStorage'))
  const config = createConfig({
    chains: [baseSepolia], connectors: [extension('chosen'), extension('other')],
    transports: { [baseSepolia.id]: http() }, storage: null, multiInjectedProviderDiscovery: false,
  })
  assert.equal(returningWallet(config), undefined)
  rememberWallet('missing', first)
  assert.equal(returningWallet(config), undefined)
  rememberWallet('other', second)
  assert.equal(returningWallet(config)?.connector.uid, config.connectors[1].uid)
  assert.equal(returningWallet(config)?.address, second)
  assert.equal(await restoreSelection(config), false, 'different authorized account')
  rememberWallet()
  assert.equal(returningWallet(config), undefined)
  requireWalletSelection(config)
  const [chosen, other] = config.connectors
  config._internal.connectors.setState([other])
  rememberWallet('chosen', first)
  const late = restoreSelection(config)
  config._internal.connectors.setState([other, chosen])
  assert.equal(await late, true)
  assert.equal(getAccount(config).connector?.uid, chosen.uid)
  await disconnect(config)
  let release!: (ok: boolean) => void
  chosen.isAuthorized = () => new Promise(resolve => { release = resolve })
  assert.equal(await restoreSelection(config, 20), false)
  await connect(config, { connector: other })
  release(true)
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(getAccount(config).connector?.uid, other.uid)
})
