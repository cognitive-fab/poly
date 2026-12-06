// S595 (PS8.9a, PS18.4b, PT2, PT6.4, PT12.2): grants narrowed at spawn. `spawn detached M as k -> C(args) … with grants
// { "k1", … } [budget b cap <currency> <amount>]` starts a child with the effect kinds its proposals may carry. The
// checker refuses a spawn whose grants name a kind its parent does not hold (PL6848 GRANTS_WIDENED); the parent's
// manifest lists `detachedGrants`, read back by poly-ref; at run time a proposal outside the grants, intersected along
// the spawn chain, is denied `outside-mandate` with `gateDecision: "grants"`; and a budget given at spawn adds the
// address `budget:b:spawn:<c>` and makes the child's calls count against its parent's cap per run. Written by a
// separate writer from the specification commit 64ca59d0 and its amendment 1 (a82e1890) alone, before any code (rule
// 7a). Every provider is recorded (S356): no test calls a model.
//
// The source is test/fixtures/s595/crew.poly: a lead that starts agents `w` (search, write and the draft, a cap of
// 0.004 usd), `a` (search and the draft, a cap of 0.002 usd, with S594's stop) and `u` (no grants); an agent's leaf
// `n` (search) and sub `o` (no grants); and the sub's leaf `f` (search and write). Its header says why every draft names
// the budget. With every grant clause removed it is a v1.7 program, which the guards run. test/fixtures/s595/twins.poly
// is the v1.7 defect amendment 1 fixes with S595: two machines declare a decision `draft`, one under a budget.
//
// What amendment 1 settles:
//   - `with grants { }` parses (PT2) and is PL1201; no PL0001 is reported for it.
//   - The embedded surface writes `grants: [...]` and `budget: ['b', '<currency>', <amount>]` in spawn's options, and a
//     detached spawn's stop as `parentTerminal` without `complete`. The crew and S594's session print and read back
//     to the same module digest, and the embedded file checks as the text does (the same verdict and codes).
//   - The grants check comes before the budget check: a proposal outside the grants reserves nothing, so no budget
//     instance is opened for it and no reservation row is written.
//   - What a machine holds is narrowed by the spawns that start it, not by its ancestors (kept as read below).
//   - Each decision's call reads the budget of its own instance's machine (PS18.4a).
//
// Where the text leaves something open, this file reads it so:
//   - An attached spawn with grants (PL1201) is asserted to include PL1201 and no PL0001; other codes the variant may
//     add (its parent holds no kind at all) are not asserted.
//   - Each diagnostic is counted on the whole report (module and machines): one PL6848 per widening spawn, one PL1201
//     per malformed clause. A widening program's verdict is REFUSED.
//   - What a machine holds is computed from the spawns that start it with grants, not from its ancestors: the sub,
//     started by a spawn with no grants, holds its own write and may grant it, so the fixture checks CLEAN; at run time
//     the intersection along the chain still denies the leaf's write under `a`. This is the only way, in a program that
//     checks, for the intersection to be narrower than the innermost grants.
//   - `decision.<d>` names a decision by its name alone: the lead holds `decision.draft` because it declares a
//     decision `draft`, as the agent does.
//   - `detachedGrants` is a top-level field of effects.manifest.json beside `detachedStops`; `machine` is
//     `<module>.<Machine>`; `budget` is `{ budget, cap }` with the budget's name as written (`session`, not
//     `s595crew.session`) and the cap in micro-units; an entry with no budget has no `budget` key.
//   - The fault `spawn-grants-widened` adds a kind that is not already in the first entry's grants, and changes
//     nothing else of the manifest's grants.
//   - A grants denial is recorded on the proposing instance's own chain (`rt.chain(<i>)`), as every gate verdict is
//     today, with `effectKind`, `outcome: "denied"`, `reason: "outside-mandate"` and `gateDecision: "grants"`.
//     "Before any policy" is read as: no handler runs for it and no provider is asked.
//   - Run time follows the chain, not what a machine holds: `w` was granted write, so its write is allowed, though the
//     agent's machine does not hold write in the checker's sense.
//   - Addresses: `budget:b:run:<i>` is the call's own per-run address (PS18.4); the descendant `L1/a/o`, spawned with
//     no budget, reserves on `budget:session:run:L1/a/o`, `budget:session:spawn:L1/a` and `budget:session:run:L1`, and
//     not on `budget:session:run:L1/a` (PS18.4b names the parent of each instance spawned with the budget, which is
//     `L1`, not the parent of the decision's instance).
//   - A call refused by one cap is denied `budget` with the budget's default `on exhausted` (deny), and its failed
//     completion runs; a refused call leaves no spend and no held reservation on any address.
//   - The embedded printer writes the options as written in the text: the test matches `grants` and `budget` by
//     their values, with either quote, not the printer's spacing.
//   - The twins: the plain machine's call reserves nothing (no budget instance for its run), as v1.7 does; the costed
//     machine's call reserves and settles 1,800 on `budget:session:run:<i>`, and its decision event records that cost.
//   - Not covered: a mandate from the verifier adapter beside grants, a send (not an effect kind, so never checked),
//     a spawn cap below one reservation and a spawn budget no decision uses (neither is checked in v1.8, amendment 1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from '@poly/lang';
import { digest } from '@poly/core';
import { printModule, readEmbedded } from '@poly/embed';
import { FAULTS } from '@poly/lower';
import { translationValidate } from '@poly/ref';
import { admit, checkFile } from '@poly/check';
import { FAULT_SOURCES } from './toolchain-faults.mjs';
import { ROOT, TEST_STD, build } from './helpers.mjs';
import { loaded, makeKey, project } from './runtime-helpers.mjs';

const CREW = 'test/fixtures/s595/crew.poly';
const FIX = join(ROOT, 'test', 'fixtures', 's595');
const SRC = readFileSync(join(ROOT, CREW), 'utf8');
const CHILDREN_SRC = readFileSync(join(ROOT, 'conformance', 'm1', 'children.poly'), 'utf8');
const TWINS = 'test/fixtures/s595/twins.poly';
const SESSION_SRC = readFileSync(join(ROOT, 'test', 'fixtures', 's594', 'session.poly'), 'utf8');
const OUT = join(ROOT, '.poly', 'test-s595');
const TEXT = { text: 'draft a reply' };
// PS18.3: 2000 input tokens at 100,000 and 4000 output at 400,000 micro-units per million: 200 + 1,600.
const RESERVATION = 1800;
const ANSWER = { answer: 'Warm', distribution: [['Warm', 0.9], ['Other', 0.1]], usage: { input: 2000, output: 4000 } };
const BUDGET_MACHINE = 's595crew.session.Budget';

// The clauses of the fixture the variants edit, each written once in the source.
const WIDE_GRANTS = 'with grants { "tool.search", "tool.write", "decision.draft" } budget session cap usd 0.004';
const HIRE_GRANTS = 'with grants { "tool.search", "decision.draft" } budget session cap usd 0.002';
const NARROW_GRANTS = 'with grants { "tool.search" }';

const swap = (src, from, to) => { assert.ok(src.split(from).length === 2, `written once: ${from}`); return src.split(from).join(to); };
/** The source with every grant clause removed, its budget with it: what a program before v1.8 writes. */
function ungranted(src) {
  const out = src.replace(/ with grants \{[^}]*\}( budget \w+ cap \w+ [\d.]+)?/g, '');
  assert.ok(!/^\s*spawn .*with grants/m.test(out), 'every grant clause is removed');
  return out;
}
const all = (r) => [...r.diagnostics, ...r.machines.flatMap((m) => m.diagnostics), ...(r.configurations ?? []).flatMap((c) => c.diagnostics)];
const text = (r) => `${r.verdict} ${r.error ?? ''} ${JSON.stringify(all(r).map((d) => `${d.code} ${d.message}`))}`;
const codes = (r) => all(r).map((d) => d.code);
const only = (r, code) => codes(r).filter((c) => c === code);

let n = 0;
/** Checks a source in a fresh directory holding the fixture's price table. */
async function check(src, name = 'crew.poly') {
  const d = join(OUT, `case-${n++}`);
  rmSync(d, { recursive: true, force: true });
  mkdirSync(d, { recursive: true });
  cpSync(join(FIX, 'prices'), join(d, 'prices'), { recursive: true });
  writeFileSync(join(d, name), src);
  return checkFile(join(d, name), { root: d, std: TEST_STD });
}

/** Builds the fixture; a source the toolchain refuses fails the test on an assertion. */
function built(name, opts) {
  try { return build(join(ROOT, CREW), name, opts); } catch (e) { return assert.fail(`S595: ${CREW} builds: ${String(e.message).slice(0, 2000)}`); }
}
const manifestPath = (b) => join(b.dir, 'effects.manifest.json');
const manifestOf = (b) => JSON.parse(readFileSync(manifestPath(b), 'utf8'));
const byMachine = (bs, name) => { const b = bs.find((x) => x.machine === name); assert.ok(b, `${name} is built`); return b; };

// ── Run time: what the tests read ───────────────────────────────────────────────────────────────────────────────

/** Admits a crew source (the fixture, or a variant of it) as a project, with its price table beside it. */
async function admittedCrew(name, src = SRC, file = CREW) {
  const key = makeKey(name);
  const dir = project(name, [file], key, 'test-s595');
  writeFileSync(join(dir, 'src', file.split('/').pop()), src);
  cpSync(join(FIX, 'prices'), join(dir, 'src', 'prices'), { recursive: true });
  const r = await admit(dir);
  return { dir, key, build: join(dir, '.poly', 'build'), certificate: r.certificatePath, trust: { [key.id]: key.publicKey } };
}
let crewAdmitted;
const crew = () => (crewAdmitted ??= admittedCrew('s595-crew').catch((error) => ({ error })));
let v17Admitted;
const v17 = () => (v17Admitted ??= admittedCrew('s595-v17', ungranted(SRC)).catch((error) => ({ error })));
let twinsAdmitted;
const twins = () => (twinsAdmitted ??= admittedCrew('s595-twins', readFileSync(join(ROOT, TWINS), 'utf8'), TWINS).catch((error) => ({ error })));

/** A runtime over the admitted crew, with the handlers and the recorded provider every test uses. */
async function runtime(admitted = crew, what = 'a program that grants at spawn', { kinds = ['tool.search', 'tool.write'] } = {}) {
  const a = await admitted();
  if (a.error) assert.fail(`S595: ${what} is admitted: ${String(a.error.message).slice(0, 2000)}`);
  const { rt, clock } = await loaded(a);
  // Every effect handler is the certified one (S142); the script records the instance whose intent it ran.
  const calls = [];
  const h = rt.handlerExports('src/handlers.ts');
  h.setScript(async (payload, caps, ctx) => { calls.push(ctx?.instanceId); return { ok: true }; });
  for (const kind of kinds) rt.handle(kind, h.handle);
  // Each call uses both of its limits, so it costs its reservation.
  const asked = [];
  rt.provide('draft', { provider: (q) => { asked.push(q); return ANSWER; }, model: 'flash-2026-09' });
  return { rt, clock, calls, asked };
}
/** Runs the advance and the worker k times, a second apart, so every effect and decision that is due has run. */
const settle = async (rt, clock, k = 6) => { for (let i = 0; i < k; i++) { clock.advance(1_000); await rt.advance?.(); await rt.worker.tick(); } };
async function act(rt, clock, id, action, data = {}) { await rt.dispatch(id, action, data); await settle(rt, clock); }
const stateOf = async (rt, id) => (await rt.getState(id)).state;
const ran = (calls, id) => calls.filter((c) => c === id).length;
/** The gate's verdicts of an instance's proposals of a kind: allowed, denied or escalated. */
async function verdictsOf(rt, id, kind) {
  return (await rt.chain(id)).filter((e) => e.kind === 'verdict' && e.body?.effectKind === kind && ['allowed', 'denied', 'escalated'].includes(e.body.outcome)).map((e) => e.body);
}
const show = (vs) => JSON.stringify(vs.map((v) => ({ outcome: v.outcome, reason: v.reason, gateDecision: v.gateDecision })));
/** PT6.4: one proposal of the kind, denied outside-mandate by the grants. */
async function assertDeniedByGrants(rt, id, kind) {
  const vs = await verdictsOf(rt, id, kind);
  assert.equal(vs.length, 1, `${id} ${kind}: one gate verdict: ${show(vs)}`);
  assert.deepEqual({ outcome: vs[0].outcome, reason: vs[0].reason, gateDecision: vs[0].gateDecision }, { outcome: 'denied', reason: 'outside-mandate', gateDecision: 'grants' }, `${id} ${kind}`);
}
async function assertAllowed(rt, id, kind) {
  const vs = await verdictsOf(rt, id, kind);
  assert.ok(vs.length > 0 && vs.every((v) => v.outcome === 'allowed'), `${id} ${kind}: allowed: ${show(vs)}`);
}
/** Every grants denial in the store: none in a program that grants nothing. */
const grantsDenials = (rt) => rt.store.db.prepare("SELECT event FROM poly_ledger WHERE kind = 'verdict'").all().map((r) => JSON.parse(r.event).body).filter((b) => b.gateDecision === 'grants');
const journalHas = async (rt, id, action) => (await rt.getJournal(id)).some((r) => r.action === action && r.step_kind === 'accepted');

const budgetsOf = (rt) => rt.store.db.prepare('SELECT instance_id FROM pr_instance WHERE machine_id = ? ORDER BY instance_id').all(BUDGET_MACHINE).map((r) => r.instance_id);
const held = (rt) => rt.store.db.prepare("SELECT COUNT(*) AS n FROM poly_reservation WHERE status = 'held'").get().n;
/** Every state a budget instance took, folded from its journal's step events, oldest first. */
async function states(rt, instance) {
  const out = [];
  for (const e of await rt.chain(instance)) if (e.kind === 'step' && e.body.stepKind === 'accepted') out.push({ action: e.body.action, post: await rt.store.body(e.body.post) });
  return out;
}
/** A budget address's cap, its accepted Reserve and Settle steps, and its last spent and reserved; PS18.4's bound at every step. */
async function ledgerOf(rt, instance) {
  const seen = await states(rt, instance);
  for (const s of seen) assert.ok(s.post.spent + s.post.reserved <= s.post.cap + s.post.overrun, `${instance} ${s.action}: spent ${s.post.spent} + reserved ${s.post.reserved} > cap ${s.post.cap} + overrun ${s.post.overrun}`);
  const last = seen.at(-1)?.post ?? { spent: 0, reserved: 0 };
  return { cap: seen.find((s) => s.action === 'Open')?.post.cap, reserves: seen.filter((s) => s.action === 'Reserve').length, settles: seen.filter((s) => s.action === 'Settle').length, spent: last.spent, reserved: last.reserved };
}

// ── The language (PS8.9a, PT2, PT6.4) ─────────────────────────────────────────────────────────────────────────

test('S595, PS8.9a, PT2: `with grants` on a detached spawn is accepted with a budget, beside `on parent terminal`, and without one; nothing is added to check, so a kind never granted on any path is no diagnostic', { timeout: 300_000 }, async () => {
  // The leaf's draft is never granted, and neither is the leaf's write under `a`: check reports nothing (PS8.9a, "in
  // check, nothing is added").
  const r = await check(SRC);
  assert.equal(r.verdict, 'CLEAN', text(r));
  assert.deepEqual(codes(r), [], text(r));
  const plain = await check(SRC.replace(/ budget session cap usd [\d.]+/g, ''));
  assert.equal(plain.verdict, 'CLEAN', text(plain));
  assert.deepEqual(codes(plain), [], text(plain));
});

test('S595, PT6.4: a grant clause that is empty, names a kind twice, or gives a cap that is not positive is PL1201', { timeout: 300_000 }, async () => {
  const cases = [
    ['an empty set', swap(SRC, NARROW_GRANTS, 'with grants { }')],
    ['a kind written twice', swap(SRC, NARROW_GRANTS, 'with grants { "tool.search", "tool.search" }')],
    ['a cap of zero', swap(SRC, 'budget session cap usd 0.002', 'budget session cap usd 0')],
    ['a cap of 0.000', swap(SRC, 'budget session cap usd 0.002', 'budget session cap usd 0.000')],
  ];
  for (const [label, src] of cases) {
    const r = await check(src);
    assert.equal(r.verdict, 'REFUSED', `${label}: ${text(r)}`);
    assert.deepEqual(only(r, 'PL1201'), ['PL1201'], `${label}: ${text(r)}`);
    assert.deepEqual(only(r, 'PL0001'), [], `${label}: parsed, then refused by the checker: ${text(r)}`);
  }
});

test('S595, PS8.9a, PT6.4: `with grants` on an attached spawn is PL1201', { timeout: 300_000 }, async () => {
  const line = 'spawn Shipment as box -> Start(size: 1) on complete -> Shipped on parent terminal -> Void';
  const r = await check(swap(CHILDREN_SRC, line, `${line} with grants { "tool.search" }`), 'children.poly');
  assert.equal(r.verdict, 'REFUSED', text(r));
  assert.ok(codes(r).includes('PL1201'), text(r));
  assert.deepEqual(only(r, 'PL0001'), [], `parsed, then refused by the checker: ${text(r)}`);
});

test('S595, PT6.4: a spawn budget naming no budget of the module is PL1001, and one in another currency is PL6844', { timeout: 300_000 }, async () => {
  const unknown = await check(swap(SRC, 'budget session cap usd 0.002', 'budget nowhere cap usd 0.002'));
  assert.equal(unknown.verdict, 'REFUSED', text(unknown));
  assert.deepEqual(only(unknown, 'PL1001'), ['PL1001'], text(unknown));
  const eur = await check(swap(SRC, 'budget session cap usd 0.002', 'budget session cap eur 0.002'));
  assert.equal(eur.verdict, 'REFUSED', text(eur));
  assert.deepEqual(only(eur, 'PL6844'), ['PL6844'], text(eur));
});

test('S595, PS8.9a, PT12.2: a spawn granting an effect kind or a decision its parent never declares is PL6848 GRANTS_WIDENED, refused', { timeout: 300_000 }, async () => {
  for (const [label, extra] of [['an effect kind', '"tool.mail"'], ['a decision', '"decision.review"']]) {
    const r = await check(swap(SRC, WIDE_GRANTS, WIDE_GRANTS.replace('"decision.draft" }', `"decision.draft", ${extra} }`)));
    assert.equal(r.verdict, 'REFUSED', `${label}: ${text(r)}`);
    assert.deepEqual(only(r, 'PL6848'), ['PL6848'], `${label}: ${text(r)}`);
  }
});

test('S595, PS8.9a: what a parent holds is narrowed by the grants it was started with: the agent declares write, but Hire does not grant it, so granting it on is PL6848; when every spawn of the agent grants write, the same grant is legal', { timeout: 300_000 }, async () => {
  const onward = swap(SRC, NARROW_GRANTS, 'with grants { "tool.search", "tool.write" }');
  const r = await check(onward);
  assert.equal(r.verdict, 'REFUSED', text(r));
  assert.deepEqual(only(r, 'PL6848'), ['PL6848'], text(r));
  // The control: Hire grants write too, so the agent holds it, and the onward grant no longer widens anything.
  const control = await check(swap(onward, HIRE_GRANTS, HIRE_GRANTS.replace('"tool.search", "decision.draft"', '"tool.search", "tool.write", "decision.draft"')));
  assert.deepEqual(only(control, 'PL6848'), [], text(control));
  assert.equal(control.verdict, 'CLEAN', text(control));
});

// ── The embedded surface (PT2, amendment 1) ──────────────────────────────────────────────────────────────────

/** Prints a source in the embedded surface and reads it back to the same module digest; returns the printed text. */
function roundTrip(src, name) {
  const p = parse(src);
  assert.deepEqual(p.diagnostics.map((d) => `${d.code} ${d.message}`), [], `${name}: the text parses`);
  let ts;
  try { ts = printModule(p.module); } catch (e) { return assert.fail(`${name}: the embedded printer prints it: ${e.message}`); }
  const back = readEmbedded(ts, name);
  assert.deepEqual(back.diagnostics.map((d) => `${d.code} ${d.message}`), [], `${name}: the embedded print reads back`);
  assert.equal(digest(back.module), digest(p.module), `${name}: the embedded print reads back to the same module`);
  return ts;
}
const q = '["\']';

test('S595 amendment 1, PT2: the crew prints in the embedded surface with grants and budget in spawn\'s options, reads back to the same module digest, and checks as the text does', { timeout: 300_000 }, async () => {
  const ts = roundTrip(SRC, 'crew.ts');
  assert.match(ts, new RegExp(`grants:\\s*\\[\\s*${q}tool\\.search${q},\\s*${q}tool\\.write${q},\\s*${q}decision\\.draft${q}\\s*\\]`), 'w\'s grants');
  assert.match(ts, new RegExp(`budget:\\s*\\[\\s*${q}session${q},\\s*${q}usd${q},\\s*0\\.004\\s*\\]`), 'w\'s budget');
  assert.match(ts, new RegExp(`grants:\\s*\\[\\s*${q}tool\\.search${q},\\s*${q}decision\\.draft${q}\\s*\\]`), 'a\'s grants');
  assert.match(ts, new RegExp(`budget:\\s*\\[\\s*${q}session${q},\\s*${q}usd${q},\\s*0\\.002\\s*\\]`), 'a\'s budget');
  assert.match(ts, new RegExp(`grants:\\s*\\[\\s*${q}tool\\.search${q}\\s*\\]`), 'n\'s grants');
  assert.match(ts, new RegExp(`parentTerminal:\\s*${q}Stop${q}`), 'a\'s stop');
  const t = await check(SRC);
  const e = await check(ts, 'crew.ts');
  assert.equal(e.verdict, t.verdict, text(e));
  assert.equal(e.verdict, 'CLEAN', text(e));
  assert.deepEqual(codes(e).sort(), codes(t).sort());
});

// Amendment 1: S594 left the detached spawn's bare stop out of the embedded surface; S594's own fixture (read, not
// changed) is the case.
test('S595 amendment 1, PT2, S594: a detached spawn\'s stop without complete prints as parentTerminal alone, reads back to the same module digest, and checks as the text does', { timeout: 300_000 }, async () => {
  const ts = roundTrip(SESSION_SRC, 'session.ts');
  const spawns = ts.split('\n').filter((l) => /spawn\(/.test(l));
  assert.equal(spawns.length, 3, spawns.join('\n'));
  for (const l of spawns) {
    assert.match(l, new RegExp(`parentTerminal:\\s*${q}(Stop|Halt)${q}`), l);
    assert.ok(!/complete:/.test(l), `no complete on a detached spawn: ${l}`);
  }
  const t = await check(SESSION_SRC, 'session.poly');
  const e = await check(ts, 'session.ts');
  assert.equal(e.verdict, t.verdict, text(e));
  assert.equal(e.verdict, 'CLEAN', text(e));
  assert.deepEqual(codes(e).sort(), codes(t).sort());
});

// ── Lowering and the read-back (PT6.4, the standing rule) ──────────────────────────────────────────────────────

test('S595, PT6.4: the parent\'s effects manifest lists its spawns with grants as detachedGrants { key, machine, grants, budget? }, in source order, the cap in micro-units, beside detachedStops; translation validation agrees', { timeout: 300_000 }, async () => {
  const bs = built('s595-crew');
  // HireWide's spawn of w is written before Hire's spawn of a: source order, not the keys' order. u grants nothing.
  assert.deepEqual(manifestOf(byMachine(bs, 'Lead')).detachedGrants, [
    { key: 'w', machine: 's595crew.Agent', grants: ['tool.search', 'tool.write', 'decision.draft'], budget: { budget: 'session', cap: 4000 } },
    { key: 'a', machine: 's595crew.Agent', grants: ['tool.search', 'decision.draft'], budget: { budget: 'session', cap: 2000 } },
  ]);
  assert.deepEqual(manifestOf(byMachine(bs, 'Lead')).detachedStops, [{ key: 'a', machine: 's595crew.Agent', action: 'Stop' }], 'S594\'s stop beside the grants');
  // A spawn with grants and no budget has no budget key; a spawn with no grants has no entry.
  assert.deepEqual(manifestOf(byMachine(bs, 'Agent')).detachedGrants, [{ key: 'n', machine: 's595crew.Leaf', grants: ['tool.search'] }]);
  assert.deepEqual(manifestOf(byMachine(bs, 'Sub')).detachedGrants, [{ key: 'f', machine: 's595crew.Leaf', grants: ['tool.search', 'tool.write'] }]);
  const leaf = byMachine(bs, 'Leaf');
  assert.ok(existsSync(manifestPath(leaf)), 'the leaf has effects, so it has a manifest');
  assert.ok(!Object.hasOwn(manifestOf(leaf), 'detachedGrants'), 'a machine that grants nothing has no detachedGrants');
  for (const b of bs) {
    const r = await translationValidate(b.module, b.machine, b.dir, { program: b.program, std: b.std, sourceDir: b.sourceDir });
    assert.deepEqual(r.mismatches.map((d) => d.message), [], b.machine);
  }
});

test('S595, the standing rule: the broken lowering spawn-grants-widened is in the explicit list of toolchain faults, adds a kind to the first entry, and poly-ref\'s read-back catches it with PL2501', { timeout: 300_000 }, async () => {
  assert.ok(Object.hasOwn(FAULT_SOURCES, 'spawn-grants-widened'), Object.keys(FAULT_SOURCES).join(', '));
  assert.deepEqual(FAULT_SOURCES['spawn-grants-widened'], [CREW]);
  assert.ok(FAULTS.includes('spawn-grants-widened'), `poly-lower has the fault: ${[...FAULTS].join(', ')}`);
  const good = manifestOf(byMachine(built('s595-good'), 'Lead')).detachedGrants;
  const badBuild = byMachine(built('s595-widened', { fault: 'spawn-grants-widened' }), 'Lead');
  const bad = manifestOf(badBuild).detachedGrants;
  assert.equal(bad.length, good.length, JSON.stringify(bad));
  assert.equal(bad[0].key, good[0].key);
  assert.equal(bad[0].grants.length, good[0].grants.length + 1, `the fault adds a kind to the first entry: ${JSON.stringify(bad[0])}`);
  assert.ok(good[0].grants.every((k) => bad[0].grants.includes(k)), JSON.stringify(bad[0]));
  assert.deepEqual(bad.slice(1), good.slice(1), 'nothing else changes');
  const r = await translationValidate(badBuild.module, badBuild.machine, badBuild.dir, { program: badBuild.program, std: badBuild.std, sourceDir: badBuild.sourceDir });
  assert.ok(r.mismatches.length > 0, 'the read-back sees the widened entry');
  assert.ok(r.mismatches.every((d) => d.code === 'PL2501'), JSON.stringify(r.mismatches.map((d) => d.code)));
});

// ── Run time: the grants are a mandate scope (PS8.9a, PT6.4) ─────────────────────────────────────────────────────

test('S595, PS8.9a, PT6.4: a child\'s proposal outside its grants is denied outside-mandate with gateDecision "grants", before any handler, and its failed completion runs; one inside its grants is allowed', { timeout: 300_000 }, async () => {
  const { rt, clock, calls } = await runtime();
  try {
    await rt.create('s595crew.Lead', { id: 'L1' });
    await act(rt, clock, 'L1', 'Hire');
    await act(rt, clock, 'L1', 'HireWide');
    await act(rt, clock, 'L1', 'HireFree');
    // a: search is granted, write is not.
    await act(rt, clock, 'L1/a', 'Search');
    await act(rt, clock, 'L1/a', 'Write');
    assert.deepEqual([(await stateOf(rt, 'L1/a')).search, (await stateOf(rt, 'L1/a')).write], ['Done', 'Failed']);
    await assertAllowed(rt, 'L1/a', 'tool.search');
    await assertDeniedByGrants(rt, 'L1/a', 'tool.write');
    assert.equal(ran(calls, 'L1/a'), 1, 'only the search reached a handler');
    assert.ok(await journalHas(rt, 'L1/a', 'WriteFailed'), JSON.stringify((await rt.getJournal('L1/a')).map((r) => [r.action, r.step_kind])));
    // w: write is granted, so it is allowed, though the agent's machine does not hold write for the checker.
    await act(rt, clock, 'L1/w', 'Write');
    assert.equal((await stateOf(rt, 'L1/w')).write, 'Done');
    await assertAllowed(rt, 'L1/w', 'tool.write');
    assert.equal(ran(calls, 'L1/w'), 1);
    // u: started with no grants under a lead started with none, so no entry applies and nothing is denied.
    await act(rt, clock, 'L1/u', 'Write');
    assert.equal((await stateOf(rt, 'L1/u')).write, 'Done');
    await assertAllowed(rt, 'L1/u', 'tool.write');
    assert.deepEqual(grantsDenials(rt).map((b) => b.effectKind), ['tool.write'], 'the one grants denial is a\'s write');
    assert.equal(held(rt), 0);
  } finally {
    await rt.close();
  }
});

test('S595, PS8.9a, PT6.4: a grandchild is narrowed by both spawns\' grants: their intersection denies what its own spawn grants and its parent\'s does not; a draft outside the grants reserves nothing (amendment 1: grants before budget)', { timeout: 300_000 }, async () => {
  const { rt, clock, calls, asked } = await runtime();
  try {
    await rt.create('s595crew.Lead', { id: 'L1' });
    await act(rt, clock, 'L1', 'HireWide');
    await act(rt, clock, 'L1', 'Hire');
    // w/n: { search, write, draft } then { search }: write and the draft are denied, search is allowed.
    await act(rt, clock, 'L1/w', 'Narrow');
    await act(rt, clock, 'L1/w/n', 'Search');
    await act(rt, clock, 'L1/w/n', 'Write');
    await act(rt, clock, 'L1/w/n', 'Draft', TEXT);
    const wn = await stateOf(rt, 'L1/w/n');
    assert.deepEqual([wn.search, wn.write, wn.draft], ['Done', 'Failed', 'Failed']);
    await assertAllowed(rt, 'L1/w/n', 'tool.search');
    await assertDeniedByGrants(rt, 'L1/w/n', 'tool.write');
    await assertDeniedByGrants(rt, 'L1/w/n', 'decision.draft');
    assert.equal(asked.length, 0, 'the denied draft never reached its provider');
    // Amendment 1: the grants check comes before the budget check, so the leaf's draft, under session, opened no
    // budget instance and wrote no reservation, held or released.
    assert.deepEqual(budgetsOf(rt), [], 'no budget address was used');
    assert.equal(rt.store.db.prepare('SELECT COUNT(*) AS n FROM poly_reservation').get().n, 0, 'no reservation was made');
    assert.ok(await journalHas(rt, 'L1/w/n', 'NotDrafted'), 'the decision\'s failed completion ran');
    assert.equal(ran(calls, 'L1/w/n'), 1);
    // a/o/f: a's { search, draft }, nothing at o, then { search, write } at f: the intersection is { search }, so
    // f's write is denied though its own spawn grants it.
    await act(rt, clock, 'L1/a', 'Open');
    await act(rt, clock, 'L1/a/o', 'Deeper');
    await act(rt, clock, 'L1/a/o/f', 'Search');
    await act(rt, clock, 'L1/a/o/f', 'Write');
    const f = await stateOf(rt, 'L1/a/o/f');
    assert.deepEqual([f.search, f.write], ['Done', 'Failed']);
    await assertAllowed(rt, 'L1/a/o/f', 'tool.search');
    await assertDeniedByGrants(rt, 'L1/a/o/f', 'tool.write');
    assert.equal(ran(calls, 'L1/a/o/f'), 1);
    assert.equal(held(rt), 0, 'nothing stays reserved');
  } finally {
    await rt.close();
  }
});

test('S595, PS8.9a: a child spawned with no grants under a granted parent inherits its parent\'s narrowing', { timeout: 300_000 }, async () => {
  const { rt, clock, calls } = await runtime();
  try {
    await rt.create('s595crew.Lead', { id: 'L1' });
    await act(rt, clock, 'L1', 'Hire');
    await act(rt, clock, 'L1/a', 'Open');
    await act(rt, clock, 'L1/a/o', 'Search');
    await act(rt, clock, 'L1/a/o', 'Write');
    const o = await stateOf(rt, 'L1/a/o');
    assert.deepEqual([o.search, o.write], ['Done', 'Failed']);
    await assertAllowed(rt, 'L1/a/o', 'tool.search');
    await assertDeniedByGrants(rt, 'L1/a/o', 'tool.write');
    assert.ok(await journalHas(rt, 'L1/a/o', 'WriteFailed'));
    assert.equal(ran(calls, 'L1/a/o'), 1);
  } finally {
    await rt.close();
  }
});

// ── Run time: a budget given at spawn (PS18.4b, PT6.4) ───────────────────────────────────────────────────────────

test('S595, PS18.4b: a child\'s call reserves and settles on its own address, its spawn address and its parent\'s cap per run; a second call over the child\'s cap is refused budget, though its own and the parent\'s caps have room', { timeout: 300_000 }, async () => {
  const { rt, clock, asked } = await runtime();
  try {
    await rt.create('s595crew.Lead', { id: 'L1' });
    await act(rt, clock, 'L1', 'Hire');
    await act(rt, clock, 'L1/a', 'Draft', TEXT);
    assert.equal((await stateOf(rt, 'L1/a')).draft, 'Done');
    assert.equal(asked.length, 1);
    await assertAllowed(rt, 'L1/a', 'decision.draft');
    assert.deepEqual(budgetsOf(rt), ['budget:session:run:L1', 'budget:session:run:L1/a', 'budget:session:spawn:L1/a']);
    assert.deepEqual(await ledgerOf(rt, 'budget:session:spawn:L1/a'), { cap: 2000, reserves: 1, settles: 1, spent: RESERVATION, reserved: 0 });
    assert.deepEqual(await ledgerOf(rt, 'budget:session:run:L1'), { cap: 4000, reserves: 1, settles: 1, spent: RESERVATION, reserved: 0 });
    assert.deepEqual(await ledgerOf(rt, 'budget:session:run:L1/a'), { cap: 4000, reserves: 1, settles: 1, spent: RESERVATION, reserved: 0 });
    // The second needs 3,600 of the spawn cap's 2,000; its own run and the lead's run would hold it.
    await act(rt, clock, 'L1/a', 'Draft', TEXT);
    assert.equal((await stateOf(rt, 'L1/a')).draft, 'Failed', 'the refused call\'s failed completion ran');
    assert.equal(asked.length, 1, 'the refused call never reached its provider');
    const refused = (await verdictsOf(rt, 'L1/a', 'decision.draft')).filter((v) => v.outcome !== 'allowed');
    assert.deepEqual(refused.map((v) => [v.outcome, v.reason]), [['denied', 'budget']], show(refused));
    for (const address of ['budget:session:spawn:L1/a', 'budget:session:run:L1', 'budget:session:run:L1/a']) {
      const l = await ledgerOf(rt, address);
      assert.deepEqual([l.settles, l.spent, l.reserved], [1, RESERVATION, 0], address);
    }
    assert.equal(held(rt), 0);
  } finally {
    await rt.close();
  }
});

test('S595, PS18.4b: a child\'s call that would pass its parent\'s remaining cap per run is refused budget, though the child\'s own caps have room', { timeout: 300_000 }, async () => {
  const { rt, clock, asked } = await runtime();
  try {
    await rt.create('s595crew.Lead', { id: 'L1' });
    await act(rt, clock, 'L1', 'HireWide');
    await act(rt, clock, 'L1', 'Hire');
    // w spends 3,600 of the lead's 4,000 per run, within its own spawn cap of 4,000.
    await act(rt, clock, 'L1/w', 'Draft', TEXT);
    await act(rt, clock, 'L1/w', 'Draft', TEXT);
    assert.equal((await stateOf(rt, 'L1/w')).draft, 'Done');
    assert.equal(asked.length, 2);
    assert.deepEqual(await ledgerOf(rt, 'budget:session:spawn:L1/w'), { cap: 4000, reserves: 2, settles: 2, spent: 2 * RESERVATION, reserved: 0 });
    // a's first call fits its spawn cap (1,800 of 2,000) and its own run, but not the lead's remaining 400.
    await act(rt, clock, 'L1/a', 'Draft', TEXT);
    assert.equal((await stateOf(rt, 'L1/a')).draft, 'Failed');
    assert.equal(asked.length, 2, 'the refused call never reached its provider');
    const refused = (await verdictsOf(rt, 'L1/a', 'decision.draft')).filter((v) => v.outcome !== 'allowed');
    assert.deepEqual(refused.map((v) => [v.outcome, v.reason]), [['denied', 'budget']], show(refused));
    const lead = await ledgerOf(rt, 'budget:session:run:L1');
    assert.deepEqual([lead.cap, lead.settles, lead.spent, lead.reserved], [4000, 2, 2 * RESERVATION, 0]);
    for (const address of ['budget:session:spawn:L1/a', 'budget:session:run:L1/a']) {
      if (!budgetsOf(rt).includes(address)) continue;
      const l = await ledgerOf(rt, address);
      assert.deepEqual([l.settles, l.spent, l.reserved], [0, 0, 0], `${address}: a refused call spends nothing`);
    }
    assert.equal(held(rt), 0);
  } finally {
    await rt.close();
  }
});

test('S595, PS18.4b: a descendant\'s call counts against the spawn cap of its ancestor spawned with the budget and that ancestor\'s parent\'s cap per run, not against the ancestor\'s own run', { timeout: 300_000 }, async () => {
  const { rt, clock, asked } = await runtime();
  try {
    await rt.create('s595crew.Lead', { id: 'L1' });
    await act(rt, clock, 'L1', 'Hire');
    await act(rt, clock, 'L1/a', 'Open');
    // o was spawned with no grants and no budget: it inherits a's grants, the draft among them.
    await act(rt, clock, 'L1/a/o', 'Draft', TEXT);
    assert.equal((await stateOf(rt, 'L1/a/o')).draft, 'Done');
    assert.equal(asked.length, 1);
    assert.deepEqual(budgetsOf(rt), ['budget:session:run:L1', 'budget:session:run:L1/a/o', 'budget:session:spawn:L1/a']);
    for (const address of budgetsOf(rt)) {
      const l = await ledgerOf(rt, address);
      assert.deepEqual([l.reserves, l.settles, l.spent, l.reserved], [1, 1, RESERVATION, 0], address);
    }
    assert.equal(held(rt), 0);
  } finally {
    await rt.close();
  }
});

test('S595, PS18.4b: a child spawned with no budget reserves on its own address alone, in a program that gives budgets at spawn', { timeout: 300_000 }, async () => {
  const { rt, clock, asked } = await runtime();
  try {
    await rt.create('s595crew.Lead', { id: 'L1' });
    await act(rt, clock, 'L1', 'HireFree');
    await act(rt, clock, 'L1/u', 'Draft', TEXT);
    assert.equal((await stateOf(rt, 'L1/u')).draft, 'Done');
    assert.equal(asked.length, 1);
    assert.deepEqual(budgetsOf(rt), ['budget:session:run:L1/u']);
  } finally {
    await rt.close();
  }
});

// ── A v1.7 defect fixed with S595 (amendment 1, PS18.4a) ────────────────────────────────────────────────────────

test('S595 amendment 1, PS18.4a: when two machines declare a decision of one name, one under a budget, the budgeted call reserves and settles its cost on its own address and its decision event records the cost; the other reserves nothing', { timeout: 300_000 }, async () => {
  const { rt, clock, asked } = await runtime(twins, 'the twins', { kinds: [] });
  try {
    await rt.create('s595twins.Plain', { id: 'p1' });
    await rt.create('s595twins.Writer', { id: 'w1' });
    await act(rt, clock, 'p1', 'Requested', TEXT);
    await act(rt, clock, 'w1', 'Requested', TEXT);
    assert.deepEqual([(await stateOf(rt, 'p1')).phase, (await stateOf(rt, 'w1')).phase], ['Written', 'Written']);
    assert.equal(asked.length, 2);
    const budgets = rt.store.db.prepare("SELECT instance_id FROM pr_instance WHERE machine_id = 's595twins.session.Budget' ORDER BY instance_id").all().map((r) => r.instance_id);
    assert.deepEqual(budgets, ['budget:session:run:w1'], 'the plain call reserves nothing; the costed one on its own run');
    const seen = await states(rt, 'budget:session:run:w1');
    assert.deepEqual(seen.filter((s) => ['Reserve', 'Settle', 'Release'].includes(s.action)).map((s) => s.action), ['Reserve', 'Settle'], 'settled, not released');
    assert.deepEqual(await ledgerOf(rt, 'budget:session:run:w1'), { cap: 4000, reserves: 1, settles: 1, spent: RESERVATION, reserved: 0 });
    const [d] = (await rt.chain('w1')).filter((e) => e.kind === 'decision').map((e) => e.body);
    assert.ok(d, 'the costed call is recorded');
    assert.deepEqual([d.cost, d.reservation, d.usage], [{ units: RESERVATION, unit: 'micro-usd' }, RESERVATION, { input: 2000, output: 4000 }], JSON.stringify(d));
    assert.equal(held(rt), 0);
  } finally {
    await rt.close();
  }
});

// ── A program before v1.8 (PS8.9a: "no program changes") ──────────────────────────────────────────────────────

// Guard (passes before the code, and must keep passing after it): the same program with no grant clause checks CLEAN,
// nothing is denied by grants, and every call reserves on its own address alone (PS18.4b: "A spawn with no budget
// changes no address").
test('S595 guard: the program with no grant clause checks CLEAN and runs as before: no proposal is denied by grants, and each call reserves on its own address alone', { timeout: 300_000 }, async () => {
  const r = await check(ungranted(SRC));
  assert.equal(r.verdict, 'CLEAN', text(r));
  const { rt, clock, calls, asked } = await runtime(v17, 'the program with no grant clause');
  try {
    await rt.create('s595crew.Lead', { id: 'L1' });
    await act(rt, clock, 'L1', 'Hire');
    await act(rt, clock, 'L1', 'HireFree');
    await act(rt, clock, 'L1/a', 'Write');
    await act(rt, clock, 'L1/a', 'Draft', TEXT);
    await act(rt, clock, 'L1/a', 'Open');
    await act(rt, clock, 'L1/a/o', 'Deeper');
    await act(rt, clock, 'L1/a/o/f', 'Write');
    await act(rt, clock, 'L1/a/o/f', 'Draft', TEXT);
    await act(rt, clock, 'L1/u', 'Draft', TEXT);
    assert.deepEqual([(await stateOf(rt, 'L1/a')).write, (await stateOf(rt, 'L1/a')).draft], ['Done', 'Done']);
    assert.deepEqual([(await stateOf(rt, 'L1/a/o/f')).write, (await stateOf(rt, 'L1/a/o/f')).draft], ['Done', 'Done']);
    assert.equal((await stateOf(rt, 'L1/u')).draft, 'Done');
    assert.equal(ran(calls, 'L1/a') + ran(calls, 'L1/a/o/f'), 2);
    assert.equal(asked.length, 3);
    assert.deepEqual(grantsDenials(rt), []);
    assert.deepEqual(budgetsOf(rt), ['budget:session:run:L1/a', 'budget:session:run:L1/a/o/f', 'budget:session:run:L1/u']);
    for (const address of budgetsOf(rt)) {
      const l = await ledgerOf(rt, address);
      assert.deepEqual([l.reserves, l.settles, l.spent, l.reserved], [1, 1, RESERVATION, 0], address);
    }
    assert.equal(held(rt), 0);
  } finally {
    await rt.close();
  }
});
