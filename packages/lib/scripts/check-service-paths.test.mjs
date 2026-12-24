/** Every path an app calls is served in the same tree (#5128). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { check, isServed, pagePaths, readTree, servedPaths, writtenPaths } from './check-service-paths.mjs';

const SERVICE = servedPaths(`
  if (url.pathname.startsWith('/loans')) {}
  if (url.pathname === '/loans/recent') {}
  const id = url.pathname.match(/^\\/loans\\/(\\d+)$/);
  if (url.pathname.startsWith('/notes/')) { const m = url.pathname.match(/^\\/notes\\/([^/]+)$/); }
  if (url.pathname.startsWith('/refresh/84532/')) {}
  if (url.pathname === '/priced/1inch') {}
  if (url.pathname === '/steps/status') {}
  if (url.pathname.startsWith('/steps/') && req.method === 'GET') return read(url.pathname.slice('/steps/'.length));
  function budgetFor(path) { if (path === '/quote' || path.startsWith('/priced/')) return 'QUOTE'; }
`);
const served = (p) => isServed(p, [SERVICE]);
const paths = (text) => writtenPaths('x.ts', text).map((p) => p.path);
const lists = (over = {}) => ({ requests: [], gaps: [], joined: [], elsewhere: {}, ...over });
const run = (text, l = lists(), pages = []) =>
  check({ written: writtenPaths('src/x.ts', text).map((p) => ({ app: 'a', file: 'src/x.ts', ...p })), services: [SERVICE], pages: { a: pages }, lists: l });

test('a service serves its exact paths, its parameters and what only a prefix covers', () => {
  assert.ok(served('/loans/recent') && served('/loans/*') && served('/notes/*') && served('/refresh/*/*'));
  // A word is never a parameter, and a block of spelled-out routes serves no other.
  assert.ok(!served('/loans/history') && !served('/notes/*/old') && !served('/loans') && !served('/refresh/*'));
});

test('a prefix that answers by itself serves beside a route spelled out under it', () => {
  assert.ok(served('/steps/status') && served('/steps/*'));
});

test('a written part that starts with a digit is that part, not a parameter', () => {
  assert.ok(served('/priced/1inch') && !served('/priced/2inch'));
  assert.ok(served('/refresh/84532/0xabc') && !served('/refresh/1/0xabc'));
  // A value fits a parameter, and a changing part may hold the written value.
  assert.ok(served('/loans/12') && served('/notes/0xabc') && served('/priced/*'));
});

test('only a test on the request path is a route: a caller budget serves nothing', () => {
  assert.ok(!served('/quote') && !served('/priced/history'));
});

test('a page does not stand in for a path asked of a service', () => {
  const pages = pagePaths('t.ts', "[{ path: '/offers/:id' }]");
  const l = lists({ requests: ['getJson'] });
  assert.match(run('getJson(`/offers/${id}?c=1`)', l, pages)[0], /is asked of a service here/);
  assert.match(run('indexer.getJson(own ? `/offers/${id}` : null)', l, pages)[0], /is asked of a service here/);
  assert.equal(run('open(`${indexerOrigin}/offers/${id}`)', lists(), pages).length, 1);
  assert.deepEqual(run('go(`/offers/${id}`)', lists(), pages), []);
});

test('a function handed a served path is named, and no name outlives its use', () => {
  assert.match(run("ask('/loans/recent')")[0], /ask\(\) is handed the service path \/loans\/recent/);
  assert.deepEqual(run("ask('/loans/recent')", lists({ requests: ['ask'] })), []);
  assert.match(run('', lists({ requests: ['ask'] }))[0], /requests ask is handed no path any more/);
});

test('a path is read from a string, a template, a chain and a choice', () => {
  assert.deepEqual(paths('get(`/loans/${id}?x=1`)'), ['/loans/*']);
  assert.deepEqual(paths('fetch(`${origin}/loans/recent`)'), ['/loans/recent']);
  assert.deepEqual(paths("fetch(indexer + '/refresh/' + n + '/' + hash)"), ['/refresh/*/*']);
  assert.deepEqual(paths("const p = a ? '/one' : '/two'"), ['/one', '/two']);
  assert.deepEqual(paths("fetch(indexer + (x ? '/one' : '/two') + '?y')"), ['/one', '/two']);
  assert.deepEqual(paths("fetch(indexer + '/' + path)"), ['/*']);
  assert.deepEqual(paths("import x from '/abs'; const r = a / b; const t = done + '/' + total;"), []);
});

test('a path nothing serves fails by file and line, unless it is a page or a file', () => {
  const [problem] = run("\nget('/loans/history')");
  assert.match(problem, /apps\/a\/src\/x\.ts:2 — \/loans\/history is not served/);
  const pages = pagePaths('t.ts', "[{ path: '/loans/:id' }, { path: '/lend' }]");
  assert.deepEqual(run("go(`/loans/${id}`); go(`/lend${q}`); icon('/logo.svg')", lists(), pages), []);
  // A page with a parameter does not excuse a service path with a word there.
  assert.equal(run("get('/loans/history')", lists(), pages).length, 1);
});

test('a known gap passes, and fails once it is served or not called any more', () => {
  const gaps = [{ app: 'a', path: '/watch/add', issue: 1 }];
  assert.deepEqual(run("post('/watch/add')", lists({ gaps })), []);
  assert.match(run('', lists({ gaps }))[0], /not called any more/);
  assert.match(run('', lists({ gaps: [{ app: 'a', path: '/loans/recent', issue: 1 }] }))[0], /is served now/);
});

test('a joined path names whole paths that are served, and no entry outlives its use', () => {
  const joined = [{ app: 'a', path: '/*', file: 'src/x.ts', calls: ['/loans/recent'] }];
  const text = "fetch(indexer + '/' + path)";
  assert.deepEqual(run(text, lists({ joined })), []);
  assert.match(run(text, lists({ joined: [{ ...joined[0], calls: ['/gone'] }] }))[0], /calls \/gone, which nothing serves/);
  assert.match(run('', lists({ elsewhere: { a: ['/tx/*'] } }))[0], /not needed any more/);
});

test('the tree: every path an app calls is served or named', () => {
  const tree = readTree();
  assert.deepEqual(check(tree), []);
  // Each service and each app is really read.
  for (const s of tree.services) assert.ok(s.exact.length > 10);
  for (const app of ['app', 'alpha05', 'alpha06']) assert.ok(tree.written.some((w) => w.app === app && isServed(w.path, tree.services)));
});
