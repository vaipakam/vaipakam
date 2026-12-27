/**
 * Which code a coverage report counted (#3937).
 *
 * The report names the commit it was made on and a hash of what it read: the
 * contract sources and the review records beside them. The launch check
 * computes the same hash from the commit being launched and refuses a report
 * whose two values are not that commit's. The producer hashes the files on
 * disk, so a changed, added or missing file shows even where the commit is
 * the right one. What it reads beside those (the libraries, whose code is part
 * of the declarations that use it, and the remappings) must be the commit's
 * too: it writes no evidence while any input differs ({@link uncommitted}).
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/** What a coverage report is counted from, below the repository root. */
export const COUNTED_PATHS = ['contracts/review-coverage', 'contracts/src'];

/** Everything a coverage report reads from the checkout. */
export const INPUT_PATHS = [...COUNTED_PATHS, 'contracts/lib', 'contracts/remappings.txt'];

const git = (root, args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });

/** One hash of `[path, git blob id]` rows, in path order. */
const hashRows = (rows) =>
  createHash('sha256').update(rows.map(([p, id]) => `${id} ${p}`).sort().join('\n')).digest('hex');

/** The hash of the counted files as they are on disk. */
export function countedOnDisk(root) {
  const rows = COUNTED_PATHS.flatMap((dir) =>
    readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
      .filter((f) => !f.isDirectory())
      .map((f) => {
        const file = join(f.parentPath ?? f.path, f.name);
        const bytes = readFileSync(file);
        const id = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
        return [relative(root, file).split(sep).join('/'), id];
      }));
  return hashRows(rows);
}

/**
 * The inputs that are not HEAD's, one line each as `git status` gives them: a
 * file changed, added or missing, and a linked library at another commit or
 * with changes of its own. Empty when the checkout is the commit. Throws when
 * git cannot say.
 */
export const uncommitted = (root) =>
  git(root, ['status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none', '--', ...INPUT_PATHS]).split('\n').filter(Boolean);

/** The full id of `ref`, or null when the repository does not have it. */
export function commitId(root, ref = 'HEAD') {
  try {
    return git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).trim() || null;
  } catch {
    return null;
  }
}

/** The hash of the counted files as `commit` has them, or null. */
export function countedAt(root, commit) {
  try {
    const out = git(root, ['ls-tree', '-r', '-z', '--full-tree', commit, '--', ...COUNTED_PATHS]);
    const rows = out.split('\0').filter(Boolean).map((l) => {
      const [meta, path] = l.split('\t');
      return [path, meta.split(' ')[2]];
    });
    return rows.length ? hashRows(rows) : null;
  } catch {
    return null;
  }
}
