#!/usr/bin/env node
/**
 * deploy-plan.mjs — a deploy's desired state and the plan derived from it
 * (#3111; deploy rehearsal design sections 3 and 16).
 *
 *   check <desired.json>
 *       Validates the desired-state file: known chain slugs, exactly one
 *       canonical chain, every keeper flag one the keeper reads, every setting
 *       complete, the Terms version published by the site. A main network
 *       must also arm every keeper flag permissionless-steps.json marks
 *       `launch: "required"`, and no network may arm a step without the flag
 *       of the pass it sits in, or turn on a feature with a step no keeper runs
 *       (a test network may, where the feature's row states the gap: keeperGap).
 *
 *   launch-flags
 *       Prints that list of required keeper flags, each with its reason.
 *
 *   plan <desired.json> [--anchor <unix>|today] [--env-file <path>]
 *       Prints the ordered plan `script/rehearse.sh --plan` executes and the
 *       operator follows for the real deploy: every deploy-script phase in its
 *       order, then each step the scripts do not take, as its exact command
 *       text (`cmd`). A step that has no command yet is printed as `manual`,
 *       which a rehearsal reports as not covered (its verdict is then never
 *       green). The plan's first comment carries the desired file's hash, so
 *       the plan digest the verdict records covers the file too.
 *
 *       Lanes and the canonical chain's expected reward sources are DERIVED
 *       from the chain set. The operator `.env` still carries them (the deploy
 *       scripts read them there), so the plan refuses when an `.env` value is
 *       missing or disagrees with the derived one, naming the value to set.
 *
 * Hand steps run from `contracts/`, in a shell that has loaded `.env` and
 * sourced `script/lib/rehearsal.sh` (for `vk_cast_send`). In a rehearsal the
 * driver provides both and sets `RPC` to the fork; in the real deploy `RPC` is
 * unset and each command falls back to the chain's own RPC variable.
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLAN_OFFERS, keeperLaunchList } from './check-permissionless-steps.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
export const CONTRACTS_DIR = join(HERE, '..');
export const REPO_ROOT = join(CONTRACTS_DIR, '..');

/** The chains deploy-testnet.sh / deploy-mainnet.sh know, by slug. */
/**
 * The chains the deploy scripts know. `canonicalReward` marks the chain
 * `Deployments.isCanonicalRewardChainId` names: the configure step makes it
 * the canonical reward chain whatever a desired-state file says, so the file's
 * role must agree (a test pins this set to that function). `ccipSelector` is
 * the CCIP chain selector `Deployments.ccipSelectorForChainId` maps the chain
 * to, which the configure step stores on each messenger's lane (a test pins
 * these to that function too).
 */
export const CHAINS = {
  'base-sepolia': { chainId: 84532, prefix: 'BASE_SEPOLIA', network: 'testnet', ccipSelector: '10344971235874465080', canonicalReward: true },
  sepolia: { chainId: 11155111, prefix: 'SEPOLIA', network: 'testnet', ccipSelector: '16015286601757825753' },
  'arb-sepolia': { chainId: 421614, prefix: 'ARB_SEPOLIA', network: 'testnet', ccipSelector: '3478487238524512106' },
  'op-sepolia': { chainId: 11155420, prefix: 'OP_SEPOLIA', network: 'testnet', ccipSelector: '5224473277236331295' },
  'bnb-testnet': { chainId: 97, prefix: 'BNB_TESTNET', network: 'testnet', ccipSelector: '13264668187771770619' },
  'polygon-amoy': { chainId: 80002, prefix: 'POLYGON_AMOY', network: 'testnet', ccipSelector: '16281711391670634445' },
};

/** The source of a testnet setting copied from the deployment being replaced (design ruling 2026-11-22, item 6b). */
export const CARRIED = 'carried from the deployment being replaced, not an owner decision';
const ROLE_RE = /^[A-Z][A-Z0-9_]*_ROLE$/;
/** The auto-pause watcher's role (#4190). Its account may hold no other. */
export const WATCHER_ROLE = 'WATCHER_ROLE';
const ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
const SIG_RE = /^[a-zA-Z_][a-zA-Z0-9_]*\(([a-z0-9,\[\]]|\([a-z0-9,\[\]]+\))*\)$/; // #4423: a tuple-list parameter, such as (uint256,uint256)[]
const GETTER_RE = /^[a-zA-Z_][a-zA-Z0-9_]*\([a-z0-9,\[\]]*\)\([a-z0-9,\[\]()]+\)$/;

/** The roles `LibAccessControl.grantableRoles()` lists, by constant name, read from its source. */
export function grantableRoles(root = REPO_ROOT) {
  const text = readFileSync(join(root, 'contracts/src/libraries/LibAccessControl.sol'), 'utf8');
  const body = text.match(/function grantableRoles\(\)[\s\S]*?\{([\s\S]*?)\n\s*\}/);
  if (!body) throw new Error('LibAccessControl.grantableRoles() not found');
  return [...body[1].matchAll(/roles\[\d+\]\s*=\s*([A-Z_]+);/g)].map((m) => m[1]);
}

/** Every `*_ENABLED` flag the keeper's environment type names. */
export function keeperFlags(root = REPO_ROOT) {
  const text = readFileSync(join(root, 'apps/keeper/src/env.ts'), 'utf8');
  return new Set([...text.matchAll(/^\s*([A-Z][A-Z0-9_]*_ENABLED)\?:\s*string;/gm)].map((m) => m[1]));
}

/** Published Terms versions → their keccak256 hash, from the site's list. */
export function termsVersions(root = REPO_ROOT) {
  const text = readFileSync(join(root, 'apps/www/src/pages/terms/versions.ts'), 'utf8');
  const out = new Map();
  for (const m of text.matchAll(/version:\s*(\d+),[\s\S]*?canonicalMdKeccak256:\s*'(0x[0-9a-f]{64})'/g)) {
    out.set(Number(m[1]), m[2]);
  }
  return out;
}

/**
 * The Diamond's getters that name another deployment contract: views with no
 * inputs that return one address, read from the combined Diamond ABI (#3893).
 * The readback refuses a zero answer from any of them unless the desired file
 * lists it under `notDeployedHere` with a reason.
 */
export function addressGetters(root = REPO_ROOT) {
  const abi = JSON.parse(readFileSync(join(root, 'packages/contracts/src/diamondAbi.json'), 'utf8'));
  return new Set(
    abi
      .filter((f) => f.type === 'function' && ['view', 'pure'].includes(f.stateMutability))
      .filter((f) => f.inputs.length === 0 && f.outputs.length === 1 && f.outputs[0].type === 'address')
      .map((f) => `${f.name}()`),
  );
}

/** The two switches that name the canonical chain; see {governedSwitches}. */
const CHAIN_ROLE_SWITCHES = new Set(['setIsCanonicalRewardChain', 'setCanonicalVPFIChain']);

/**
 * The Diamond's on/off switches an admin sets: every facet function that
 * takes one bool and checks ADMIN_ROLE, in its header or its body, or hands
 * the bool to `LibFeatureSwitch.set`, which checks the role for it. A
 * wallet's own on/off choices check no role, so they are not in it. Nor are
 * the two that say which chain is the canonical one: the file states that
 * once, as each chain's role, and the readback compares both with it
 * (`rewards.role`, `rewards.vpfiCanonical`).
 */
export function governedSwitches(root = CONTRACTS_DIR) {
  const dir = join(root, 'src/facets');
  const out = new Set();
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.sol'))) {
    const text = readFileSync(join(dir, f), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
    for (const [fn, name] of text.matchAll(/\bfunction\s+(\w+)\s*\(\s*bool(?:\s+\w+)?\s*\)(?:(?!\bfunction\b)[\s\S])*/g)) {
      if (!CHAIN_ROLE_SWITCHES.has(name) && /\b(external|public)\b/.test(fn) && /\bADMIN_ROLE\b|\bLibFeatureSwitch\.set\(/.test(fn)) out.add(`${name}(bool)`);
    }
  }
  return out;
}

export const SWITCH_KINDS = ['launchList', 'byDesign', 'awaitingRuling'];

const MIN_REASON = 20;

/** A word safe to reach the shell unquoted. */
const WORD_RE = /^[A-Za-z0-9_.:-]+$/;

/**
 * A setting's setter arguments, getter arguments and expected read-back words.
 * An argument is one plain word, or (#4423) a list for an array parameter:
 * each item a plain word, or a list of plain words for a tuple. A setter
 * such as setGraceBuckets((uint256,uint256)[]) takes its whole schedule that
 * way, as [["7","21600"],["30","86400"],...].
 */
export const settingArgs = (s) => s.args ?? (s.value === undefined ? [] : [s.value]);
export const settingExpect = (s) => s.expect ?? (s.value === undefined ? [] : [s.value]);

/**
 * A setting whose switch the Diamond has no read for carries `refusal` in
 * place of `getter`: a call that is always refused, and the setting's value
 * by the selector of the refusal. It is asked only once the network has
 * launched (a paused Diamond refuses every such call the same way).
 */
export const refusalAnswer = (refusal, errorText) => {
  const hits = Object.entries(refusal.answers).filter(([sel]) => String(errorText).toLowerCase().includes(sel));
  return hits.length === 1 ? hits[0][1] : undefined;
};

/** Every plain word in a setting's arguments, list arguments flattened. */
export const argWords = (args) => args.flatMap((a) => (Array.isArray(a) ? a.flatMap((t) => (Array.isArray(t) ? t : [t])) : [a]));

/** One argument as cast reads it: a word as is, a list as '[(a,b),(c,d)]'. */
export const castArg = (a) => (Array.isArray(a) ? `'[${a.map((t) => (Array.isArray(t) ? `(${t.join(',')})` : t)).join(',')}]'` : a);

/**
 * The read-backs of a setting: the getter at its getterArgs against its
 * expected words, then (#4423) each of `reads`, the same getter at other
 * arguments, for a setting one read cannot show whole (a schedule read back
 * at several loan lengths).
 */
export const settingReads = (s) => [
  { getterArgs: s.getterArgs ?? [], expect: settingExpect(s) },
  ...(s.reads ?? []).map((r) => ({ getterArgs: r.getterArgs ?? [], expect: r.expect ?? [] })),
];

/**
 * What is wrong with the SHAPE of a setting's arguments and read-backs, or
 * none. Everything that takes them apart (the checks below, the plan, the
 * read-back) relies on it: `args`, `expect` and every `getterArgs` are lists,
 * and `reads` is a list of { getterArgs, expect } with expected words.
 */
export function settingShapeProblems(s) {
  const p = [];
  for (const k of ['args', 'expect', 'getterArgs']) {
    if (s[k] !== undefined && !Array.isArray(s[k])) p.push(`${k} must be a list`);
  }
  const okRead = (r) => r !== null && typeof r === 'object' && Array.isArray(r.expect) && r.expect.length > 0
    && (r.getterArgs === undefined || Array.isArray(r.getterArgs));
  if (s.reads !== undefined && (!Array.isArray(s.reads) || !s.reads.every(okRead))) {
    p.push('reads must be a list of { getterArgs, expect } with expected words');
  }
  if (s.refusal !== undefined) {
    const { call, args, answers } = s.refusal ?? {};
    const sels = answers && typeof answers === 'object' ? Object.keys(answers) : [];
    const values = sels.map((x) => answers[x]);
    if (s.getter !== undefined || s.reads !== undefined) p.push('has a refusal in place of a getter, not both');
    if (!SIG_RE.test(call ?? '') || !Array.isArray(args) || args.some((a) => typeof a !== 'string' || !WORD_RE.test(a))) {
      p.push('refusal needs call, a signature, and args, a list of plain words');
    }
    // Both answers named, so the read-back tells the other value from a call
    // that failed for an unrelated reason.
    const want = settingExpect(s);
    if (sels.length < 2 || sels.some((x) => !/^0x[0-9a-f]{8}$/.test(x)) || new Set(values).size !== values.length || !Array.isArray(want) || want.length !== 1 || !values.includes(want[0])) {
      p.push('refusal.answers must give a distinct value for each of two or more error selectors, the wanted value among them');
    }
  }
  return p;
}

export const canonicalOf = (d) => Object.entries(d.chains).find(([, c]) => c.role === 'canonical')?.[0];
export const settingChains = (s, d) => (s.chains === 'all' ? Object.keys(d.chains) : s.chains);

/** The chains a `switches` entry covers: the ones it lists, or all. */
export const switchChains = (e, d) => e?.chains ?? Object.keys(d.chains);

/**
 * What is wrong with a file's `keeper.launchAssets`: the assets the keeper's
 * confidence readings start with, by chain, since a fresh chain has no loan or
 * offer to find them from. On mainnet they are named before the readings are
 * armed. The ONE rule for that list: `validate` refuses a file by it, and so
 * does the copy the services read
 * (packages/contracts/scripts/build-launch-assets.mjs).
 */
export function launchAssetProblems(d) {
  const p = [];
  const slugs = Object.keys(d.chains ?? {}).filter((s) => Object.hasOwn(CHAINS, s));
  const launchAssets = d.keeper?.launchAssets ?? {};
  for (const [s, list] of Object.entries(launchAssets)) {
    if (!slugs.includes(s)) p.push(`keeper.launchAssets: ${s} is not one of the file's chains`);
    if (!Array.isArray(list) || !list.length || list.some((a) => !ADDR_RE.test(a) || /^0x0{40}$/i.test(a))) p.push(`keeper.launchAssets.${s}: must be a list of asset addresses`);
    else if (new Set(list.map((a) => a.toLowerCase())).size !== list.length) p.push(`keeper.launchAssets.${s}: an asset is listed twice`);
  }
  if (d.network === 'mainnet') {
    for (const s of slugs) {
      if ((d.keeper?.armed?.[s] ?? []).includes('CONFIDENCE_READING_ENABLED') && !Object.hasOwn(launchAssets, s)) p.push(`keeper.armed.${s}: CONFIDENCE_READING_ENABLED needs every launch asset of the chain named in keeper.launchAssets.${s} first`);
    }
  }
  return p;
}

/**
 * The entries of the keeper's `CONFIDENCE_EXTRA_ASSETS`: every launch asset
 * the file names and every test token it lists, each for its own chain
 * (`chainId:address`). One keeper serves every chain from ONE setting, and a
 * second line for it in a settings file replaces the first, so the plan prints
 * this list once, whole, and never a part of it. A test token's address exists
 * only once the deploy has made it, so its entry carries its name instead.
 */
export function keeperExtraAssets(d, slugs) {
  const entries = slugs.flatMap((s) => [
    ...(d.keeper.launchAssets?.[s] ?? []).map((a) => `${CHAINS[s].chainId}:${a}`),
    ...(d.keeper.confidenceExtraAssets ?? []).map((name) => `${CHAINS[s].chainId}:<testnetMocks.${name}>`),
  ]);
  return [...new Set(entries)];
}

/** Whether the file turns `setter`, a switch, on for `chain`. Pure. */
export function turnedOn(d, setter, chain) {
  const row = (d.settings ?? []).find((s) => s.setter === setter && settingChains(s, d).includes(chain));
  const e = d.switches?.[setter];
  const expect = row ? settingExpect(row) : e && switchChains(e, d).includes(chain) ? e.expect : undefined;
  return expect?.[0] === 'true';
}

/**
 * Whether what a required keeper flag serves is offered on `chain`: `feature`
 * as a ledger row writes it (check-permissionless-steps.mjs), absent when the
 * flag serves every loan.
 */
export function offered(d, feature, chain) {
  if (feature === undefined || feature === 'always') return true;
  const own = PLAN_OFFERS.find((o) => feature === `keeper.${o}`);
  return own ? d.keeper?.[own] === true : turnedOn(d, feature, chain);
}

/** Problems with a desired-state file, as strings. Pure over its inputs. */
export function validate(d, { flags, terms, getters, switches, launch = keeperLaunchList() }) {
  const p = [];
  if (!d || typeof d !== 'object') return ['not a JSON object'];
  if (!['testnet', 'mainnet'].includes(d.network)) p.push(`network must be testnet or mainnet`);
  const slugs = Object.keys(d.chains ?? {});
  if (!slugs.length) p.push('no chains');
  for (const s of slugs) {
    if (!CHAINS[s]) p.push(`chain ${s}: not a chain the deploy scripts know`);
    else if (CHAINS[s].network !== d.network) p.push(`chain ${s}: not a ${d.network} chain`);
    if (!['canonical', 'mirror'].includes(d.chains[s]?.role)) p.push(`chain ${s}: role must be canonical or mirror`);
    else if (CHAINS[s] && (d.chains[s].role === 'canonical') !== Boolean(CHAINS[s].canonicalReward)) {
      p.push(`chain ${s}: role ${d.chains[s].role} disagrees with the deploy scripts, which make ${Object.keys(CHAINS).filter((c) => CHAINS[c].canonicalReward).join(', ')} the canonical reward chain`);
    }
  }
  const canon = slugs.filter((s) => d.chains[s]?.role === 'canonical');
  if (canon.length !== 1) p.push(`exactly one canonical chain is needed (found ${canon.length})`);

  const r = d.rewards ?? {};
  if (r.anchor !== null && r.anchor !== undefined && !(Number.isInteger(r.anchor) && r.anchor % 86400 === 0)) {
    p.push('rewards.anchor must be null or a unix time at 00:00 UTC');
  }
  if (!/^[1-9][0-9]*$/.test(String(r.baseRewardPoolVpfi ?? ''))) p.push('rewards.baseRewardPoolVpfi must be a whole number of VPFI');
  if (r.poolFundedFrom !== undefined && !/^[A-Z][A-Z0-9_]*$/.test(r.poolFundedFrom)) p.push(`rewards.poolFundedFrom must be a signing role name, or ${MINTED}`);
  if (r.poolFundedFrom === MINTED && d.network !== 'testnet') p.push(`rewards.poolFundedFrom: ${MINTED} is for a test network; a main network's pool is paid from tokens that exist`);

  const roles = d.roles ?? {};
  for (const k of ['admin', 'deployer', 'treasury']) {
    if (!/^[A-Z][A-Z0-9_]*_ADDRESS$/.test(roles[k] ?? '')) p.push(`roles.${k} must name the .env variable carrying the address`);
  }
  for (const [name, holder] of Object.entries(roles.bots ?? {})) {
    if (!ADDR_RE.test(holder?.address ?? '')) p.push(`roles.bots.${name}: address missing or malformed`);
    if (!Array.isArray(holder?.roles) || !holder.roles.length || holder.roles.some((x) => !ROLE_RE.test(x))) {
      p.push(`roles.bots.${name}: roles must be a list of *_ROLE names`);
    }
  }
  const known = grantableRoles();
  for (const [role, e] of Object.entries(roles.unheld ?? {})) {
    if (!known.includes(role) || role === 'DEFAULT_ADMIN_ROLE') p.push(`roles.unheld: ${role} is not a grantable role the admin can give up`);
    if (!String(e?.reason ?? '').trim()) p.push(`roles.unheld.${role}: reason must say why nobody holds it`);
    for (const [name, holder] of Object.entries(roles.bots ?? {})) {
      if (Array.isArray(holder?.roles) && holder.roles.includes(role)) p.push(`roles.bots.${name}: ${role} is under roles.unheld, so nobody may hold it`);
    }
  }
  // Asked of the account, not of the entry: two entries may name one address.
  const held = new Map();
  for (const [name, holder] of Object.entries(roles.bots ?? {})) {
    if (!Array.isArray(holder?.roles)) continue;
    const key = String(holder.address ?? '').toLowerCase();
    const h = held.get(key) ?? { names: [], roles: new Set() };
    h.names.push(name);
    for (const x of holder.roles) h.roles.add(x);
    held.set(key, h);
  }
  for (const h of held.values()) {
    if (h.roles.has(WATCHER_ROLE) && h.roles.size > 1) {
      p.push(`roles.bots.${h.names.join(', ')}: the account holding ${WATCHER_ROLE} may hold no other role (the auto-pause watcher sends nothing otherwise)`);
    }
  }
  if (d.records?.keeperAddress !== undefined && !Object.prototype.hasOwnProperty.call(roles.bots ?? {}, d.records.keeperAddress)) {
    p.push(`records.keeperAddress names ${d.records.keeperAddress}, which is not under roles.bots`);
  }

  // The live Diamonds' open offers and loans: the contracts phase refuses to
  // replace a Diamond that still holds them unless the owner's decision to
  // leave them behind is recorded here (with its reason) and passed on.
  if (d.priorDiamonds !== undefined) {
    if (d.priorDiamonds?.openState !== 'orphan') p.push('priorDiamonds.openState must be "orphan" (or leave priorDiamonds out, and the contracts phase refuses a Diamond with open offers or loans)');
    if (typeof d.priorDiamonds?._why !== 'string' || !d.priorDiamonds._why.trim()) p.push('priorDiamonds._why must record the owner decision');
  }

  if (d.terms !== undefined) {
    if (!terms.has(d.terms.version)) p.push(`terms.version ${d.terms.version} is not published in apps/www/src/pages/terms/versions.ts`);
  }

  for (const [i, s] of (d.settings ?? []).entries()) {
    const where = `settings[${i}] ${s.setter ?? ''}`;
    if (!SIG_RE.test(s.setter ?? '')) p.push(`${where}: setter must be a signature like setX(bool)`);
    if (s.refusal === undefined && !GETTER_RE.test(s.getter ?? '')) p.push(`${where}: getter must be a signature with its return, like getX()(bool)`);
    const shape = settingShapeProblems(s);
    p.push(...shape.map((m) => `${where}: ${m}`));
    if (!shape.length) {
      const listArgs = settingArgs(s).filter(Array.isArray);
      if (listArgs.some((a) => !a.length || a.some((t) => Array.isArray(t) && (!t.length || t.some(Array.isArray))))) {
        p.push(`${where}: a list argument needs items, each a plain word or a list of plain words`);
      }
      const words = [...argWords(settingArgs(s)), ...settingReads(s).flatMap((r) => [...r.getterArgs, ...r.expect])];
      if (!settingArgs(s).length || !settingExpect(s).length) p.push(`${where}: needs value, or args and expect`);
      // An allow-list, not a deny-list: a word reaches the shell unquoted, so
      // anything but letters, digits and . _ : - is refused (#4423).
      if (words.some((w) => typeof w !== 'string' || !WORD_RE.test(w))) p.push(`${where}: each value must be one plain word`);
    }
    if (typeof s.source !== 'string' || s.source.length < 10) p.push(`${where}: source must say where the value comes from (an owner decision, or "${CARRIED}")`);
    else if (s.source === CARRIED && d.network === 'mainnet') p.push(`${where}: a mainnet value is the owner's to decide; a carried row is refused`);
    const on = s.chains === 'all' ? slugs : s.chains;
    if (!Array.isArray(on) || !on.length || on.some((c) => !slugs.includes(c))) p.push(`${where}: chains must be "all" or a list of the file's chains`);
  }

  // Every admin switch is stated once on every chain: a settings row, or an
  // entry here that says who decides it. A switch in neither place refuses
  // the file, so a new one is never deployed off without a record.
  const stated = new Set((d.settings ?? []).flatMap((s) => (s.chains === 'all' || Array.isArray(s.chains) ? settingChains(s, d).map((c) => `${s.setter} ${c}`) : [])));
  for (const [sw, e] of Object.entries(d.switches ?? {})) {
    const at = `switches.${sw}`;
    if (switches && !switches.has(sw)) p.push(`${at}: not a switch an admin sets on the Diamond`);
    if (!SWITCH_KINDS.includes(e?.kind)) p.push(`${at}: kind must be ${SWITCH_KINDS.join(', ')}`);
    if (typeof e?.reason !== 'string' || e.reason.trim().length < MIN_REASON) p.push(`${at}: needs a reason of at least ${MIN_REASON} characters`);
    if (e?.getter !== undefined && !GETTER_RE.test(e.getter)) p.push(`${at}: getter must be a signature with its return, like getX()(bool)`);
    if (e?.kind === 'awaitingRuling') {
      if (e.expect !== undefined) p.push(`${at}: a switch awaiting a ruling has no expected value`);
      if (d.network === 'mainnet') p.push(`${at}: a mainnet file may hold no switch awaiting a ruling`);
    } else if (!e?.getter || !Array.isArray(e?.expect) || e.expect.length !== 1 || !['true', 'false'].includes(e.expect[0])) {
      p.push(`${at}: needs a getter and expect, ["true"] or ["false"]`);
    }
    if (e?.chains !== undefined && (!Array.isArray(e.chains) || !e.chains.length || e.chains.some((c) => !slugs.includes(c)))) {
      p.push(`${at}: chains must list the file's chains it covers (leave it out for all)`);
      continue;
    }
    for (const c of switchChains(e, d)) {
      if (stated.has(`${sw} ${c}`)) p.push(`${at}: also a settings row on ${c}; state it once`);
      stated.add(`${sw} ${c}`);
    }
  }
  for (const sw of switches ?? []) {
    const missing = slugs.filter((c) => !stated.has(`${sw} ${c}`));
    if (missing.length) p.push(`${sw}: a switch an admin sets on the Diamond that the file does not state on ${missing.join(', ')}; add a settings row, or a switches entry with its reason`);
  }

  const armed = d.keeper?.armed ?? {};
  for (const s of slugs) if (!Array.isArray(armed[s])) p.push(`keeper.armed: no list for ${s}`);
  // The keeper reads one environment for every network it serves, so a flag
  // armed for one is armed for all: lists that differ describe no machine.
  const lists = slugs.filter((s) => Array.isArray(armed[s])).map((s) => [s, [...armed[s]].sort().join(' ')]);
  for (const [s, l] of lists.slice(1)) {
    if (l !== lists[0][1]) p.push(`keeper.armed.${s}: differs from ${lists[0][0]}'s list; a flag is set once per machine, for every network`);
  }
  // What the apps offer that no contract switch turns on: a main network says
  // yes or no to each, so a keeper step behind one is never left out unseen.
  for (const o of PLAN_OFFERS) {
    const v = d.keeper?.[o];
    if (typeof v !== 'boolean' && (v !== undefined || d.network === 'mainnet')) p.push(`keeper.${o}: must be true or false; it says whether the apps offer this`);
  }
  const extra = d.keeper?.confidenceExtraAssets;
  if (extra !== undefined && (!Array.isArray(extra) || !extra.length || extra.some((x) => !/^[A-Za-z][A-Za-z0-9]*$/.test(x)))) {
    p.push('keeper.confidenceExtraAssets must list testnetMocks names from addresses.json');
  }
  for (const [s, list] of Object.entries(armed)) {
    if (!slugs.includes(s)) p.push(`keeper.armed: ${s} is not one of the file's chains`);
    for (const f of list ?? []) if (!flags.has(f)) p.push(`keeper.armed.${s}: ${f} is not a flag the keeper reads (apps/keeper/src/env.ts)`);
    if ((list ?? []).length && !(list ?? []).includes('KEEPER_ENABLED')) p.push(`keeper.armed.${s}: KEEPER_ENABLED is needed for any pass to run`);
    for (const f of list ?? []) {
      // A step in a pass with no flag of its own runs with the keeper; one in
      // several passes does something as soon as one of them is on.
      const parents = [...(launch.parents.get(f)?.values() ?? [])];
      if (parents.length && parents.every((x) => x && !list.includes(x))) {
        const gates = [...new Set(parents)].join(' or ');
        p.push(`keeper.armed.${s}: ${f} arms a step of a pass that ${gates} gates, so it does nothing without ${gates}`);
      }
      const oneOf = launch.needsOneOf?.get(f);
      if (oneOf && !oneOf.some((x) => list.includes(x))) p.push(`keeper.armed.${s}: ${f} writes nothing without one of ${oneOf.join(', ')}`);
    }
    // One list for every main network: a pass with nothing to do there stays idle.
    if (d.network === 'mainnet') {
      for (const [f, { reason, feature, step }] of launch.required) {
        if (!offered(d, feature, s)) continue;
        if (!(list ?? []).includes(f)) p.push(`keeper.armed.${s}: ${f} is required on a main network (${reason}: ${step})`);
      }
    }
  }
  // Every network, the test networks included: a feature stays off until a
  // keeper runs each step it needs (AGENTS.md, "The feature's switch waits").
  // A test network may differ only where the feature's own row says so, by the
  // gap's issue and with a reason; a main network never may.
  const gapStated = (feature, issue, s) =>
    d.network === 'testnet' &&
    (d.settings ?? []).some((x) => x.setter === feature && settingChains(x, d).includes(s) && String(x.keeperGap?.[issue] ?? '').trim().length >= 10);
  for (const s of slugs) {
    for (const { step, feature, issue } of launch.gaps ?? []) {
      if (offered(d, feature, s) && !gapStated(feature, issue, s)) p.push(`${feature}: on for ${s}, and no keeper runs ${step} yet (${issue}); it stays off until one does`);
    }
  }
  // A statement whose gap is closed is taken out again, so none outlives its reason.
  for (const [i, x] of (d.settings ?? []).entries()) {
    for (const issue of Object.keys(x.keeperGap ?? {})) {
      if (!(launch.gaps ?? []).some((g) => g.feature === x.setter && g.issue === issue)) p.push(`settings[${i}] ${x.setter}: keeperGap names ${issue}, which is no open keeper gap of this switch`);
    }
  }
  p.push(...launchAssetProblems(d));

  if (d.serviceCapacityEscrow !== undefined) {
    const e = d.serviceCapacityEscrow;
    if (e !== 'all' && !(Array.isArray(e) && e.every((c) => slugs.includes(c)))) p.push('serviceCapacityEscrow must be "all" or a list of the file\'s chains');
  }
  if (d.sanctionsClearance !== undefined) {
    const { attestor, timelocks, freshTimelocks } = d.sanctionsClearance ?? {};
    if (!slugs.includes(attestor)) p.push('sanctionsClearance.attestor must be one of the file\'s chains');
    if (!Array.isArray(timelocks) || !timelocks.length || timelocks.some((t) => !slugs.includes(t) || t === attestor) || new Set(timelocks).size !== timelocks.length) {
      p.push('sanctionsClearance.timelocks must list other chains of the file, each once');
    }
    if (freshTimelocks !== undefined) {
      if (!Array.isArray(freshTimelocks) || !freshTimelocks.length || freshTimelocks.some((t) => !(timelocks ?? []).includes(t)) || new Set(freshTimelocks).size !== freshTimelocks.length) {
        p.push('sanctionsClearance.freshTimelocks must list chains of sanctionsClearance.timelocks, each once');
      }
      if (d.network !== 'testnet') p.push('sanctionsClearance.freshTimelocks: DeploySanctionsDelisting refuses a main network');
    }
  }
  // #3893: a deployment getter allowed to answer zero, per chain (design
  // ruling 2026-11-22). Two kinds: `venue`, an outside contract that does not
  // exist on the chain, recorded with the venue's own published deployment
  // list and the date it was read; `byDesign`, a zero the canonical/mirror
  // split explains. It is a recorded fact, never a default. On mainnet every
  // entry needs the owner's recorded acceptance.
  for (const [g, e] of Object.entries(d.notDeployedHere ?? {})) {
    const at = `notDeployedHere.${g}`;
    if (getters && !getters.has(g)) p.push(`${at}: not a Diamond getter that returns one address (no inputs)`);
    if (typeof e?.reason !== 'string' || e.reason.trim().length < MIN_REASON) p.push(`${at}: needs a reason of at least ${MIN_REASON} characters`);
    const on = e?.chains === 'all' ? slugs : e?.chains;
    if (!Array.isArray(on) || !on.length || on.some((c) => !slugs.includes(c))) p.push(`${at}: chains must be "all" or a list of the file's chains`);
    if (!['venue', 'byDesign'].includes(e?.kind)) p.push(`${at}: kind must be venue or byDesign`);
    if (e?.kind === 'venue') {
      if (!/^https:\/\/\S+$/.test(e.evidence?.list ?? '')) p.push(`${at}: a venue entry needs evidence.list, the venue's published deployment list (https URL)`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(e.evidence?.checked ?? '')) p.push(`${at}: a venue entry needs evidence.checked, the date the list was read (YYYY-MM-DD)`);
    }
    if (d.network === 'mainnet' && !(/^\d{4}-\d{2}-\d{2}$/.test(e?.ownerAccepted?.on ?? '') && typeof e?.ownerAccepted?.ref === 'string' && e.ownerAccepted.ref.length >= 10)) {
      p.push(`${at}: on mainnet a zero is allowed only with the owner's recorded acceptance (ownerAccepted.on, ownerAccepted.ref)`);
    }
  }
  // #3893: a getter whose zero is awaiting a design ruling: reported, neither
  // met nor failed. Refused on mainnet, where every row must be decided.
  for (const [g, e] of Object.entries(d.awaitingRuling ?? {})) {
    const at = `awaitingRuling.${g}`;
    if (getters && !getters.has(g)) p.push(`${at}: not a Diamond getter that returns one address (no inputs)`);
    if (typeof e?.reason !== 'string' || e.reason.trim().length < MIN_REASON) p.push(`${at}: needs a reason of at least ${MIN_REASON} characters`);
    if (d.notDeployedHere?.[g]) p.push(`${at}: also listed under notDeployedHere`);
    if (d.network === 'mainnet') p.push(`${at}: a mainnet file may hold no getter awaiting a ruling`);
  }
  // #3893: contracts a run creates and deliberately does not record, by name.
  for (const [name, why] of Object.entries(d.notRecorded ?? {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) p.push(`notRecorded.${name}: must be a contract name`);
    if (typeof why !== 'string' || why.trim().length < MIN_REASON) p.push(`notRecorded.${name}: needs a reason of at least ${MIN_REASON} characters`);
  }
  if (d.terms?.minAgeSec !== undefined && !(Number.isInteger(d.terms.minAgeSec) && d.terms.minAgeSec >= 0)) p.push('terms.minAgeSec must be a whole number of seconds');
  for (const [i, m] of (d.manual ?? []).entries()) {
    if (!m.after || !['configure', 'launch'].includes(m.after)) p.push(`manual[${i}]: after must be configure or launch`);
    if (!m.what || m.what.length < 20) p.push(`manual[${i}]: needs a description (what)`);
  }
  return p;
}

/** Lanes per chain: the canonical chain reaches every mirror, a mirror only the canonical. Pure. */
export function derivedLanes(d) {
  const canon = canonicalOf(d);
  const out = {};
  for (const s of Object.keys(d.chains)) {
    const ids = s === canon ? Object.keys(d.chains).filter((x) => x !== canon).map((x) => CHAINS[x].chainId) : [CHAINS[canon].chainId];
    out[s] = ids.sort((a, b) => a - b);
  }
  return out;
}

/** The canonical chain's expected reward sources: every chain, itself included. Pure. */
export function derivedRewardSources(d) {
  return Object.keys(d.chains).map((s) => CHAINS[s].chainId).sort((a, b) => a - b);
}

const idSet = (v) => String(v ?? '').split(',').map((x) => x.trim()).filter(Boolean).map(Number).sort((a, b) => a - b).join(',');

/**
 * Values of the named variables as the deploy resolves them: the env file, or
 * each of a list of them in order (settings, then secrets), is read by the deploy scripts' own loader (`lib/load-env.sh`), in a child
 * shell, over this process's environment, with key variables dropped. One
 * parser, so quoting, inline comments and an exported value the file
 * replaces are taken exactly as the deploy takes them. Returns
 * `{ values }`, or `{ error }` when the loader refuses the file.
 */
export function loaderValues(envFile, names, env = process.env) {
  // A committed script reads the file; the path and the names reach it only
  // as arguments, never as command text. The path is still resolved and
  // required to be a regular file, and every name to be UPPER_SNAKE.
  const files = [];
  for (const f of [envFile].flat()) {
    const file = resolve(f);
    let st;
    try { st = statSync(file); } catch { return { error: `${f}: no such file` }; }
    if (!st.isFile()) return { error: `${f}: not a regular file` };
    files.push(file);
  }
  if (!names.every((n) => /^[A-Z_][A-Z0-9_]*$/.test(n))) return { error: 'a variable name is not UPPER_SNAKE' };
  const r = spawnSync('bash', [join(HERE, 'lib', 'env-values.sh'), ...files, '--', ...names], { encoding: 'utf8', env });
  if (r.status !== 0) return { error: (r.stderr || '').trim().split('\n').filter((l) => /^Error/.test(l)).join('; ') || `the loader refused ${[envFile].flat().join(', ')}` };
  const parts = r.stdout.split('\0');
  const values = {};
  for (let i = 0; i + 1 < parts.length; i += 2) values[parts[i]] = parts[i + 1];
  return { values };
}

/** Disagreements between the derived topology and the operator's env. Pure. */
export function envDisagreements(d, env) {
  const p = [];
  const lanes = derivedLanes(d);
  for (const [s, ids] of Object.entries(lanes)) {
    const v = `CCIP_LANE_CHAIN_IDS_${CHAINS[s].prefix}`;
    if (!env[v]) p.push(`${v} is not set; the chain set gives ${ids.join(',')}`);
    else if (idSet(env[v]) !== ids.join(',')) p.push(`${v}=${env[v]}, but the chain set gives ${ids.join(',')}`);
  }
  if (env.CCIP_LANE_CHAIN_IDS) p.push('CCIP_LANE_CHAIN_IDS (the one-run override) is set; a planned deploy uses the per-chain values only');
  const src = derivedRewardSources(d).join(',');
  if (!env.REWARD_EXPECTED_SOURCE_CHAIN_IDS) p.push(`REWARD_EXPECTED_SOURCE_CHAIN_IDS is not set; the chain set gives ${src}`);
  else if (idSet(env.REWARD_EXPECTED_SOURCE_CHAIN_IDS) !== src) p.push(`REWARD_EXPECTED_SOURCE_CHAIN_IDS=${env.REWARD_EXPECTED_SOURCE_CHAIN_IDS}, but the chain set gives ${src}`);
  return p;
}

const VPFI_DECIMALS = 18n;

/** The mock assets ConfigureRateReference gives a series, by their testnetMocks name (its `_plans`; a test pins them). */
export const RATE_SERIES_ASSETS = ['liquidToken2', 'mWeth', 'liquidToken'];
/** Its `MIN_SPACING` and a minute more: a proposed series' first figure needs that much time. */
export const RATE_SERIES_WAIT_SEC = 16 * 60;

/** The records of the sanctions contracts a fresh deploy carries on, which the admin has to own alone (AcceptSanctionsHandover's two; a test pins them). */
export const CARRIED_SANCTIONS = ['sanctionsList', 'sanctionsOracleStandIn'];

/** `rewards.poolFundedFrom` when the pool's amount is newly minted to the admin. */
export const MINTED = 'MINT';

/**
 * Why a hand step could not be run again after a stop inside it; null when it
 * can. The sending program repeats a line from its beginning, so a step that
 * sends holds one send, at its end, and before it only values and pauses: a
 * check of the state before the send would refuse the repeat, and a second
 * send could find the first one's change gone. Checks, and changes to a
 * record, are steps of their own.
 */
export function notRepeatable(text) {
  const sends = text.match(/\bvk_cast_send\b|--broadcast\b/g)?.length ?? 0;
  if (sends > 1) return 'it sends more than once';
  if (sends === 0) return null;
  // The parts of the step, each `$(…)` read as one word: a value may hold any reading.
  let flat = text;
  for (let was = ''; was !== flat;) [was, flat] = [flat, flat.replace(/\$\(\([^()]*\)\)|\$\([^()]*\)|'[^']*'/g, 'x')];
  const parts = flat.split(/;|&&|\|\|?|\n/).map((x) => x.trim()).filter(Boolean);
  // A quoted value and a bare one start differently, so a text has one reading.
  const values = /^[A-Za-z_]\w*=("[^"]*"|[^\s"]\S*|)(\s+[A-Za-z_]\w*=("[^"]*"|[^\s"]\S*|))*$/;
  const other = parts.slice(0, -1).find((x) => !values.test(x) && !/^sleep \d+$/.test(x) && x !== 'set -eo pipefail');
  if (other) return `it does something else before or after its send: ${other}`;
  return /\bvk_cast_send\b|--broadcast\b/.test(parts.at(-1)) ? null : 'its send is not the last thing it does';
}

/**
 * Replaces a chain's recorded sanctions delisting timelock with a new one:
 * the old one first loses its right to delist, so the two are never both
 * removers of the list, then its record goes and the deploy script makes,
 * appoints and records the new one. Every step is read back.
 */
function freshTimelockSteps(slug) {
  const file = `F="\${VAIPAKAM_REHEARSAL_ROOT:-deployments}/${slug}/addresses.json"; S=$(jq -er .sanctionsList "$F");`;
  const recorded = 'T=$(jq -er .sanctionsDelistingTimelock "$F");';
  const isRemover = `$(cast call "$S" 'isRemover(address)(bool)' "$T" --rpc-url "$R")`;
  return [
    `${on(slug)} ${file} ${recorded} vk_cast_send ADMIN "$S" 'setRemover(address,bool)' "$T" false --rpc-url "$R"`,
    `${on(slug)} ${file} ${recorded} test "${isRemover}" = false`,
    `${on(slug)} ${file} N=$(mktemp); jq 'del(.sanctionsDelistingTimelock)' "$F" > "$N"; cp "$N" "$F"`,
    `${on(slug)} forge script script/DeploySanctionsDelisting.s.sol --rpc-url "$R" --broadcast --slow`,
    // The old one is no remover any more, so one that is one is the new one.
    `${on(slug)} ${file} ${recorded} test "${isRemover}" = true; test "$(cast call "$T" 'isProposer(address)(bool)' "$SANCTIONS_DELISTER_ADDRESS" --rpc-url "$R")" = true`,
  ];
}

/**
 * Mints `wei` VPFI to the admin on a test network. The Diamond holds the
 * minting right and is still paused here, so its own mint refuses: the
 * token's owner (the admin) is the minter for this one mint and hands the
 * right back at once. The pauses let an RPC that answers from several nodes
 * catch up with the call before it. The supply is read against what a new
 * token starts with, so the check needs no figure from before the mint.
 */
function mintToAdminSteps(prefix, wei) {
  const send = (call) => `${prefix} vk_cast_send ADMIN "$V" ${call} --rpc-url "$R"`;
  const read = (what) => `$(cast call "$V" '${what}()(uint256)' --rpc-url "$R" | cut -d' ' -f1)`;
  return [
    send(`'setMinter(address)' "$(vk_role_address ADMIN)"`),
    send(`'mint(address,uint256)' "$(vk_role_address ADMIN)" ${wei}`).replace('vk_cast_send', 'sleep 6; vk_cast_send'),
    send(`'setMinter(address)' "$D"`).replace('vk_cast_send', 'sleep 6; vk_cast_send'),
    `${prefix} sleep 6; test "$(cast call "$V" 'minter()(address)' --rpc-url "$R")" = "$(cast to-check-sum-address "$D")"; I=${read('INITIAL_MINT')}; test "${read('totalSupply')}" = "$(node -p "String(\${I}n + ${wei}n)")"`,
  ];
}

/** The prefix every hand step on a chain starts with: its name (which the
 *  shared send helpers pin the chain's gas price by), its Diamond and its RPC. */
function on(slug) {
  return `VK_CHAIN=${slug}; D=$(jq -r .diamond "\${VAIPAKAM_REHEARSAL_ROOT:-deployments}/${slug}/addresses.json"); R="\${RPC:-$${CHAINS[slug].prefix}_RPC_URL}";`;
}

/** The ordered plan as text. Pure over its arguments. */
export function buildPlan(d, { anchor, terms, desiredDigest, desiredPath }) {
  const slugs = Object.keys(d.chains);
  const canon = canonicalOf(d);
  const mirrors = slugs.filter((s) => s !== canon);
  const ordered = [canon, ...mirrors];
  const L = [];
  const step = (s, phase, ...flags) => L.push(`step ${s} ${phase}${flags.length ? ` ${flags.join(' ')}` : ''}`);
  const cmd = (s, text) => {
    if (text.includes('#')) throw new Error(`a hand step may not contain '#': ${text}`);
    const why = notRepeatable(text);
    if (why) throw new Error(`a hand step has to bear being run again after a stop, and this one cannot: ${why}`);
    L.push(`cmd ${s} -- ${text}`);
  };
  const manual = (s, text) => L.push(`manual ${s} -- ${text.replace(/#/g, 'no.')}`);
  const say = (t) => L.push(`# ${t}`);

  L.push(`# desired ${desiredPath} sha256 ${desiredDigest}`);
  L.push(`# generated by script/deploy-plan.mjs; do not edit by hand.`);
  L.push(`# Hand steps run from contracts/ with .env loaded and script/lib/rehearsal.sh sourced.`);
  L.push(`chains ${ordered.join(' ')}`);
  say('Deploy-script phases (docs/ops/TestnetFreshDeployGuide.md section 3).');
  for (const s of ordered) step(s, 'preflight');
  if (d.network === 'testnet') {
    say('Accept the carried sanctions contracts where a transfer to the admin waits; nothing is sent where the admin owns them already. Then read each one back.');
    for (const s of ordered) {
      cmd(s, `${on(s)} forge script script/AcceptSanctionsHandover.s.sol --rpc-url "$R" --broadcast --slow`);
      // Each comparison decides, and an unreadable answer or record matches nothing.
      const lower = `tr 'A-F' 'a-f'`;
      const read = (what) => `$(cast call "$C" '${what}()(address)' --rpc-url "$R" | ${lower})`;
      cmd(s, `set -eo pipefail; ${on(s)} F="\${VAIPAKAM_REHEARSAL_ROOT:-deployments}/${s}/addresses.json"; A=$(vk_role_address ADMIN | ${lower}); K=$(jq -er '[.${CARRIED_SANCTIONS.join(', .')}] | map(select(. != null)) | join(" ")' "$F"); for C in $K; do test "${read('owner')}" = "$A"; test "${read('pendingOwner')}" = 0x0000000000000000000000000000000000000000; done`);
    }
  }
  const orphan = d.priorDiamonds?.openState === 'orphan' ? ['--confirm-orphans-prior-onchain-state'] : [];
  for (const s of ordered) step(s, 'contracts', '--confirm-i-have-multisig-ready', '--fresh', ...orphan);
  for (const s of ordered) step(s, 'ccip-wire');
  for (const s of ordered) if (d.chains[s].swapAdapters) step(s, 'swap-adapters');
  for (const s of ordered) step(s, 'testnet-mocks');
  for (const s of ordered) step(s, 'configure');

  // The configure phase switches it on itself (#3971, DiamondConfigSpell) and
  // then writes the record from the chain, so the plan only reads both back. `set -eo pipefail`
  // is in the text: the second line holds two comparisons, and each decides.
  say('Reward custody: the configure phase activated and recorded it; read both back (guide 5.4).');
  for (const s of ordered) {
    const f = `"\${VAIPAKAM_REHEARSAL_ROOT:-deployments}/${s}/reward-custody-activated.json"`;
    const lower = `tr 'A-F' 'a-f'`;
    cmd(s, `${on(s)} test "$(cast call "$D" 'rewardCustodyActivated()(bool)' --rpc-url "$R")" = true`);
    cmd(s, `set -eo pipefail; ${on(s)} test "$(jq -er .diamond ${f} | ${lower})" = "$(echo "$D" | ${lower})"; test "$(jq -er .holder ${f} | ${lower})" = "$(cast call "$D" 'rewardCustodyHolder()(address)' --rpc-url "$R" | ${lower})"`);
  }

  say('Bot roles, and the keeper address record the app reads (guide 5.2).');
  for (const s of ordered) {
    for (const [, holder] of Object.entries(d.roles.bots ?? {})) {
      for (const role of holder.roles) {
        cmd(s, `${on(s)} vk_cast_send ADMIN "$D" 'grantRole(bytes32,address)' $(cast keccak ${role}) ${holder.address} --rpc-url "$R"`);
        cmd(s, `${on(s)} test "$(cast call "$D" 'hasRole(bytes32,address)(bool)' $(cast keccak ${role}) ${holder.address} --rpc-url "$R")" = true`);
      }
    }
    // The deploy gave the admin every role; it gives up the ones nobody holds.
    for (const role of Object.keys(d.roles.unheld ?? {})) {
      cmd(s, `${on(s)} vk_cast_send ADMIN "$D" 'renounceRole(bytes32,address)' $(cast keccak ${role}) "$(vk_role_address ADMIN)" --rpc-url "$R"`);
      cmd(s, `${on(s)} test "$(cast call "$D" 'hasRole(bytes32,address)(bool)' $(cast keccak ${role}) "$(vk_role_address ADMIN)" --rpc-url "$R")" = false`);
    }
    if (d.records?.keeperAddress) {
      const a = d.roles.bots[d.records.keeperAddress].address;
      const f = `"\${VAIPAKAM_REHEARSAL_ROOT:-deployments}/${s}/addresses.json"`;
      cmd(s, `jq --arg k ${a} '.keeperAddress = $k' ${f} > ${f}.tmp && mv ${f}.tmp ${f}`);
    }
  }

  if (d.terms) {
    const hash = terms.get(d.terms.version);
    say(`Terms version ${d.terms.version} (guide 5.3).`);
    for (const s of ordered) {
      cmd(s, `${on(s)} vk_cast_send ADMIN "$D" 'publishTos(uint32,bytes32)' ${d.terms.version} ${hash} --rpc-url "$R"`);
      cmd(s, `${on(s)} test "$(cast call "$D" 'getCurrentTos()(uint32,bytes32)' --rpc-url "$R" | tr '\\n' ' ')" = "${d.terms.version} ${hash} "`);
    }
  }

  const escrowOn = d.serviceCapacityEscrow === 'all' ? ordered : d.serviceCapacityEscrow ?? [];
  if (escrowOn.length) say('Bind the service capacity deposit escrow, record it, read it back (guide 5.6).');
  for (const s of escrowOn) {
    cmd(s, `${on(s)} forge script script/BindServiceCapacityEscrow.s.sol --rpc-url "$R" --broadcast`);
    cmd(s, `${on(s)} forge script script/BindServiceCapacityEscrow.s.sol --sig 'record()' --rpc-url "$R"`);
    cmd(s, `${on(s)} test "$(cast call "$D" 'getServiceCapacityEscrow()(address,uint64,uint256)' --rpc-url "$R" | sed -n 1p)" != 0x0000000000000000000000000000000000000000`);
  }

  say('Settings profile: applied, then read back (guide 5.6).');
  for (const s of ordered) {
    for (const st of d.settings ?? []) {
      if (!settingChains(st, d).includes(s)) continue;
      cmd(s, `${on(s)} vk_cast_send ADMIN "$D" '${st.setter}' ${settingArgs(st).map(castArg).join(' ')} --rpc-url "$R"`);
      // Each read-back compares the first words of the getter's output, with
      // cast's [1e18] annotations, tuple brackets and commas removed.
      if (st.refusal) continue; // after the launch, below
      for (const rd of settingReads(st)) {
        const exp = rd.expect;
        const gargs = rd.getterArgs.map((a) => ` ${a}`).join('');
        cmd(s, `${on(s)} test "$(cast call "$D" '${st.getter}'${gargs} --rpc-url "$R" | sed 's/ \\[[^]]*\\]//g' | tr -d '(),' | tr -s ' \\n' '  ' | cut -d' ' -f1-${exp.length} | tr 'A-F' 'a-f')" = "${exp.join(' ').toLowerCase()}"`);
      }
    }
  }

  const sc = d.sanctionsClearance;
  if (sc?.freshTimelocks) {
    say('Fresh sanctions delisting timelocks, in place of the recorded ones (guide 5.1).');
    for (const s of ordered.filter((x) => sc.freshTimelocks.includes(x))) for (const text of freshTimelockSteps(s)) cmd(s, text);
  }
  if (sc) {
    const ids = sc.timelocks.map((x) => CHAINS[x].chainId).join(',');
    say(`Rewire the sanctions delisting clearance: the attestor on ${sc.attestor} first, then each timelock chain (guide 5.1).`);
    for (const s of [sc.attestor, ...sc.timelocks]) {
      cmd(s, `${on(s)} SANCTIONS_CLEARANCE_ATTESTOR_CHAIN_ID=${CHAINS[sc.attestor].chainId} SANCTIONS_CLEARANCE_TIMELOCK_CHAIN_IDS=${ids} forge script script/ConfigureSanctionsClearance.s.sol --rpc-url "$R" --broadcast --slow`);
    }
  }

  for (const m of (d.manual ?? []).filter((x) => x.after === 'configure')) {
    for (const s of m.chains === 'all' ? ordered : m.chains) m.run ? cmd(s, `${on(s)} ${m.run}`) : manual(s, m.what);
  }

  const wei = (BigInt(d.rewards.baseRewardPoolVpfi) * 10n ** VPFI_DECIMALS).toString();
  const from = d.rewards.poolFundedFrom ?? 'ADMIN';
  say(`Fund the canonical reward pool with ${d.rewards.baseRewardPoolVpfi} VPFI before its anchor (guide 5.5 step 1).`);
  const V = `V=$(jq -r .vpfiToken "\${VAIPAKAM_REHEARSAL_ROOT:-deployments}/${canon}/addresses.json");`;
  if (from === MINTED) for (const text of mintToAdminSteps(`${on(canon)} ${V}`, wei)) cmd(canon, text);
  else if (from !== 'ADMIN') cmd(canon, `${on(canon)} ${V} vk_cast_send ${from} "$V" 'transfer(address,uint256)' "$(vk_role_address ADMIN)" ${wei} --rpc-url "$R"`);
  cmd(canon, `${on(canon)} ${V} vk_cast_send ADMIN "$V" 'approve(address,uint256)' "$D" ${wei} --rpc-url "$R"`);
  cmd(canon, `${on(canon)} vk_cast_send ADMIN "$D" 'fundRewardPool(uint256)' ${wei} --rpc-url "$R"`);

  say(`Rewards anchor ${anchor}, the canonical chain first, one value everywhere (guide 5.5 step 2).`);
  for (const s of ordered) cmd(s, `${on(s)} INTERACTION_LAUNCH_TIMESTAMP=${anchor} forge script script/SetInteractionLaunch.s.sol --rpc-url "$R" --broadcast`);

  say('Arm the first capped day on the canonical chain: tomorrow by the reward clock (guide 5.5 step 3).');
  cmd(canon, `${on(canon)} T=$(cast call "$D" 'getInteractionCurrentDay()(uint256,bool)' --rpc-url "$R" | sed -n 1p | cut -d' ' -f1); vk_cast_send ADMIN "$D" 'setGovernorCommitArmedFromDay(uint256)' $((T + 1)) --rpc-url "$R"`);

  say('Move to the start of the armed day, then launch (guide 5.5 steps 4 and 5).');
  // The armed day's start is read from the chain (anchor + armed day x 1 day),
  // never a fixed distance: a future anchor or a late-day arming would miss it.
  L.push(`clock armed ${canon}`);
  step(canon, 'launch');
  for (const m of (d.manual ?? []).filter((x) => x.after === 'launch')) {
    for (const s of m.chains === 'all' ? ordered : m.chains) m.run ? cmd(s, `${on(s)} ${m.run}`) : manual(s, m.what);
  }
  if (mirrors.length) {
    // A mirror launches only once the canonical chain's broadcast carrying the
    // armed day has landed. The mirrors are still paused, so they send no
    // report, and the canonical chain finalizes the closed day only after the
    // reward grace has run from its own report (guide 5.5 step 5).
    say(`Close, finalize and broadcast the day before the armed day on ${canon}, so the mirrors learn it (guide 5.5 step 5).`);
    // The closed day is the day before the ARMED day, read from the chain's
    // commit state each time: the current day can move on during the grace
    // wait, the armed day cannot.
    const prev = `P=$(( $(cast call "$D" 'getGovernorCommitState()(uint256,uint256,uint256,uint256)' --rpc-url "$R" | sed -n 1p | cut -d' ' -f1) - 1 ));`;
    cmd(canon, `${on(canon)} ${prev} vk_cast_send ADMIN "$D" 'closeDay(uint256)' "$P" --rpc-url "$R"`);
    // The grace is read from the chain when the wait starts, so whatever
    // installed it (a desired-state row in either form, REWARD_GRACE_SECONDS
    // or the configure default) is the figure waited for.
    L.push(`clock grace ${canon}`);
    cmd(canon, `${on(canon)} ${prev} vk_cast_send ADMIN "$D" 'finalizeDay(uint256)' "$P" --rpc-url "$R"`);
    cmd(canon, `${on(canon)} ${prev} F=$(cast call "$D" 'quoteBroadcastGlobal(uint256)(uint256)' "$P" --rpc-url "$R" | cut -d' ' -f1); vk_cast_send ADMIN "$D" 'broadcastGlobal(uint256)' "$P" --value "$F" --rpc-url "$R"`);
  }
  for (const s of mirrors) L.push(`relay ${canon} ${s}`);
  for (const s of mirrors) step(s, 'launch');
  const refused = (d.settings ?? []).filter((x) => x.refusal);
  if (refused.length) say('Read back the settings that only a refused call shows, now that every network is open.');
  for (const st of refused) {
    const [want] = Object.entries(st.refusal.answers).find(([, v]) => v === settingExpect(st)[0]);
    for (const s of ordered.filter((x) => settingChains(st, d).includes(x))) {
      cmd(s, `${on(s)} A=$(cast call "$D" '${st.refusal.call}' ${st.refusal.args.join(' ')} --rpc-url "$R" 2>&1 || true); case "$A" in *${want}*) ;; *) echo "${st.setter} is not ${settingExpect(st)[0]}"; exit 1 ;; esac`);
    }
  }
  if (d.network === 'testnet') {
    say('Open the rate reference series the configure phase proposed, then read each one back.');
    // A series opens on an update at least 15 minutes after its proposal. The
    // waits above are usually longer, but their length is a setting and the
    // hour of the day, so this one makes it certain.
    L.push(`clock +${RATE_SERIES_WAIT_SEC}`);
    for (const s of ordered) {
      cmd(s, `${on(s)} forge script script/ConfigureRateReference.s.sol --rpc-url "$R" --broadcast --slow`);
      const file = `F="\${VAIPAKAM_REHEARSAL_ROOT:-deployments}/${s}/addresses.json"; Q=$(jq -er .rateReference "$F");`;
      // An unreadable answer is no number, so it fails the comparison.
      const opened = RATE_SERIES_ASSETS.map((k) => `test "$(cast call "$Q" 'newestSeries(address)(uint32)' "$(jq -er .testnetMocks.${k} "$F")" --rpc-url "$R")" -gt 0`);
      cmd(s, `${on(s)} ${file} ${opened.join(' && ')}`);
    }
  }
  for (const s of ordered) step(s, 'verify');
  step(canon, 'abi-sync');

  say('Keeper passes to arm on each chain after the deploy (applied on the keeper machine, not here):');
  for (const s of ordered) say(`  ${s}: ${(d.keeper.armed[s] ?? []).join(' ')}`);
  const named = ordered.filter((s) => d.keeper.launchAssets?.[s]);
  if (named.length) {
    say('Launch assets, which the keeper must be told before CONFIDENCE_READING_ENABLED is switched on:');
    for (const s of named) say(`  ${s} (${CHAINS[s].chainId}): ${d.keeper.launchAssets[s].join(',')}`);
  }
  const extra = keeperExtraAssets(d, ordered);
  if (extra.length) {
    if (d.keeper.confidenceExtraAssets) say('Replace each <testnetMocks.name> below with that address from the chain\'s addresses.json, which this deploy writes; the keeper refuses an entry left as it is.');
    say(`The keeper setting, whole: CONFIDENCE_EXTRA_ASSETS=${extra.join(',')}`);
  }
  return `${L.join('\n')}\n`;
}

/** 00:00 UTC of the day `nowSec` falls in. */
export const todayAnchor = (nowSec) => nowSec - (nowSec % 86400);

export function readDesired(path) {
  const text = readFileSync(path, 'utf8');
  return { d: JSON.parse(text), digest: createHash('sha256').update(text).digest('hex') };
}

export function main(argv = process.argv.slice(2), { now = () => Math.floor(Date.now() / 1000), env = process.env } = {}) {
  const [cmdName, file, ...rest] = argv;
  if (cmdName === 'launch-flags') {
    const { required, gaps } = keeperLaunchList();
    console.log('KEEPER_ENABLED turns the keeper on; each flag below is needed on every main network:');
    for (const [f, { reason, feature, step }] of required) console.log(`  ${f}  ${reason}${feature && feature !== 'always' ? `, while ${feature} is on` : ''}  (${step})`);
    console.log('Switches that stay off, because no keeper runs a step they need yet (a test network may state an exception):');
    for (const f of new Set(gaps.map((g) => g.feature))) console.log(`  ${f}  (${[...new Set(gaps.filter((g) => g.feature === f).map((g) => g.issue))].join(', ')})`);
    return 0;
  }
  if (!['check', 'plan'].includes(cmdName) || !file) {
    console.error('usage: deploy-plan.mjs launch-flags | check <desired.json> | plan <desired.json> [--anchor <unix>|today] [--env-file <path>]');
    return 2;
  }
  let d;
  let digest;
  try {
    ({ d, digest } = readDesired(file));
  } catch (e) {
    console.error(`  ✗ cannot read ${file}: ${e.message}`);
    return 1;
  }
  const terms = termsVersions();
  const problems = validate(d, { flags: keeperFlags(), terms, getters: addressGetters(), switches: governedSwitches() });
  for (const p of problems) console.error(`  ✗ ${p}`);
  if (problems.length) return 1;
  if (cmdName === 'check') {
    console.log(`  ✓ ${file}: ${Object.keys(d.chains).length} chains, ${(d.settings ?? []).length} settings, keeper flags known`);
    return 0;
  }

  const ai = rest.indexOf('--anchor');
  let anchor = d.rewards.anchor ?? null;
  if (ai >= 0) {
    const a = rest[ai + 1];
    const v = a === 'today' ? todayAnchor(now()) : Number(a);
    if (!Number.isInteger(v) || v % 86400 !== 0) {
      console.error('  ✗ --anchor must be today or a unix time at 00:00 UTC');
      return 1;
    }
    if (anchor !== null && anchor !== v) {
      console.error(`  ✗ --anchor ${v} disagrees with rewards.anchor ${anchor} in the file`);
      return 1;
    }
    anchor = v;
  }
  if (anchor === null) {
    console.error('  ✗ the rewards anchor is not set: pass --anchor today (or a unix time at 00:00 UTC), or set rewards.anchor');
    return 1;
  }

  const names = [...Object.values(CHAINS).map((c) => `CCIP_LANE_CHAIN_IDS_${c.prefix}`), 'CCIP_LANE_CHAIN_IDS', 'REWARD_EXPECTED_SOURCE_CHAIN_IDS'];
  const ei = rest.indexOf('--env-file');
  let values = Object.fromEntries(names.map((n) => [n, env[n]]));
  if (ei >= 0) {
    const r = loaderValues(rest[ei + 1], names, env);
    if (r.error) {
      console.error(`  ✗ ${rest[ei + 1]}: ${r.error}`);
      return 1;
    }
    values = r.values;
  }
  const dis = envDisagreements(d, values);
  for (const p of dis) console.error(`  ✗ ${p}`);
  if (dis.length) return 1;

  try {
    process.stdout.write(buildPlan(d, { anchor, terms, desiredDigest: digest, desiredPath: relative(CONTRACTS_DIR, resolve(file)) || file }));
  } catch (e) {
    console.error(`  ✗ ${e.message}`);
    return 1;
  }
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main();
