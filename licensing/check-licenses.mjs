#!/usr/bin/env node
// SPDX-License-Identifier: BUSL-1.1
/**
 * check-licenses (#4447) — holds the repository to its one license map,
 * `licensing.json`.
 *
 * It refuses:
 *   - a Solidity file with no SPDX header, or one whose header disagrees with
 *     the map (its group's license, or the upstream license the map lists for
 *     an outside copy);
 *   - any other file whose SPDX header disagrees with the map;
 *   - a `package.json` whose `license` field disagrees with the map;
 *   - a group without its LICENSE or NOTICE files, or a LICENSE file without
 *     the copyright line;
 *   - a root LICENSE whose Licensor, Change Date or Change License is not the
 *     map's (the Change Date must be a concrete YYYY-MM-DD);
 *   - an outside copy the map lists that is missing, and a file whose header
 *     names another license that the map does not list as an outside copy;
 *   - a change that removes or alters an existing entry of the grants list,
 *     compared with a base commit (the list may only widen);
 *   - a file the map lists under holderMirrors that does not name the
 *     copyright holder (the apps' copyright line);
 *   - LICENSING.md out of step with the map (it is generated from it).
 *
 * With `--release-day YYYY-MM-DD` it also refuses any BUSL LICENSE whose
 * Change Date is not that day plus four years (the release gate for v* tags).
 *
 * CLI:
 *   node licensing/check-licenses.mjs [--root <dir>] [--base <git ref>]
 *        [--release-day YYYY-MM-DD] [--write-doc]
 *
 * The grants comparison reads the base from --base, else LICENSE_BASE_REF,
 * else HEAD (the last commit, so a local run checks the working tree's edit).
 * Which file held the list at the base is read from the base's licensing.json.
 * A base that names none passes (the list is new there); a base that cannot
 * be read, or that names a list it does not hold, is refused, so a missed
 * fetch never passes for a comparison.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, posix, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SPDX_RE = /^\s*(?:\/\/+|#|\/\*+|\*|<!--)\s*SPDX-License-Identifier:\s*([A-Za-z0-9.+\- ()]+?)\s*(?:\*\/|-->)?\s*$/;
const HEADER_LINES = 5;
const SKIP_DIRS = new Set(['.git', 'node_modules', 'out', 'cache', 'dist', 'build']);
const GRANT_HEADING = /^## (\d{4}-\d{2}-\d{2}): \S.*$/;

/** The SPDX identifier in a file's first lines, or null. */
export function spdxOf(text) {
  const lines = text.split(/\r?\n/, HEADER_LINES);
  for (const line of lines) {
    const m = SPDX_RE.exec(line);
    if (m) return m[1].trim();
  }
  return null;
}

/** The group a repository-relative path belongs to. */
export function groupOf(map, path) {
  for (const [name, g] of Object.entries(map.groups)) {
    if (name === map.defaultGroup) continue;
    if ((g.except ?? []).some((e) => covers(e.path, path))) continue;
    for (const p of g.paths) {
      if (covers(p, path)) return name;
    }
  }
  return map.defaultGroup;
}

/** Whether a map entry (a folder ending in '/', else one file) covers `path`. */
function covers(entry, path) {
  return entry.endsWith('/') ? path.startsWith(entry) : path === entry;
}

/**
 * The repository paths a Solidity file imports: relative imports resolved
 * against the file, remapped ones through `contracts/remappings.txt`. An
 * import no remapping or relative path explains is returned as null.
 */
export function solidityImports(root, path, text) {
  const remaps = [];
  const remapFile = join(root, 'contracts/remappings.txt');
  if (existsSync(remapFile)) {
    for (const line of readFileSync(remapFile, 'utf8').split('\n')) {
      const m = /^\s*([^=\s]+)=(\S+)\s*$/.exec(line);
      if (m) remaps.push([m[1], posix.join('contracts', m[2])]);
    }
    remaps.sort((a, b) => b[0].length - a[0].length);
  }
  const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const out = [];
  for (const m of code.matchAll(/\bimport\b[^;]*?["']([^"']+)["']\s*(?:as\s+\w+\s*)?;/g)) {
    const spec = m[1];
    if (spec.startsWith('./') || spec.startsWith('../')) {
      out.push(posix.normalize(posix.join(posix.dirname(path), spec)));
      continue;
    }
    const r = remaps.find(([from]) => spec.startsWith(from));
    out.push(r ? posix.normalize(r[1] + spec.slice(r[0].length)) : null);
  }
  return out;
}

export function isExcluded(map, path) {
  return (map.excluded ?? []).some((e) => path.startsWith(e.path));
}

export function listFiles(root) {
  if (existsSync(join(root, '.git'))) {
    try {
      const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
        cwd: root,
        encoding: 'utf8',
        maxBuffer: 1 << 28,
      });
      return out.split('\0').filter((p) => p && existsSync(join(root, p)) && statSync(join(root, p)).isFile());
    } catch {
      // fall through to the walk
    }
  }
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(join(root, dir))) {
      const rel = dir ? `${dir}/${name}` : name;
      const st = statSync(join(root, rel));
      if (st.isDirectory()) {
        if (!SKIP_DIRS.has(name)) walk(rel);
      } else files.push(rel);
    }
  };
  walk('');
  return files;
}

export function isText(buf) {
  return !buf.subarray(0, 8000).includes(0);
}

/** The `## date: title` entries of a grants list, each with its full text. */
export function grantEntries(text) {
  const entries = [];
  let cur = null;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('## ')) {
      if (cur) entries.push(cur);
      cur = { heading: line, lines: [] };
    } else if (cur) {
      cur.lines.push(line);
    }
  }
  if (cur) entries.push(cur);
  return entries.map((e) => ({ heading: e.heading, text: [e.heading, ...e.lines].join('\n').trimEnd() }));
}

/** day + four years, as YYYY-MM-DD (UTC). */
export function plusFourYears(day) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) throw new Error(`not a YYYY-MM-DD day: ${day}`);
  const d = new Date(Date.UTC(Number(m[1]) + 4, Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10);
}

function param(text, name) {
  const re = new RegExp(`^${name}:\\s*(.*)$`, 'm');
  const m = re.exec(text);
  return m ? m[1].trim() : null;
}

function refExists(root, ref) {
  try {
    execFileSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: root, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function readBase(root, ref, path) {
  try {
    return execFileSync('git', ['show', `${ref}:${path}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
}

/** The grants file `licensing.json` named at `ref`: null when the base has no
 *  map or the map names none, undefined when the map cannot be parsed. */
function baseGrantsFile(root, ref) {
  const text = readBase(root, ref, 'licensing.json');
  if (text === null) return null;
  try {
    return JSON.parse(text).grants?.file ?? null;
  } catch {
    return undefined;
  }
}

/** The LICENSING.md text the map produces. */
export function renderDoc(map) {
  const out = [];
  out.push('# Licensing', '');
  out.push('<!-- Generated from licensing.json by `node licensing/check-licenses.mjs --write-doc`. Do not edit by hand. -->', '');
  out.push(map.copyright, '');
  out.push('The repository is under two licenses. `licensing.json` is the one map of which covers each path, and `licensing/check-licenses.mjs` holds the tree to it in CI and in the pre-deploy check.', '');
  for (const [name, g] of Object.entries(map.groups)) {
    out.push(`## ${g.license}`, '');
    out.push(g.summary, '');
    if (g.changeLicense) {
      out.push(
        `Each version changes to ${g.changeLicense} on its Change Date, four years after that version's release, with the additional term in \`${g.changeLicenseTerm}\`. The Additional Use Grant is written out in \`LICENSE\`, and any further uses the Licensor grants are listed at ${map.grants.address} (served from \`${map.grants.file}\` on the main branch, a list that can only widen).`,
        '',
      );
    }
    if (name === map.defaultGroup) {
      out.push('It covers every path not named under another license below or listed as an outside copy.', '');
    } else {
      out.push('Paths:', '');
      for (const p of g.paths) out.push(`- \`${p}\``);
      out.push('');
      if (g.except?.length) {
        out.push('Except, under the default license:', '');
        for (const e of g.except) out.push(`- \`${e.path}\`: ${e.reason}.`);
        out.push('');
      }
    }
    out.push(`License text: ${g.licenseFiles.map((f) => `\`${f}\``).join(', ')}. Notice: ${g.noticeFiles.map((f) => `\`${f}\``).join(', ')}.`, '');
    out.push(`A \`package.json\` in this group says \`"license": "${map.packageFields[name]}"\`.`, '');
  }
  out.push('## Rules', '');
  out.push('- Any SDK package made later goes under Apache-2.0, in its own folder with the Apache-2.0 `LICENSE` and a copy of `NOTICE`.');
  out.push('- Anything an outsider needs to find and run a match lives in the public keeper bot (MIT) or the SDK (Apache-2.0), not only in `apps/keeper`.');
  out.push('- Only Solidity files carry SPDX headers as a rule. TypeScript and JavaScript files take their license from this map, their group `LICENSE` and their package field.');
  out.push('- A Solidity file outside the default license imports only files under its own license, outside copies or excluded dependencies, so it can be taken under that license alone.');
  out.push('- Copies of outside code keep their upstream license and notice, and are never relicensed.');
  out.push('- Each release sets the Change Date in `LICENSE` to its own release day plus four years, in the release commit. The release gate refuses a `v*` tag whose Change Date is not the tagged commit\'s day (UTC) plus four years.');
  out.push(`- The apps show the copyright line from ${(map.holderMirrors ?? []).map((m) => `\`${m.path}\``).join(', ')}, which must name the same holder as this map.`, '');
  out.push('## Outside copies', '');
  out.push('| Path | License | Origin | Notice |', '| --- | --- | --- | --- |');
  for (const t of map.thirdParty) out.push(`| \`${t.path}\` | ${t.license} | ${t.origin} | ${t.noticeFile ? `\`${t.noticeFile}\`` : 'none needed'} |`);
  out.push('');
  for (const e of map.excluded ?? []) out.push(`\`${e.path}\` is not covered: ${e.reason}.`);
  out.push('');
  return out.join('\n');
}

/**
 * Checks the tree at `root`. Returns the list of refusals (empty = clean).
 * @param {{root: string, base?: string|null, releaseDay?: string|null}} opts
 */
export function check({ root, base = null, releaseDay = null }) {
  const errors = [];
  const mapPath = join(root, 'licensing.json');
  if (!existsSync(mapPath)) return ['licensing.json is missing'];
  const map = JSON.parse(readFileSync(mapPath, 'utf8'));
  const third = new Map(map.thirdParty.map((t) => [t.path, t]));
  const nameOf = /Copyright \(c\) [\d-]+ (.+)$/.exec(map.copyright)?.[1];

  // Outside copies the map lists must exist.
  for (const t of map.thirdParty) {
    if (!existsSync(join(root, t.path))) errors.push(`${t.path}: listed as an outside copy but missing`);
    // The MIT license asks every copy to keep the copyright and permission
    // notice, so an MIT copy names the file that carries both.
    if (t.license === 'MIT' && !t.noticeFile) {
      errors.push(`${t.path}: an MIT outside copy with no noticeFile in licensing.json; add its upstream license text under licensing/third-party/`);
    }
    if (t.noticeFile) {
      const abs = join(root, t.noticeFile);
      const notice = existsSync(abs) ? readFileSync(abs, 'utf8') : null;
      if (notice === null) errors.push(`${t.noticeFile}: the notice of ${t.path} is missing`);
      else if (!/^Copyright .+/m.test(notice) || !notice.includes('Permission is hereby granted')) {
        errors.push(`${t.noticeFile}: does not carry the upstream copyright line and permission notice of ${t.path}`);
      }
    }
  }
  // So must the files a group takes out of itself.
  for (const [name, g] of Object.entries(map.groups)) {
    for (const e of g.except ?? []) {
      if (!existsSync(join(root, e.path))) errors.push(`${e.path}: listed as an exception to the ${name} group but missing`);
    }
  }

  for (const path of listFiles(root)) {
    if (isExcluded(map, path)) continue;
    const abs = join(root, path);
    const buf = readFileSync(abs);
    if (!isText(buf)) continue;
    const text = buf.toString('utf8');
    const group = groupOf(map, path);
    const expected = third.get(path)?.license ?? map.groups[group].license;
    const fileName = path.split('/').pop();

    if (path.endsWith('.sol')) {
      const id = spdxOf(text);
      if (!id) errors.push(`${path}: no SPDX header (expected ${expected})`);
      else if (id !== expected) errors.push(headerError(path, id, expected, third.has(path)));
      // A file outside the default group is a surface others take under
      // that group's license alone, so everything it imports must be
      // under the same license, an outside copy, or an excluded dependency.
      if (group !== map.defaultGroup && !third.has(path)) {
        for (const dep of solidityImports(root, path, text)) {
          if (dep === null || isExcluded(map, dep) || third.has(dep)) continue;
          const depGroup = groupOf(map, dep);
          if (map.groups[depGroup].license !== map.groups[group].license) {
            errors.push(`${path}: is ${map.groups[group].license} but imports ${dep}, which is ${map.groups[depGroup].license}; move the shared types into the ${group} group or take this file out of it`);
          }
        }
      }
      continue;
    }
    if (fileName === 'package.json') {
      let pkg;
      try {
        pkg = JSON.parse(text);
      } catch {
        errors.push(`${path}: not valid JSON`);
        continue;
      }
      const want = map.packageFields[group];
      if (pkg.license !== want) errors.push(`${path}: license field is ${JSON.stringify(pkg.license ?? null)}, the map says "${want}"`);
      continue;
    }
    const id = spdxOf(text);
    if (id && id !== expected) errors.push(headerError(path, id, expected, third.has(path)));
  }

  // App code that names the holder must name the map's holder.
  for (const m of map.holderMirrors ?? []) {
    const abs = join(root, m.path);
    if (!existsSync(abs)) errors.push(`${m.path}: listed as naming the copyright holder but missing`);
    else if (!readFileSync(abs, 'utf8').includes(`'${nameOf}'`)) errors.push(`${m.path}: does not name the copyright holder "${nameOf}"`);
  }

  // Group LICENSE and NOTICE files.
  for (const [name, g] of Object.entries(map.groups)) {
    for (const f of [...g.licenseFiles, ...g.noticeFiles]) {
      if (!existsSync(join(root, f))) {
        errors.push(`${f}: the ${name} group's file is missing`);
        continue;
      }
      if (f === 'licensing/Apache-2.0.txt') continue; // the verbatim license text
      if (!readFileSync(join(root, f), 'utf8').includes(map.copyright)) errors.push(`${f}: does not carry the copyright line "${map.copyright}"`);
    }
    if (g.license === 'BUSL-1.1') {
      for (const f of g.licenseFiles) {
        if (!existsSync(join(root, f))) continue;
        const t = readFileSync(join(root, f), 'utf8');
        const licensor = param(t, 'Licensor');
        if (licensor !== nameOf) errors.push(`${f}: Licensor is ${JSON.stringify(licensor)}, the map's copyright names "${nameOf}"`);
        const date = param(t, 'Change Date');
        if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) errors.push(`${f}: Change Date ${JSON.stringify(date)} is not a concrete YYYY-MM-DD date`);
        else if (releaseDay && date !== plusFourYears(releaseDay)) {
          errors.push(`${f}: Change Date ${date} is not the release day ${releaseDay} plus four years (${plusFourYears(releaseDay)})`);
        }
        const change = /^Change License:([\s\S]*?)\n\n/m.exec(t)?.[1] ?? '';
        if (!change.includes(`(${g.changeLicense})`)) errors.push(`${f}: Change License does not name ${g.changeLicense}`);
        if (g.changeLicenseTerm && !change.includes(g.changeLicenseTerm)) errors.push(`${f}: Change License does not point to ${g.changeLicenseTerm}`);
        if (!t.includes(map.grants.address)) errors.push(`${f}: the Additional Use Grant does not point to ${map.grants.address}`);
      }
      if (g.changeLicenseTerm && !existsSync(join(root, g.changeLicenseTerm))) errors.push(`${g.changeLicenseTerm}: the Change License term is missing`);
    }
  }

  // The address LICENSE points to must serve the grants list.
  if (map.grants.servedBy) {
    const served = join(root, map.grants.servedBy);
    const from = new URL(map.grants.address).pathname;
    const line = new RegExp(`^${from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+(\\S+)\\s+30[1278]\\s*$`, 'm');
    const to = existsSync(served) ? line.exec(readFileSync(served, 'utf8'))?.[1] : undefined;
    if (to !== map.grants.source) {
      errors.push(`${map.grants.servedBy}: does not send ${from} to ${map.grants.source}, so the grants address LICENSE points to serves nothing`);
    }
    if (!map.grants.source.endsWith(`/${map.grants.file}`)) errors.push(`licensing.json: grants.source does not name ${map.grants.file}`);
  }

  // The grants list only widens.
  const grantsPath = join(root, map.grants.file);
  if (!existsSync(grantsPath)) {
    errors.push(`${map.grants.file}: the grants list is missing`);
  } else {
    const head = grantEntries(readFileSync(grantsPath, 'utf8'));
    for (const e of head) {
      if (!GRANT_HEADING.test(e.heading)) errors.push(`${map.grants.file}: entry heading "${e.heading}" is not "## YYYY-MM-DD: <title>"`);
    }
    let baseText = null;
    if (base) {
      if (!refExists(root, base)) errors.push(`base ${base} cannot be read, so the grants list was not compared (fetch it, or pass --base)`);
      else {
        // The base's own map says where its list was: a renamed list is still
        // compared. A base that names none has nothing to compare.
        const baseFile = baseGrantsFile(root, base);
        if (baseFile === undefined) errors.push(`licensing.json at base ${base} cannot be parsed, so the grants list was not compared`);
        else if (baseFile !== null) {
          baseText = readBase(root, base, baseFile);
          if (baseText === null) errors.push(`${baseFile}: named by licensing.json at base ${base} but cannot be read there, so the grants list was not compared`);
        }
      }
    }
    if (baseText !== null) {
      const headTexts = new Set(head.map((e) => e.text));
      for (const e of grantEntries(baseText)) {
        if (!headTexts.has(e.text)) errors.push(`${map.grants.file}: the entry "${e.heading}" was removed or changed; entries may only be added`);
      }
    }
  }

  // LICENSING.md is generated from the map.
  const doc = join(root, 'LICENSING.md');
  if (!existsSync(doc)) errors.push('LICENSING.md is missing (run with --write-doc)');
  else if (readFileSync(doc, 'utf8') !== renderDoc(map)) errors.push('LICENSING.md is out of step with licensing.json (run with --write-doc)');

  return errors;
}

function headerError(path, id, expected, listed) {
  if (listed) return `${path}: header says ${id}, but the map lists it as an outside copy under ${expected}`;
  return `${path}: header says ${id}, the map says ${expected}; if this is a copy of outside code, list it under thirdParty in licensing.json with its upstream license and origin`;
}

export function main(argv = process.argv.slice(2)) {
  let root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
  let base = process.env.LICENSE_BASE_REF || null;
  let releaseDay = null;
  let writeDoc = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--root' && argv[i + 1]) root = argv[++i];
    else if (argv[i] === '--base' && argv[i + 1]) base = argv[++i];
    else if (argv[i] === '--release-day' && argv[i + 1]) releaseDay = argv[++i];
    else if (argv[i] === '--write-doc') writeDoc = true;
    else {
      console.error(`check-licenses: unknown argument ${argv[i]}`);
      return 2;
    }
  }
  if (writeDoc) {
    const map = JSON.parse(readFileSync(join(root, 'licensing.json'), 'utf8'));
    writeFileSync(join(root, 'LICENSING.md'), renderDoc(map));
  }
  if (!base && existsSync(join(root, '.git'))) base = 'HEAD';
  const errors = check({ root, base, releaseDay });
  if (errors.length) {
    for (const e of errors) console.error(`  ✗ ${e}`);
    console.error(`check-licenses: ${errors.length} refusal(s); see licensing.json and LICENSING.md`);
    return 1;
  }
  console.log(`  ✓ licenses match licensing.json${releaseDay ? ` (Change Date = ${plusFourYears(releaseDay)})` : ''}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main());
}
