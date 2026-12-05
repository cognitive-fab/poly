// S594 (PS7.5a, PT6.4, PT12.2): a stop that reaches child machines. A detached spawn may wire a stop, `on parent
// terminal -> A`; when the parent reaches a terminal state the runtime sends A with { reason: "parent-terminal" } to
// each active wired child, whatever it is doing, and a child the stop makes terminal stops its own wired children.
// Check proves that a stop always stops (PL5106 STOP_WITHOUT_EFFECT otherwise); a configuration explores the stop as a
// message the parent's terminal step sends; the parent's manifest lists `detachedStops`, read back by poly-ref; and
// the journal records, on the parent's run and after the child's step, whether each stop took effect. Written by a
// separate writer from the specification commit ea9b7251 alone, before any code (rule 7a).
//
// The sources are under test/fixtures/s594/: session.poly (a session, its task with a fetch retried an hour later,
// the task's probe, a key `m` never created, and the configuration `sessions`; every stop always stops, so it checks
// CLEAN), crew.poly (a refuser whose stop is rejected while busy and a lingerer whose stop leaves it active: two
// PL5106 findings) and family.poly (one unit and a family of two, each with a stop). The attached case is
// conformance/m1/children.poly.
//
// Where the text leaves something open, this file reads it so:
//   - The form is the one PS7.5a and PT6.4 write, `spawn detached M as k -> C(args) on parent terminal -> A`, with no
//     `on complete`. The grammar of PT2 (ChildWiring) still starts with `on complete`, so today this form is PL0001 at
//     the parse, not the PL1201 that PS7.5a says it was. This file reads the grammar as gaining it.
//   - A family of detached children is PL0901 since S60 (test/detached.test.mjs). PT6.4 says a family wires every key
//     and the lowering expands it, so this file reads v1.8 as admitting a detached family that wires a stop. Only the
//     family tests rest on that reading, over their own source.
//   - A family's keys are named as an attached family's are (t[i] for i in 1..2 gives t1, t2), so u[i] gives u1, u2.
//   - `detachedStops` is a top-level field of effects.manifest.json. Its `machine` is the machine id the runtime
//     names it by, `<module>.<Machine>`, as in a createInstance intent. A machine that wires no stop has no entry.
//   - The ledger event's `child` is the child's instance id: `<P>/<key>` for a detached child, the kernel's id for
//     an attached one. Its body carries `reason` only when the outcome is `refused`.
//   - The child's step carries the action id `stop:<P>` and the data { reason: "parent-terminal" }. A repeat is a
//     dispatch of the same action under the same action id (`{ actionId }`, which the kernel answers `deduped`), or a
//     later worker pass: neither adds a step or a record.
//   - "Written after the child's step" is read in the order of the ledger table (its rowid): the child's step on the
//     child's run comes before the verdict on the parent's run.
//   - The stop is sent in a transaction after the parent's terminal step, or at the next worker pass; each run-time
//     test runs the worker a few times (clock steps of one second) before it reads the records, so it holds either way.
//   - PL5106 is reported on the stopped machine's own report, with the path to the state and the stop as the last
//     step of its witness. A witness is the shortest path, as every machine witness is.
//   - An effect in flight is not cancelled: its intent stays in the outbox, its handler still runs when it is due,
//     and the completion is a rejected step with the reason `terminal`.
//   - A stop with no parameters is accepted by the check (PT6.4). No run-time test uses one: the runtime always sends
//     { reason: "parent-terminal" }, and the text does not say what a strict domain with no parameters does with it.
//   - An attached child's cancel is covered for the outcome `stopped` only: the text does not say whether an attached
//     child already terminal at its parent's terminal step is recorded `already-terminal`.
//   - Not covered: the pass that resends a stop a crash interrupted (no public way to interrupt the send between the
//     parent's terminal step and the stop's transaction), and a decision in flight (the effect stands for both).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from '@poly/lang';
import { checkModule } from '@poly/core';
import { FAULTS } from '@poly/lower';
import { checkConfiguration, translationValidate } from '@poly/ref';
import { admit, checkFile } from '@poly/check';
import { FAULT_SOURCES } from './toolchain-faults.mjs';
import { ROOT, TEST_STD, build } from './helpers.mjs';
import { admitted, handleWith, loaded, makeKey, project } from './runtime-helpers.mjs';
import { acceptFindings } from './ex-kit.mjs';

const SESSION = 'test/fixtures/s594/session.poly';
const CREW = 'test/fixtures/s594/crew.poly';
const FAMILY = 'test/fixtures/s594/family.poly';
const CHILDREN = 'conformance/m1/children.poly';
const SESSION_SRC = readFileSync(join(ROOT, SESSION), 'utf8');
const CREW_SRC = readFileSync(join(ROOT, CREW), 'utf8');
const FAMILY_SRC = readFileSync(join(ROOT, FAMILY), 'utf8');
const OUT = join(ROOT, '.poly', 'test-s594');
const STOP_DATA = { reason: 'parent-terminal' };
const TASK_STOP = '  action Stop(reason: string check { "parent-terminal" })\n';
const TASK_STOP_HANDLER = "  on Stop(reason) {\n    phase' = Stopped\n  }\n";

const swap = (src, from, to) => { assert.ok(src.includes(from), from); return src.split(from).join(to); };
/** The source with every stop's wiring removed: what a program before v1.8 writes. */
const unwired = (src) => src.replace(/ on parent terminal -> \w+/g, '');
const all = (r) => [...r.diagnostics, ...r.machines.flatMap((m) => m.diagnostics), ...(r.configurations ?? []).flatMap((c) => c.diagnostics)];
const text = (r) => `${r.error ?? ''} ${JSON.stringify(all(r).map((d) => `${d.code} ${d.message}`))}`;
const parsed = (src) => { const p = parse(src); assert.deepEqual(p.diagnostics.map((d) => `${d.code} ${d.message}`), [], 'S594: the source parses'); return p.module; };
const checkCodes = (src) => checkModule(parsed(src)).diagnostics.map((d) => d.code);
const machineOf = (r, name) => { const m = r.machines.find((x) => x.machine === name); assert.ok(m, `${name} is reported: ${text(r)}`); return m; };

let n = 0;
/** Checks a source in a fresh directory. */
async function check(src, name) {
  const d = join(OUT, `case-${n++}`);
  rmSync(d, { recursive: true, force: true });
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, name), src);
  return checkFile(join(d, name), { root: d, std: TEST_STD });
}

/** Builds a source; a source the toolchain refuses fails the test on an assertion. */
function built(file, name, opts) {
  try { return build(join(ROOT, file), name, opts); } catch (e) { return assert.fail(`S594: ${file} builds: ${String(e.message).slice(0, 2000)}`); }
}
const manifestOf = (b) => JSON.parse(readFileSync(join(b.dir, 'effects.manifest.json'), 'utf8'));
const byMachine = (bs, name) => { const b = bs.find((x) => x.machine === name); assert.ok(b, `${name} is built`); return b; };

// ── Run time: what the tests read ───────────────────────────────────────────────────────────────────────────────

/** Runs the worker k times, one second apart: a stop sent at the terminal step or at the next pass is then done. */
const settle = async (rt, clock, k = 4) => { for (let i = 0; i < k; i++) { clock.advance(1_000); await rt.worker.tick(); } };
/** The stop records on a run (PT6.4), as { child, action, outcome } and the reason when the body has one. */
async function stopsOn(rt, run) {
  const es = (await rt.chain(run)).filter((e) => e.kind === 'verdict' && e.body?.stage === 'stop');
  return es.map((e) => ({ child: e.body.child, action: e.body.action, outcome: e.body.outcome, ...(Object.hasOwn(e.body, 'reason') ? { reason: e.body.reason } : {}) }))
    .sort((a, b) => String(a.child).localeCompare(String(b.child)));
}
const stepsUnder = async (rt, id, actionId) => (await rt.getJournal(id)).filter((r) => r.action_id === actionId);
/** The ledger table in the order it was written, each event parsed. */
const ledgerRows = (rt) => rt.store.db.prepare('SELECT rowid AS row, run, kind, event FROM poly_ledger ORDER BY rowid').all().map((r) => ({ row: r.row, run: r.run, kind: r.kind, event: JSON.parse(r.event) }));
function assertRecordAfterStep(rt, parent, child, actionId) {
  const rows = ledgerRows(rt);
  const step = rows.find((r) => r.run === child && r.kind === 'step' && r.event.body?.actionId === actionId);
  const record = rows.find((r) => r.run === parent && r.kind === 'verdict' && r.event.body?.stage === 'stop' && r.event.body?.child === child);
  assert.ok(step, `${child}: the stop's step under ${actionId} is in the ledger`);
  assert.ok(record, `${parent}: the stop record of ${child} is in the ledger`);
  assert.ok(step.row < record.row, `${child}: the record (row ${record.row}) is written after the child's step (row ${step.row})`);
}

let sessionAdmitted;
const session = () => (sessionAdmitted ??= admitted('s594-session', [SESSION]).catch((error) => ({ error })));
async function sessionRuntime() {
  const a = await session();
  if (a.error) assert.fail(`S594: a program that wires stops on detached spawns is admitted: ${String(a.error.message).slice(0, 2000)}`);
  return loaded(a);
}

/** PT12.5: a program with findings is admitted with a signed acceptance of each; returns what `loaded` needs. */
async function admittedWithFindings(name, sources) {
  const key = makeKey(name);
  const dir = project(name, sources, key, 'test-runtime');
  const accepted = await acceptFindings(dir);
  const r = await admit(dir);
  return { accepted, build: join(dir, '.poly', 'build'), certificate: r.certificatePath, trust: { [key.id]: key.publicKey } };
}
let crewAdmitted;
const crew = () => (crewAdmitted ??= admittedWithFindings('s594-crew', [CREW]).catch((error) => ({ error })));

// ── The language (PS7.5a, PT6.4) ────────────────────────────────────────────────────────────────────────────

test('S594, PS7.5a: `on parent terminal -> A` on a detached spawn is accepted, on a child, a grandchild and a key never created', () => {
  assert.deepEqual(checkCodes(SESSION_SRC), []);
  assert.deepEqual(checkCodes(CREW_SRC), [], 'the stops that do not always stop are a finding of the check, not a type error');
});

test('S594, PT6.4: the stop declares (reason: string check { "parent-terminal" }) or no parameters, PL1201 otherwise', () => {
  const late = swap(SESSION_SRC, TASK_STOP, '  action Stop(reason: string check { "late" })\n');
  assert.deepEqual(checkCodes(late).filter((c) => c === 'PL1201'), ['PL1201'], 'another constant');
  const other = swap(swap(SESSION_SRC, TASK_STOP, '  action Stop(n: 0..1)\n'), '  on Stop(reason) {', '  on Stop(n) {');
  assert.deepEqual(checkCodes(other).filter((c) => c === 'PL1201'), ['PL1201'], 'another parameter');
  const bare = swap(swap(SESSION_SRC, TASK_STOP, '  action Stop()\n'), '  on Stop(reason) {', '  on Stop {');
  assert.deepEqual(checkCodes(bare), [], 'a stop with no parameters is legal');
});

test('S594, PT6.4: a wired stop has a handler, PL6101 otherwise', () => {
  const src = swap(SESSION_SRC, TASK_STOP_HANDLER, '');
  assert.deepEqual(checkCodes(src).filter((c) => c === 'PL6101'), ['PL6101']);
});

// ── Check: the stop takes effect (PS7.5a, PL5106) ─────────────────────────────────────────────────────────────

test('S594, PS7.5a: a program whose every stop stops its child from every reachable state checks CLEAN, with no PL5106', { timeout: 300_000 }, async () => {
  const r = await check(SESSION_SRC, 'session.poly');
  assert.equal(r.verdict, 'CLEAN', text(r));
  assert.ok(!all(r).some((d) => d.code === 'PL5106'), text(r));
  for (const name of ['Task', 'Probe']) {
    const m = machineOf(r, name);
    assert.equal(m.stages.find((s) => s.stage === 'model-check')?.status, 'ran', `${name}: the model-check stage ran: ${JSON.stringify(m.stages)}`);
  }
});

test('S594, PS7.5a, PT12.2: a stop rejected in a reachable state, or accepted into one that is not terminal, is PL5106 STOP_WITHOUT_EFFECT, a finding whose witness ends in the stop', { timeout: 300_000 }, async () => {
  const r = await check(CREW_SRC, 'crew.poly');
  assert.equal(r.verdict, 'FINDINGS', text(r));
  // The refuser: rejected while busy. The shortest path there is Start, Work; then the stop.
  const refused = machineOf(r, 'Refuser').diagnostics.filter((d) => d.code === 'PL5106');
  assert.equal(refused.length, 1, text(r));
  assert.ok(refused[0].witness, `a finding with its witness: ${JSON.stringify(refused[0])}`);
  assert.deepEqual(refused[0].witness.trace.map((s) => s.action), ['Start', 'Work', 'Stop'], JSON.stringify(refused[0].witness.trace));
  // The lingerer: accepted into Draining, which is not terminal, from its initial state already.
  const lingers = machineOf(r, 'Lingerer').diagnostics.filter((d) => d.code === 'PL5106');
  assert.equal(lingers.length, 1, text(r));
  assert.ok(lingers[0].witness, `a finding with its witness: ${JSON.stringify(lingers[0])}`);
  assert.deepEqual(lingers[0].witness.trace.map((s) => s.action), ['Stop'], JSON.stringify(lingers[0].witness.trace));
  // Nothing else: the parent wires the stops and is not itself stopped by anything.
  assert.deepEqual(all(r).map((d) => d.code).sort(), ['PL5106', 'PL5106'], text(r));
});

// Guard (passes before the code, and must keep passing after it): PL5106 is about a wired stop. The same machines,
// with no stop wired, are what a program before v1.8 writes, and their verdict does not change (PS7.5a: opt-in).
test('S594 guard: the same machines with no stop wired have no PL5106 and check CLEAN', { timeout: 300_000 }, async () => {
  const r = await check(unwired(CREW_SRC), 'crew.poly');
  assert.equal(r.verdict, 'CLEAN', text(r));
  assert.ok(!all(r).some((d) => d.code === 'PL5106'), text(r));
});

// ── Configurations (PS7.5a, PS13) ───────────────────────────────────────────────────────────────────────────

test('S594, PS7.5a, PS13: the parent\'s terminal step sends the stop to each active child it wired as a message in transit, a stopped child stops its own, and a liveness property that needs both stopped holds', { timeout: 300_000 }, () => {
  const r = checkConfiguration(parsed(SESSION_SRC), 'sessions');
  assert.deepEqual(r.findings.map((f) => `${f.code} ${f.message}`), []);
  const s = r.instances.findIndex((x) => x.name === 's');
  const t = r.instances.findIndex((x) => x.name === 's/t');
  const p = r.instances.findIndex((x) => x.name === 's/t/p');
  assert.ok(s >= 0 && t >= 0 && p >= 0, JSON.stringify(r.instances));
  const stopOf = (mu, target, action) => mu.some((m) => m.target === target && m.action === action && JSON.stringify(m.data) === JSON.stringify(STOP_DATA));
  const closes = r.graph.edges.filter((e) => e.label.via === 'input' && e.label.instance === s && e.label.action === 'Close' && e.label.verdict.kind === 'accepted');
  assert.ok(closes.length > 0);
  let withTask = 0;
  for (const e of closes) {
    const pre = r.graph.states[e.from];
    const post = r.graph.states[e.to];
    const active = pre.sigma[t] && !['Done', 'Stopped'].includes(pre.sigma[t].phase.ctor);
    if (active) withTask++;
    // To each active child it wired, and to no key it never created.
    assert.equal(stopOf(post.mu, t, 'Stop'), Boolean(active), `the Close from ${JSON.stringify(pre)} to ${JSON.stringify(post)}`);
  }
  assert.ok(withTask > 0, 'a Close with the task active is explored');
  // The stop is delivered as a message, and the task it stops sends the probe its own.
  assert.ok(r.graph.edges.some((e) => e.label.via === 'deliver' && e.label.instance === t && e.label.action === 'Stop' && e.label.verdict.kind === 'accepted'), 'Stop is delivered to s/t');
  assert.ok(r.graph.edges.some((e) => e.label.via === 'deliver' && e.label.instance === p && e.label.action === 'Halt' && e.label.verdict.kind === 'accepted'), 'Halt is delivered to s/t/p');
});

// Guard (passes before the code): the configuration's liveness needs the stop. Without the wiring the task and the
// probe are never stopped, so the same properties fail, and the stuck state is reported.
test('S594 guard: without the wiring, the same configuration fails its liveness: the children of a closed session are never stopped', { timeout: 300_000 }, () => {
  const r = checkConfiguration(parsed(unwired(SESSION_SRC)), 'sessions');
  assert.ok(r.findings.some((f) => f.code === 'PL3301'), JSON.stringify(r.findings.map((f) => f.code)));
});

// ── Lowering and the read-back (PT6.4, the standing rule) ──────────────────────────────────────────────────────

test('S594, PT6.4: the parent\'s effects manifest lists its wired stops as detachedStops { key, machine, action }, in source order, and translation validation agrees', { timeout: 300_000 }, async () => {
  const bs = built(SESSION, 's594-session');
  // Begin wires t before More wires m: source order, not the keys' order.
  assert.deepEqual(manifestOf(byMachine(bs, 'Session')).detachedStops, [
    { key: 't', machine: 's594session.Task', action: 'Stop' },
    { key: 'm', machine: 's594session.Task', action: 'Stop' },
  ]);
  assert.deepEqual(manifestOf(byMachine(bs, 'Task')).detachedStops, [{ key: 'p', machine: 's594session.Probe', action: 'Halt' }]);
  assert.ok(!Object.hasOwn(manifestOf(byMachine(bs, 'Probe')), 'detachedStops'), 'a machine that wires no stop has no entry');
  for (const b of bs) {
    const r = await translationValidate(b.module, b.machine, b.dir, { program: b.program, std: b.std, sourceDir: b.sourceDir });
    assert.deepEqual(r.mismatches.map((d) => d.message), [], b.machine);
  }
});

test('S594, PT6.4: a family wires every key of the family, expanded to its keys in source order', { timeout: 300_000 }, async () => {
  assert.deepEqual(checkCodes(FAMILY_SRC), [], 'a detached family that wires a stop is accepted');
  const bs = built(FAMILY, 's594-family');
  assert.deepEqual(manifestOf(byMachine(bs, 'Fleet')).detachedStops, [
    { key: 'z', machine: 's594family.Unit', action: 'Stop' },
    { key: 'u1', machine: 's594family.Unit', action: 'Stop' },
    { key: 'u2', machine: 's594family.Unit', action: 'Stop' },
  ]);
  for (const b of bs) {
    const r = await translationValidate(b.module, b.machine, b.dir, { program: b.program, std: b.std, sourceDir: b.sourceDir });
    assert.deepEqual(r.mismatches.map((d) => d.message), [], b.machine);
  }
});

test('S594, the standing rule: the broken lowering detached-stop-dropped is in the explicit list of toolchain faults, and poly-ref\'s read-back catches it with PL2501', { timeout: 300_000 }, async () => {
  assert.ok(Object.hasOwn(FAULT_SOURCES, 'detached-stop-dropped'), Object.keys(FAULT_SOURCES).join(', '));
  assert.ok(FAULTS.includes('detached-stop-dropped'), `poly-lower has the fault: ${[...FAULTS].join(', ')}`);
  const good = byMachine(built(SESSION, 's594-good'), 'Session');
  const bad = byMachine(built(SESSION, 's594-dropped', { fault: 'detached-stop-dropped' }), 'Session');
  const goodStops = manifestOf(good).detachedStops ?? [];
  const badStops = manifestOf(bad).detachedStops ?? [];
  assert.equal(badStops.length, goodStops.length - 1, `the fault leaves an entry out: ${JSON.stringify(badStops)}`);
  const r = await translationValidate(bad.module, bad.machine, bad.dir, { program: bad.program, std: bad.std, sourceDir: bad.sourceDir });
  assert.ok(r.mismatches.length > 0, 'the read-back sees the dropped entry');
  assert.ok(r.mismatches.every((d) => d.code === 'PL2501'), JSON.stringify(r.mismatches.map((d) => d.code)));
});

// ── Run time (PT6.4) ────────────────────────────────────────────────────────────────────────────────────────

test('S594, PS7.5a, PT6.4: a parent reaching terminal stops its active wired child while it waits on an effect, and the grandchild through it; the effect is not cancelled and its late completion is refused as a step of a terminal instance', { timeout: 300_000 }, async () => {
  const { rt, clock } = await sessionRuntime();
  try {
    let calls = 0;
    // The first attempt fails, so the fetch is retried an hour later: in flight across the stop.
    handleWith(rt, 'task.fetch', async () => { calls++; if (calls === 1) throw new Error('S594: not yet'); return { ok: true }; });
    await rt.create('s594session.Session', { id: 's1' });
    await rt.dispatch('s1', 'Begin', {});
    await rt.dispatch('s1/t', 'Fetch', {});
    await settle(rt, clock);
    assert.equal(calls, 1);
    assert.equal((await rt.getState('s1/t')).state.phase, 'Fetching', 'the task waits on its effect');
    assert.equal((await rt.getState('s1/t/p')).state.phase, 'Live');

    assert.equal((await rt.dispatch('s1', 'Close', {})).terminal, true);
    await settle(rt, clock);
    // The task is stopped, under the action id stop:<P>, with the data the runtime sends.
    const task = await rt.getState('s1/t');
    assert.equal(task.status, 'terminal', JSON.stringify(task));
    assert.equal(task.state.phase, 'Stopped');
    const [step] = await stepsUnder(rt, 's1/t', 'stop:s1');
    assert.ok(step, JSON.stringify((await rt.getJournal('s1/t')).map((r) => [r.action, r.action_id])));
    assert.equal(step.action, 'Stop');
    assert.deepEqual(step.data, STOP_DATA);
    assert.equal(step.step_kind, 'accepted');
    // The probe is stopped through its stopped parent, under that parent's id.
    const probe = await rt.getState('s1/t/p');
    assert.equal(probe.status, 'terminal', JSON.stringify(probe));
    assert.equal(probe.state.phase, 'Halted');
    const [halt] = await stepsUnder(rt, 's1/t/p', 'stop:s1/t');
    assert.ok(halt, JSON.stringify((await rt.getJournal('s1/t/p')).map((r) => [r.action, r.action_id])));
    assert.deepEqual(halt.data, STOP_DATA);
    // Each record is on the parent's run; the key m, never created, writes nothing.
    assert.deepEqual(await stopsOn(rt, 's1'), [{ child: 's1/t', action: 'Stop', outcome: 'stopped' }]);
    assert.deepEqual(await stopsOn(rt, 's1/t'), [{ child: 's1/t/p', action: 'Halt', outcome: 'stopped' }]);
    assert.deepEqual(await stopsOn(rt, 's1/t/p'), []);

    // Not cancelled: the intent is still in the outbox, and its handler runs when it is due.
    const [intent] = (await rt.outbox('s1/t')).filter((r) => r.kind === 'task.fetch');
    assert.equal(intent?.status, 'pending', JSON.stringify(intent));
    clock.advance(2 * 3_600_000);
    await settle(rt, clock);
    assert.equal(calls, 2, 'the effect in flight ran');
    const [late] = await stepsUnder(rt, 's1/t', `${intent.intent_id}:done`);
    assert.ok(late, JSON.stringify((await rt.getJournal('s1/t')).map((r) => [r.action, r.action_id, r.step_kind])));
    assert.equal(late.action, 'Fetched');
    assert.equal(late.step_kind, 'rejected');
    assert.equal(late.reject_reason, 'terminal');
    assert.equal((await rt.getState('s1/t')).state.phase, 'Stopped');
  } finally {
    await rt.close();
  }
});

test('S594, PT6.4: the record is written after the child\'s step, on the parent\'s run', { timeout: 300_000 }, async () => {
  const { rt, clock } = await sessionRuntime();
  try {
    await rt.create('s594session.Session', { id: 's1' });
    await rt.dispatch('s1', 'Begin', {});
    await rt.dispatch('s1', 'Close', {});
    await settle(rt, clock);
    assert.deepEqual(await stopsOn(rt, 's1'), [{ child: 's1/t', action: 'Stop', outcome: 'stopped' }]);
    assert.deepEqual(await stopsOn(rt, 's1/t'), [{ child: 's1/t/p', action: 'Halt', outcome: 'stopped' }]);
    assertRecordAfterStep(rt, 's1', 's1/t', 'stop:s1');
    assertRecordAfterStep(rt, 's1/t', 's1/t/p', 'stop:s1/t');
  } finally {
    await rt.close();
  }
});

test('S594, PT6.4: a child that stopped before its parent is recorded already-terminal, with no step sent; its own wired child was stopped when it stopped', { timeout: 300_000 }, async () => {
  const { rt, clock } = await sessionRuntime();
  try {
    await rt.create('s594session.Session', { id: 's2' });
    await rt.dispatch('s2', 'Begin', {});
    // The task finishes on its own: a terminal step of a parent, so its probe is stopped (PS7.5a).
    await rt.dispatch('s2/t', 'Finish', {});
    await settle(rt, clock);
    assert.equal((await rt.getState('s2/t/p')).state.phase, 'Halted');
    assert.deepEqual(await stopsOn(rt, 's2/t'), [{ child: 's2/t/p', action: 'Halt', outcome: 'stopped' }]);
    await rt.dispatch('s2', 'Close', {});
    await settle(rt, clock);
    assert.deepEqual(await stopsOn(rt, 's2'), [{ child: 's2/t', action: 'Stop', outcome: 'already-terminal' }]);
    assert.deepEqual(await stepsUnder(rt, 's2/t', 'stop:s2'), [], 'no step is sent to a child already terminal');
    assert.equal((await rt.getState('s2/t')).state.phase, 'Done');
  } finally {
    await rt.close();
  }
});

test('S594, PT6.4: a repeat dedupes: later worker passes and a resend under stop:<P> add no step and no record', { timeout: 300_000 }, async () => {
  const { rt, clock } = await sessionRuntime();
  try {
    await rt.create('s594session.Session', { id: 's3' });
    await rt.dispatch('s3', 'Begin', {});
    await rt.dispatch('s3', 'Close', {});
    await settle(rt, clock);
    assert.equal((await stepsUnder(rt, 's3/t', 'stop:s3')).length, 1);
    const journal = (await rt.getJournal('s3/t')).length;
    await settle(rt, clock, 6);
    const again = await rt.dispatch('s3/t', 'Stop', STOP_DATA, { actionId: 'stop:s3' });
    assert.equal(again.deduped, true, JSON.stringify(again));
    assert.equal((await rt.getJournal('s3/t')).length, journal, 'the same action id adds no step');
    assert.equal((await stepsUnder(rt, 's3/t', 'stop:s3')).length, 1);
    assert.deepEqual(await stopsOn(rt, 's3'), [{ child: 's3/t', action: 'Stop', outcome: 'stopped' }], 'one record per child');
  } finally {
    await rt.close();
  }
});

test('S594, PT6.4: a stop the child rejects is recorded refused with its reason, and one that leaves it active not-terminal', { timeout: 300_000 }, async () => {
  const a = await crew();
  if (a.error) assert.fail(`S594: the crew is admitted with its findings accepted: ${String(a.error.message).slice(0, 2000)}`);
  assert.deepEqual([...a.accepted].sort(), ['PL5106', 'PL5106'], 'its two findings are PL5106');
  const { rt, clock } = await loaded(a);
  try {
    // c1: the refuser is busy when its parent stops.
    await rt.create('s594crew.Crew', { id: 'c1' });
    await rt.dispatch('c1', 'Begin', {});
    await rt.dispatch('c1/ra', 'Work', {});
    await rt.dispatch('c1', 'Close', {});
    await settle(rt, clock);
    assert.deepEqual(await stopsOn(rt, 'c1'), [
      { child: 'c1/lb', action: 'Stop', outcome: 'not-terminal' },
      { child: 'c1/ra', action: 'Stop', outcome: 'refused', reason: 'busy' },
    ]);
    const [refused] = await stepsUnder(rt, 'c1/ra', 'stop:c1');
    assert.equal(refused?.step_kind, 'rejected', JSON.stringify(refused));
    assert.equal(refused.reject_reason, 'busy');
    assert.equal((await rt.getState('c1/ra')).status, 'active');
    const lingerer = await rt.getState('c1/lb');
    assert.equal(lingerer.status, 'active');
    assert.equal(lingerer.state.phase, 'Draining');
    assertRecordAfterStep(rt, 'c1', 'c1/ra', 'stop:c1');
    assertRecordAfterStep(rt, 'c1', 'c1/lb', 'stop:c1');
    // c2: the refuser is ready, so its stop takes effect; the lingerer still lingers.
    await rt.create('s594crew.Crew', { id: 'c2' });
    await rt.dispatch('c2', 'Begin', {});
    await rt.dispatch('c2', 'Close', {});
    await settle(rt, clock);
    assert.deepEqual(await stopsOn(rt, 'c2'), [
      { child: 'c2/lb', action: 'Stop', outcome: 'not-terminal' },
      { child: 'c2/ra', action: 'Stop', outcome: 'stopped' },
    ]);
  } finally {
    await rt.close();
  }
});

test('S594, PT6.4: every key of a family is stopped and recorded', { timeout: 300_000 }, async () => {
  const a = await admitted('s594-family', [FAMILY]).catch((error) => ({ error }));
  if (a.error) assert.fail(`S594: a fleet with a family of wired stops is admitted: ${String(a.error.message).slice(0, 2000)}`);
  const { rt, clock } = await loaded(a);
  try {
    await rt.create('s594family.Fleet', { id: 'f1' });
    await rt.dispatch('f1', 'Launch', {});
    await rt.dispatch('f1', 'Close', {});
    await settle(rt, clock);
    assert.deepEqual(await stopsOn(rt, 'f1'), ['f1/u1', 'f1/u2', 'f1/z'].map((child) => ({ child, action: 'Stop', outcome: 'stopped' })));
    for (const k of ['z', 'u1', 'u2']) assert.equal((await rt.getState(`f1/${k}`)).state.phase, 'Stopped', k);
  } finally {
    await rt.close();
  }
});

test('S594, PT6.4: an attached child\'s parent-terminal cancel, delivered in the parent\'s cascade, is recorded the same way', { timeout: 300_000 }, async () => {
  const a = await admitted('s594-attached', [CHILDREN]);
  const { rt } = await loaded(a);
  try {
    await rt.create('shop.Order', { id: 'o1' });
    await rt.dispatch('o1', 'Checkout', {});
    const [box] = await rt.store.listChildren('o1');
    await rt.dispatch('o1', 'Cancel', {});
    assert.equal((await rt.getState(box.instance_id)).state.ship, 'Voided');
    assert.deepEqual(await stopsOn(rt, 'o1'), [{ child: box.instance_id, action: 'Void', outcome: 'stopped' }]);
    const rows = ledgerRows(rt);
    const step = rows.find((r) => r.run === box.instance_id && r.kind === 'step' && r.event.body?.action === 'Void');
    const record = rows.find((r) => r.run === 'o1' && r.kind === 'verdict' && r.event.body?.stage === 'stop');
    assert.ok(step && record && step.row < record.row, 'the record is written after the child\'s step');
  } finally {
    await rt.close();
  }
});
