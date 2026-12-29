import { createServer } from 'node:http'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { formatEther, parseAbi, getContractAddress, pad } from 'viem'
import { randomBytes } from 'node:crypto'
export async function serve({ address, targets, readBook, client, url }, site, checkpoint) {
  const auth = randomBytes(24).toString('hex')
  const enc = (x) => JSON.stringify(x, (k, v) => (typeof v === 'bigint' ? String(v) : v))
  const send = async (method, params = []) => client.request({ method, params })
  if (!/anvil/i.test(await send('web3_clientVersion')) || (await client.getChainId()) !== 84532)
    throw Error('Wrong chain')
  await send('anvil_impersonateAccount', [address])
  const beacon = await client.readContract({
    address: targets[0],
    abi: parseAbi(['function getVaultBeacon() view returns(address)']),
    functionName: 'getVaultBeacon',
  })
  const hash = await client.readContract({
    address: beacon,
    abi: parseAbi(['function PROXY_INIT_CODE_HASH() view returns(bytes32)']),
    functionName: 'PROXY_INIT_CODE_HASH',
  })
  const vault = getContractAddress({
    opcode: 'CREATE2',
    from: targets[0],
    salt: pad(address, { size: 32 }),
    bytecodeHash: hash,
  }).toLowerCase()
  const start = Number((await client.getBlock()).timestamp)
  await send('evm_setNextBlockTimestamp', [start + 1])
  await send('evm_mine')
  let cache = await readBook(),
    updated = Date.now(),
    loading
  console.log('Local market ready', cache.stats)
  async function book() {
    if (Date.now() - updated < 4000) return cache
    if (!loading)
      loading = readBook()
        .then((b) => {
          cache = b
          updated = Date.now()
          return b
        })
        .finally(() => {
          loading = null
        })
    return loading
  }
  const reads = new Set(
    'eth_chainId net_version eth_call eth_estimateGas eth_gasPrice eth_maxPriorityFeePerGas eth_feeHistory eth_blockNumber eth_getCode eth_getBalance eth_getBlockByNumber eth_getBlockByHash eth_getTransactionReceipt eth_getTransactionCount eth_getTransactionByHash eth_getLogs eth_getStorageAt'.split(
      ' ',
    ),
  )
  async function request(q, local) {
    const { id, method, params = [] } = q
    const response = { id, jsonrpc: '2.0' }
    try {
      if (!Array.isArray(params)) throw Error()
      if (local && method === 'eth_sendTransaction') {
        const tx = params[0]
        if (
          tx.from.toLowerCase() !== address.toLowerCase() ||
          !targets.includes(tx.to.toLowerCase()) ||
          BigInt(tx.value || 0) !== 0n ||
          Number(tx.chainId ?? 84532) !== 84532 ||
          tx.authorizationList
        )
          throw Error()
        const safe = { from: address, to: tx.to, data: tx.data }
        safe.gas = '0x' + ((BigInt(await send('eth_estimateGas', [safe])) * 12n) / 10n + 20000n).toString(16)
        response.result = await send(method, [safe])
        await checkpoint()
        updated = 0
      } else if (local && method === 'eth_signTypedData_v4') {
        const typed = typeof params[1] === 'string' ? JSON.parse(params[1]) : params[1]
        if (
          params[0].toLowerCase() !== address.toLowerCase() ||
          Number(typed.domain.chainId) !== 84532 ||
          ![vault, targets[0]].includes(typed.domain.verifyingContract.toLowerCase())
        )
          throw Error()
        response.result = await send(method, params)
      } else if (reads.has(method)) {
        const r = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: enc({ id: 1, jsonrpc: '2.0', method, params }),
        })
        const body = await r.json()
        if (body.error) response.error = body.error
        else response.result = body.result
      } else throw Error()
    } catch {
      console.log('Rejected', String(method).slice(0, 50))
      response.error = { code: -32601, message: 'Unavailable in this Anvil preview' }
    }
    return response
  }
  const page = readFileSync(join(site, 'index.html'), 'utf8')
  return createServer(async (req, res) => {
    if (
      req.headers.host !== '127.0.0.1:4317' ||
      (req.headers.origin && req.headers.origin !== 'http://127.0.0.1:4317') ||
      (req.headers['sec-fetch-site'] === 'cross-site' && req.method !== 'GET')
    ) {
      res.writeHead(403)
      return res.end()
    }
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; frame-ancestors 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self'; frame-src 'none'; form-action 'none'; base-uri 'none'",
    )
    res.setHeader('Referrer-Policy', 'no-referrer')
    const json = (x) => {
      res.setHeader('Content-Type', 'application/json')
      res.end(enc(x))
    }
    try {
      const u = new URL(req.url, 'http://localhost'),
        p = u.pathname
      if (req.method === 'POST' && p === '/rpc/84532' && req.headers['content-type']?.startsWith('application/json')) {
        let body = ''
        for await (const chunk of req) {
          body += chunk
          if (body.length > 300000) throw Error()
        }
        const q = JSON.parse(body),
          ask = (x) => request(x, req.headers['x-demo'] === auth)
        if (Array.isArray(q) && q.length > 64) throw Error()
        return json(Array.isArray(q) ? await Promise.all(q.map(ask)) : await ask(q))
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405)
        return res.end()
      }
      if (/^\/(assets\/[\w.-]+\.(js|css|woff2)|[\w-]+\.svg)$/.test(p) && existsSync(join(site, p))) {
        res.setHeader(
          'Content-Type',
          p.endsWith('.css')
            ? 'text/css'
            : p.endsWith('.js')
              ? 'application/javascript'
              : p.endsWith('.svg')
                ? 'image/svg+xml'
                : 'font/woff2',
        )
        return res.end(readFileSync(join(site, p)))
      }
      const b = await book()
      if (p === '/health/ingest')
        return json({
          chains: [
            { chainId: 84532, replay: { replaying: false }, deployment: { diamond: b.diamond, resetPending: false } },
          ],
        })
      if (p === '/api/market' && Number(u.searchParams.get('network') || 84532) === 84532)
        return json({ offers: b.orders, loans: [], time: b.at * 1000 })
      if (p === '/api/token-check') return json({ id: 84532, time: b.at * 1000, rows: {} })
      if (
        p === '/market/lend-book' &&
        u.searchParams.get('lendingAsset')?.toLowerCase() === targets[1] &&
        u.searchParams.get('collateralAsset')?.toLowerCase() === targets[2]
      )
        return json(b.capacity(Number(u.searchParams.get('termDays'))))
      if (p === '/rules') return json({ stats: b.stats, rules: b.slots })
      if (p === '/demo.js') {
        res.setHeader('Content-Type', 'application/javascript')
        return res.end(
          'window.sandboxTime=' +
            b.at * 1000 +
            ';window.localAddress="' +
            address +
            '";' +
            readFileSync(new URL('./demo.js', import.meta.url), 'utf8').replace('__LOCAL_SESSION__', auth),
        )
      }
      if (p === '/' || p === '/index.html') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        const bar =
          '<aside style="background:#113c35;color:#ebfff9;font:600 13px/1.6 system-ui;padding:8px 14px;text-align:center">ANVIL · Test funds only &nbsp; · &nbsp; Connect wallet uses a local test account &nbsp; · &nbsp; <a href="/liquidity" style="color:#80f9d9">Auto-lend rules ↗</a></aside>'
        return res.end(
          page
            .replace('</head>', '<script src="/demo.js"></script></head>')
            .replace('<div id="root"', bar + '<div id="root"'),
        )
      }
      if (p === '/liquidity') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        return res.end(
          '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Auto-lend · Anvil</title><style>body{font:16px/1.6 system-ui;background:#0b1016;color:#eefbf9;margin:5vh auto;padding:0 4%;max-width:800px}a,strong{color:#6fe9c5}table{width:100%;border-collapse:collapse;font-size:clamp(12px,3vw,16px)}th,td{padding:10px 4px;border-bottom:1px solid #263740;text-align:start}p{color:#a9bed0}</style><a href="/#/home">← Home</a> &nbsp; <a href="/#/orders">Orders</a><h1>Auto-lend · Anvil</h1><strong>mUSDC / mWETH</strong><p>' +
            b.stats.rules +
            ' rules · ' +
            b.stats.funded +
            ' mUSDC in lending balances. Rules from the same lender share a balance. Availability depends on the requested term, collateral and remaining capacity.</p><table><tr><th>Lender</th><th>Min APR</th><th>Max days</th><th>Min fill</th><th>Cap</th></tr>' +
            b.slots
              .sort((x, y) => x.minRateBps - y.minRateBps)
              .map(
                (s) =>
                  '<tr><td>' +
                  s.owner.slice(0, 6) +
                  '…</td><td>' +
                  (s.minRateBps / 100).toFixed(2) +
                  '%</td><td>' +
                  s.maxDurationDays +
                  '</td><td>' +
                  formatEther(s.minFill) +
                  '</td><td>' +
                  formatEther(s.maxExposure) +
                  '</td></tr>',
              )
              .join('') +
            '</table><p>Amounts in mUSDC. Local test network only.</p>',
        )
      }
      res.writeHead(404)
      res.end('Unavailable in the local preview')
    } catch (e) {
      console.log('Preview error', e.name)
      res.writeHead(503)
      res.end('Local fixture unavailable')
    }
  })
}
