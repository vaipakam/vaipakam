#!/usr/bin/env node
/**
 * The path runner's data (#3949, CanonicalSpecDesign §10.3): the paths one
 * lifecycle model owes, generated from the models and from nothing else.
 * Not committed: each runner's reference model asks for its model's paths
 * when it writes the runner's tests, and those tests are what is committed
 * (and checked current in CI).
 *
 *   node packages/canonical-spec/bin/paths.mjs --list            # every model's key and path count
 *   node packages/canonical-spec/bin/paths.mjs --print <model>   # one model's paths, as JSON
 *
 * Exit 0 on success, 2 on a usage error or an unknown model.
 */
import { fileURLToPath } from 'node:url';
import { readFolder } from './catalogue.mjs';
import { modelKeyOf, modelPaths, renderModelPaths } from '../src/paths.mjs';

/** The fund-movement statement ids the models' dimension obligations read. */
function fundIdsOf(parsed) {
  const statements = parsed.flatMap((p) => p.statements).filter((s) => !s.held);
  return new Set(statements.filter((s) => s.kind === 'fund movement').map((s) => s.id));
}

export function main(argv = process.argv.slice(2), { folder, out = process.stdout } = {}) {
  const parsed = folder ? readFolder(folder) : readFolder();
  const models = parsed.flatMap((p) => p.models);
  const fundIds = fundIdsOf(parsed);
  if (argv.length === 1 && argv[0] === '--list') {
    for (const m of models) out.write(`${modelKeyOf(m)}\t${modelPaths(m, fundIds).length}\n`);
    return 0;
  }
  if (argv.length === 2 && argv[0] === '--print') {
    const m = models.find((x) => modelKeyOf(x) === argv[1]);
    if (!m) {
      console.error(`canonical-spec paths: no model "${argv[1]}"; --list names them`);
      return 2;
    }
    out.write(renderModelPaths(m, fundIds));
    return 0;
  }
  console.error('canonical-spec paths: use --list, or --print <model>');
  return 2;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main();
