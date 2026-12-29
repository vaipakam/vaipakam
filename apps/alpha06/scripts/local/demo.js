const clock = Date.now.bind(Date),
  delta = window.sandboxTime - clock()
Date.now = () => clock() + delta
const listeners = new Map()
let connected = false
window.demo = {
  on(key, f) {
    if (!listeners.has(key)) listeners.set(key, new Set())
    listeners.get(key).add(f)
    return this
  },
  removeListener(key, f) {
    listeners.get(key)?.delete(f)
    return this
  },
  async request({ method, params = [] }) {
    if (method === 'eth_chainId') return '0x14a34'
    if (method === 'eth_requestAccounts' || method === 'wallet_requestPermissions') {
      connected = true
      return method === 'eth_requestAccounts' ? [window.localAddress] : [{ parentCapability: 'eth_accounts' }]
    }
    if (method === 'eth_accounts') return connected ? [window.localAddress] : []
    if (method === 'wallet_revokePermissions') {
      connected = false
      return null
    }
    if (method === 'wallet_getPermissions') return connected ? [{ parentCapability: 'eth_accounts' }] : []
    if (method === 'wallet_switchEthereumChain' && Number(params[0].chainId) === 84532) return null
    if (method === 'eth_sendTransaction' || method === 'eth_signTypedData_v4') {
      if (
        !connected ||
        !confirm(
          'Anvil test wallet only\n\n' +
            (method === 'eth_sendTransaction'
              ? 'Confirm simulated transaction to ' + params[0].to
              : 'Sign this simulated request') +
            '?\nNo real funds will move.',
        )
      )
        throw Object.assign(Error('Cancelled'), { code: 4001 })
    }
    const resp = await fetch('/rpc/84532', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Demo': '__LOCAL_SESSION__' },
      body: JSON.stringify({ method, params, id: 1, jsonrpc: '2.0' }),
    })
    const r = await resp.json()
    if (r.error) throw Object.assign(new Error(r.error.message), r.error)
    return r.result
  },
}
document.addEventListener(
  'click',
  (e) => {
    const a = e.target.closest('a')
    if (a && a.href && new URL(a.href).origin !== location.origin) {
      e.preventDefault()
      alert('External links are disabled in this local Anvil preview.')
    }
  },
  true,
)
