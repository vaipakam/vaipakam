#!/usr/bin/env node
/**
 * plain-archive.mjs — the one way a packed folder from another job or machine
 * is opened (#5225 part 5).
 *
 *   open <archive.tar.gz> <folder> <top>
 *       Unpack an archive whose every member lies under `<top>/` into
 *       `<folder>`.
 *
 * Such an archive was made by a job that ran packages and deploy code, so what
 * it holds is untrusted, its member TYPES as much as their names. A link in it
 * would let a later copy read a file of the machine that opens it, its
 * process environment included, or make unpacking write outside the folder.
 * So only plain files and folders are taken, and that is checked before
 * anything is unpacked. Whoever reads a file out of such a folder afterwards
 * uses {@link readPlain}, which follows no link either.
 */
import { execFileSync } from 'node:child_process';
import { closeSync, constants, fstatSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const tar = (args) => {
  try {
    return execFileSync('tar', args, { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    throw new Error(`tar failed: ${String(e.stderr || e.message).trim().split('\n')[0]}`);
  }
};

const lines = (text) => text.split('\n').filter(Boolean);

/**
 * Unpack `file` into `folder`. Throws before unpacking anything when a member
 * is not a plain file or folder, climbs out with `..`, or is refused by
 * `belongs(name)`.
 */
export function openArchive(file, folder, belongs) {
  // Both lists name one member per line: tar escapes a line break in a name.
  const names = lines(tar(['-tzf', file]));
  const types = lines(tar(['-tvzf', file])).map((l) => l[0]);
  if (names.length !== types.length) throw new Error('the archive cannot be listed');
  names.forEach((n, i) => {
    if (n.startsWith('/') || n.split('/').includes('..') || !belongs(n)) throw new Error(`the archive holds ${JSON.stringify(n)}, which does not belong in it`);
    if (types[i] !== '-' && types[i] !== 'd') throw new Error(`${JSON.stringify(n)} in the archive is a link or another special file; only plain files are taken`);
  });
  mkdirSync(folder, { recursive: true });
  tar(['-xzf', file, '-C', folder, '--no-same-owner', '--no-same-permissions']);
}

/** The content of the plain file `abs`, named `name` in a refusal; a link is refused, not followed. */
export function readPlain(abs, name = abs) {
  let fd;
  try {
    // Not blocking: opening a pipe would otherwise wait for its writer.
    fd = openSync(abs, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (e) {
    if (e.code === 'ELOOP') throw new Error(`${name} is a symbolic link; only plain files are taken`);
    throw e;
  }
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`${name} is not a plain file`);
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [cmd, file, folder, top] = process.argv.slice(2);
  if (cmd !== 'open' || !top) {
    console.error('usage: plain-archive.mjs open <archive.tar.gz> <folder> <top>');
    process.exit(2);
  }
  try {
    openArchive(file, folder, (n) => n.startsWith(`${top}/`));
  } catch (e) {
    console.error(`  ✗ archive: ${e.message}`);
    process.exit(1);
  }
}
