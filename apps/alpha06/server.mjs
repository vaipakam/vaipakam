import { middleware } from './screening.mjs'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { register } from './feed.mjs'

let market
register({
  middlewares: {
    use: (_, fn) => {
      market = fn
    },
  },
})
createServer(async (req, res) => {
  const path = req.url.split('?')[0]
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'no-referrer')
  if (path === '/api/token-check') return middleware(req,res)
  if (path === '/api/market') return market(req, res)
  res.setHeader('Content-Security-Policy', 'frame-ancestors https://app.safe.global')
  if (path === '/manifest.json' || path === '/mark.svg') {
    res.setHeader('Access-Control-Allow-Origin', 'https://app.safe.global')
    res.setHeader('Vary', 'Origin')
  }
  const file = path === '/' ? '/index.html' : path
  if (/^\/(index\.html|manifest\.json|(?:mark|icon-dark|logo-light|logo-dark)\.svg|assets\/[\w.-]+\.(js|css))$/.test(file)) {
    try {
      const body = await readFile(new URL('./dist' + file, import.meta.url))
      res.setHeader(
        'Content-Type',
        { html: 'text/html', json: 'application/json', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml' }[file.split('.').pop()],
      )
      res.end(body)
      return
    } catch {}
  }
  res.writeHead(404).end()
}).listen(Number(process.env.PORT || 3000), '0.0.0.0')
