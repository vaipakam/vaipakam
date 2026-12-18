import { defineConfig } from 'vite'
import { register } from './feed.mjs'
export default defineConfig({
  plugins: [{ name: 'base-markets', configureServer: register, configurePreviewServer: register }],
  build: { target: 'es2022' },
})
