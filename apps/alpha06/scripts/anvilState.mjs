import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { writeSync } from 'node:fs'
import { access, constants, lstat, mkdtemp, readdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const bin = fileURLToPath(new URL('./rehearsal-bin/', import.meta.url))

// Scope the launcher to one child. Forge, the compiler and the browser keep
// their original homes. No shared Foundry directory is scanned or cleaned.
export async function withAnvilState(run) {
  if (bin.includes(delimiter)) throw Error('Unsupported path separator in the rehearsal directory')
  await access(join(bin, 'anvil'), constants.X_OK)
  const root = await mkdtemp(join(await realpath(tmpdir()), 'alpha06-anvil-'))
  // A signal can bypass catch/finally. Report the private path synchronously
  // before handing control to the harness, without taking over its signals.
  writeSync(2, 'Anvil state for this run: '+root+'\n')
  const original = await lstat(root)
  try {
    await run({
      ...process.env,
      ALPHA06_ANVIL_RUN: root,
      ALPHA06_ORIGINAL_PATH: process.env.PATH,
      PATH: bin + delimiter + process.env.PATH,
    })
    const current = await lstat(root)
    if (!current.isDirectory() || current.dev !== original.dev || current.ino !== original.ino)
      throw Error('The rehearsal state directory changed')
    if (!(await readdir(root)).some(name => name.startsWith('node.')))
      throw Error('No isolated Anvil node was started')
    await rm(root, { recursive: true })
    console.log('Removed disposable Anvil state')
  } catch (error) {
    console.error('Rehearsal incomplete. State path for local inspection:', root)
    throw error
  }
}

// Called after pnpm selects the workspace tools. Both suites await node
// shutdown before succeeding. An error or a signal leaves that run alone.
async function rehearsal(mode) {
  const [executable, args] = mode !== 'services'
    ? ['tsx', ['../../apps/alpha06/scripts/fresh.mjs', ...(mode === 'joint' || mode === 'rentals' || mode === 'collateral' ? ['--' + mode] : [])]]
    : ['vitest', ['run', '--config', '../alpha06/scripts/services/vitest.config.mjs']]
  await withAnvilState(async env => {
    const child = spawn(executable, args, { env, stdio: 'inherit' })
    const [code, signal] = await once(child, 'close')
    if (code !== 0) throw Error(mode+' rehearsal failed ('+(signal ?? code)+')')
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mode = process.argv[2]
  if (mode !== 'fresh' && mode !== 'joint' && mode !== 'services' && mode !== 'rentals' && mode !== 'collateral') throw Error('Expected fresh, joint, rentals, collateral or services')
  await rehearsal(mode)
}
