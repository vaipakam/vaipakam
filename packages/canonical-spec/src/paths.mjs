/**
 * The path runner's data (#3949, CanonicalSpecDesign §10.3): every path a
 * lifecycle model owes, written out as the steps a runner takes.
 *
 * A path is the obligation it answers (`model:<model> <kind> <key>`, exactly
 * as the catalogue names it), then the steps to take from the model's start
 * state, each with the state the model says it leaves. The steps before the
 * ones under test are the shortest way to the state the obligation starts
 * from; they are part of the path, so a runner checks them too.
 *
 * A step a model refuses is written with `refused: true` and the state it
 * must leave unchanged. Whether the code reverts or changes nothing is the
 * runner's driver to say: the model's rule is only that the state and every
 * balance stay as they were.
 *
 * Generated from the models and from nothing else, like the catalogue, so
 * the paths cannot list less than is owed.
 */
import { modelObligations, obligationId, rowKeys, routes, slug } from './catalogue.mjs';

/** The model's key as the catalogue writes it in `model:<key>`. */
export const modelKeyOf = (m) => slug(m.name);

/**
 * The shortest list of rows from the start state to each state reached from
 * it, by breadth-first search in row order, so the choice is deterministic.
 */
export function shortestPrefixes(m) {
  const to = new Map([[m.start, []]]);
  const queue = [m.start];
  while (queue.length) {
    const state = queue.shift();
    for (const r of m.steps) {
      if (r.From !== state || to.has(r.To)) continue;
      to.set(r.To, [...to.get(state), r]);
      queue.push(r.To);
    }
  }
  return to;
}

/** One taken step, as a runner reads it. */
const take = (keys, r, extra = {}) => ({ row: keys.get(r), from: r.From, step: r.Step, to: r.To, refused: false, ...extra });

/** Every path the model owes, in the catalogue's order. */
export function modelPaths(m, fundIds = new Set()) {
  const keys = rowKeys(m.steps);
  const byKey = new Map(m.steps.map((r) => [keys.get(r), r]));
  const prefix = shortestPrefixes(m);
  const reach = (state, id) => {
    const p = prefix.get(state);
    if (!p) throw new Error(`canonical-spec paths: ${id} starts from "${state}", which no step reaches from the start "${m.start}"`);
    return p.map((r) => take(keys, r, { setUp: true }));
  };
  const out = [];
  for (const o of modelObligations(m, fundIds)) {
    const id = obligationId(o);
    let steps;
    if (o.kind === 'step') {
      const r = byKey.get(o.key);
      steps = [...reach(r.From, id), take(keys, r)];
    } else if (o.kind === 'refused') {
      // "<state>.<step>": find the state and the step by their slugs.
      const state = m.states.find((s) => o.key.startsWith(`${slug(s)}.`));
      const step = m.steps.map((r) => r.Step).find((s) => o.key === `${slug(state)}.${slug(s)}`);
      steps = [...reach(state, id), { row: null, from: state, step, to: state, refused: true }];
    } else if (o.kind === 'pair') {
      const [a, b] = o.key.split('>').map((k) => byKey.get(k));
      steps = [...reach(a.From, id), take(keys, a), take(keys, b)];
    } else if (o.kind === 'route') {
      steps = o.key.split('>').map((k) => take(keys, byKey.get(k)));
    } else if (o.kind === 'dimension' || o.kind === 'dimension-pair') {
      // "<row>.<dimension>=<value>[,<dimension>=<value>]": the row key may
      // itself carry dots, so match it against the known keys.
      const rowKey = [...byKey.keys()].filter((k) => o.key.startsWith(`${k}.`)).sort((x, y) => y.length - x.length)[0];
      const r = byKey.get(rowKey);
      const values = Object.fromEntries(o.key.slice(rowKey.length + 1).split(',').map((kv) => kv.split('=')));
      steps = [...reach(r.From, id), take(keys, r, { values })];
    } else {
      throw new Error(`canonical-spec paths: no path rule for the obligation kind "${o.kind}" (${id})`);
    }
    out.push({ id, kind: o.kind, key: o.key, steps });
  }
  return out;
}

/** The file a runner reads for one model: deterministic, same model same bytes. */
export function renderModelPaths(m, fundIds = new Set()) {
  const doc = {
    model: modelKeyOf(m),
    name: m.name,
    source: `${m.file} line ${m.line}`,
    start: m.start,
    ends: m.ends,
    states: m.states,
    rows: m.steps.map((r) => ({ row: rowKeys(m.steps).get(r), from: r.From, step: r.Step, to: r.To })),
    routes: routes(m).length,
    paths: modelPaths(m, fundIds),
  };
  return `${JSON.stringify(doc, null, 2)}\n`;
}
