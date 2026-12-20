import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

export function missing(paths) {
  const changed = paths.some((p) => /^(src\/|public\/|(?:feed|server|worker)\.mjs$|index\.html$)/.test(p))
  if (!changed) return []
  const required = []
  if (!paths.includes('TESTING.md')) required.push('TESTING.md journey and boundaries')
  if (
    !paths.some((p) =>
      /^(tests\/[^/]+\.test\.ts|scripts\/(browser\.mjs|(?:direct|reserve|rehearsal|verify)\.ts))$/.test(p),
    )
  )
    required.push('a regression case')
  return required
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [base, head] = process.argv.slice(2)
  if (![base, head].every((sha) => /^[0-9a-f]{40}$/.test(sha))) throw Error('Expected base and head commits')
  const diff = (flags) =>
    execFileSync(
      'git',
      ['diff', '--no-renames', '--name-only', '-z', ...flags, base + '...' + head, '--', 'apps/alpha06'],
      { encoding: 'utf8' },
    )
      .split('\0')
      .map((p) => p.slice('apps/alpha06/'.length))
  const paths = diff([]).filter((p) => !p.startsWith('tests/') && !p.startsWith('scripts/') && p !== 'TESTING.md')
  const absent = missing([...paths, ...diff(['--diff-filter=AM'])])
  if (absent.length) throw Error('Include ' + absent.join(' and ') + ' in this Alpha06 PR.')
}
