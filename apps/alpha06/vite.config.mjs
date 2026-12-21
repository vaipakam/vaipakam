import { middleware } from './screening.mjs'
import { defineConfig } from 'vite'
import { register as market } from './feed.mjs'
function register(server) {
  server.middlewares.use('/api/token-check', middleware)
  market(server)
}
export default defineConfig({
  plugins: [{ name: 'base-markets', configureServer: register, configurePreviewServer: register }],
  build: { target: 'es2022' },
})
