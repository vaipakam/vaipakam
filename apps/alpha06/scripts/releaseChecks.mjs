import { link, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fixture } from './forkCache.mjs'

export async function runRelease(args, output, check, rehearse) {
  if (args.length !== 1 || args[0] !== '--browser') throw Error('Release requires only the pinned browser run')
  await check('test')
  await check('test:browser-prep')
  const block = await rehearse()
  if (block?.number !== fixture.number || block.hash !== fixture.hash)
    throw Error('Missing or mismatched release fork')
  await check('test:layout')
  await check('test:wallet-modes')
  if (!output) return

  // Publish a complete file in one operation. Never replace an earlier run or follow a destination symlink.
  const dir = await mkdtemp(join(dirname(output), '.alpha06-'))
  try {
    const file = join(dir, 'verified')
    await writeFile(file, `fork=${Number(block.number)}\nhash=${block.hash}\n`, { mode: 0o600 })
    await link(file, output)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
