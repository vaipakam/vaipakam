/**
 * The shared TypeScript library under plain node, loaded one way.
 *
 * A drive runs as plain node, which can't resolve `@vaipakam/lib`'s
 * TypeScript sources, so tsx is registered before the first import that
 * reaches them. `load` is a thunk around a literal `import(...)`, of a
 * library module or of a drive module that imports one; the unit tests
 * import the same modules directly.
 */
let registered;

export async function importWithLib(load) {
  registered ??= import('tsx/esm/api').then(({ register }) => register());
  await registered;
  return load();
}
