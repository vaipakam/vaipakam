/**
 * Where the guide files live on disk, for build scripts and checks (#4518).
 * Browser code reads the files through `./files` or `./lazy` instead.
 */
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The package's root folder. */
export const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
/** The content root: `userguide/<Mode>.<locale>.md` resolves against it. */
export const GUIDE_CONTENT_ROOT = join(PACKAGE_ROOT, 'content');
/** The folder holding `Basic.<locale>.md` and `Advanced.<locale>.md`. */
export const GUIDE_DIR = join(GUIDE_CONTENT_ROOT, 'userguide');
/** The statement lock (#4516 item 6). */
export const STATEMENT_LOCK = join(PACKAGE_ROOT, 'statements.lock.json');
