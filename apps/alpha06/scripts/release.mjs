import { execFileSync } from 'node:child_process'
import { runRelease } from './releaseChecks.mjs'

const output = process.env.ALPHA06_VERIFIED_FILE
delete process.env.ALPHA06_VERIFIED_FILE
await runRelease(process.argv.slice(2), output,
  script => execFileSync('npm', ['run', script], { stdio: 'inherit' }),
  async () => (await import('./anvil.mjs')).verifiedFork,
)
