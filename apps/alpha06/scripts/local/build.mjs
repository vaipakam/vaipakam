import { build } from 'vite'

// The production Vite config never imports this plugin. Refuse to serve if
// the source no longer matches one of the isolation points.
export function isolated() {
  const replacements = new Map([
    [
      'wallet.tsx',
      [
        ['createConfig({ chains', 'createConfig({ multiInjectedProviderDiscovery:false, chains'],
        ['else show()', 'else choose({connector:config.connectors[0]})'],
      ],
    ],
    ['network.ts', [["'https://indexer.vaipakam.com'", 'location.origin']]],
    ['readRecovery.ts', [["'https://rpc.vaipakam.com/rpc/'", "location.origin+'/rpc/'"]]],
    [
      'chains.ts',
      [
        [
          '[baseSepolia, arbitrumSepolia, bscTestnet]',
          "[{...baseSepolia,name:'Anvil',rpcUrls:{default:{http:[location.origin+'/rpc/84532']}},blockExplorers:{default:{name:'Anvil',url:location.origin+'/local'}}}]",
        ],
        ['selected ?? baseSepolia', 'chains[0]'],
      ],
    ],
  ])
  const seen = new Set()
  return {
    name: 'alpha06-local',
    enforce: 'pre',
    transform(code, id) {
      const file = id.split('/src/').at(-1)
      if (file === 'walletOptions.ts') {
        seen.add(file)
        return `import {http} from 'wagmi'
 import {injected} from 'wagmi/connectors'
 import {chains} from './chains.ts'
 export const projectId='',framed=false
 export const options={appName:'Anvil',chains,ssr:false,transports:{84532:http(location.origin+'/rpc/84532')},connectors:[injected({target:()=>({id:'anvil',name:'Anvil wallet',provider:window.demo})})]}`
      }
      if (!replacements.has(file)) return
      for (const [from, to] of replacements.get(file)) {
        if (code.split(from).length !== 2) throw Error('Review the local preview adapter for ' + file)
        code = code.replace(from, to)
      }
      seen.add(file)
      return code
    },
    buildEnd(error) {
      if (!error && seen.size !== replacements.size + 1) throw Error('Incomplete local preview adapter')
    },
  }
}
export function preview(config, outDir) {
  return build({ ...config, plugins: [isolated()], build: { outDir, target: 'es2022' } })
}
