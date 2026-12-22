#!/usr/bin/env node
// SPDX-License-Identifier: BUSL-1.1
// Copyright (c) 2026 Rajasekar S P (proprietor of Vaipakam)
/**
 * Brings every SPDX header and package.json license field in line with
 * licensing.json (#4447). It is the committed record of how the headers were
 * changed, and the tool for the follow-up that changes them again: edit the
 * map, run this, then run check-licenses.mjs.
 *
 * It rewrites only the identifier on an existing SPDX line, adds a header to
 * a Solidity file that has none, and sets the `license` field of each
 * package.json. It never touches a path the map lists as an outside copy or
 * excludes, so outside code keeps its upstream license.
 *
 *   node licensing/apply-headers.mjs [--root <dir>] [--dry-run]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { groupOf, isExcluded, isText, listFiles, spdxOf } from './check-licenses.mjs';

const SPDX_LINE = /^(\s*(?:\/\/+|#|\/\*+|\*|<!--)\s*SPDX-License-Identifier:\s*)([A-Za-z0-9.+\- ()]+?)(\s*(?:\*\/|-->)?\s*)$/;

/** The package.json text with its top-level `license` set to `want`. */
export function setLicenseField(text, want) {
  const value = JSON.stringify(want);
  const existing = /^(\s*)"license"\s*:\s*"[^"]*"/m;
  if (existing.test(text)) return text.replace(existing, `$1"license": ${value}`);
  for (const key of ['version', 'name']) {
    const re = new RegExp(`^(\\s*)"${key}"\\s*:\\s*"[^"]*",[ \\t]*$`, 'm');
    const m = re.exec(text);
    if (m) {
      const at = m.index + m[0].length;
      return `${text.slice(0, at)}\n${m[1]}"license": ${value},${text.slice(at)}`;
    }
  }
  throw new Error('package.json has neither a "version" nor a "name" line to place the license after');
}

/** The changes the map asks for, as {path, kind, from, to}; applied unless dryRun. */
export function applyHeaders({ root, dryRun = false }) {
  const map = JSON.parse(readFileSync(join(root, 'licensing.json'), 'utf8'));
  const third = new Set(map.thirdParty.map((t) => t.path));
  const changes = [];
  for (const path of listFiles(root)) {
    if (isExcluded(map, path) || third.has(path)) continue;
    const abs = join(root, path);
    const buf = readFileSync(abs);
    if (!isText(buf)) continue;
    const text = buf.toString('utf8');
    const group = groupOf(map, path);

    if (path.split('/').pop() === 'package.json') {
      const want = map.packageFields[group];
      const pkg = JSON.parse(text);
      if (pkg.license === want) continue;
      changes.push({ path, kind: 'package', from: pkg.license ?? null, to: want });
      if (dryRun) continue;
      // Edit the text, not a re-serialised object, so nothing else in the
      // file changes (escapes, key order, spacing).
      writeFileSync(abs, setLicenseField(text, want));
      continue;
    }

    const want = map.groups[group].license;
    const id = spdxOf(text);
    if (id === want) continue;
    if (id === null) {
      if (!path.endsWith('.sol')) continue;
      changes.push({ path, kind: 'header-added', from: null, to: want });
      if (!dryRun) writeFileSync(abs, `// SPDX-License-Identifier: ${want}\n${text}`);
      continue;
    }
    changes.push({ path, kind: 'header', from: id, to: want });
    if (dryRun) continue;
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const lines = text.split(eol);
    for (let i = 0; i < Math.min(5, lines.length); i++) {
      const m = SPDX_LINE.exec(lines[i]);
      if (m) {
        lines[i] = `${m[1]}${want}${m[3]}`;
        break;
      }
    }
    writeFileSync(abs, lines.join(eol));
  }
  return changes;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const rootArg = args.indexOf('--root');
  const root = rootArg >= 0 ? args[rootArg + 1] : join(fileURLToPath(new URL('.', import.meta.url)), '..');
  const changes = applyHeaders({ root, dryRun: args.includes('--dry-run') });
  for (const c of changes) console.log(`${c.kind.padEnd(12)} ${c.path}: ${c.from ?? '(none)'} -> ${c.to}`);
  console.log(`${changes.length} change(s)${args.includes('--dry-run') ? ' (dry run)' : ''}`);
}
