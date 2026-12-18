import { register } from './feed.mjs'
export default {
  plugins: [{ name: 'base-markets', configureServer: register, configurePreviewServer: register }],
  build: { target: 'es2022' },
}
