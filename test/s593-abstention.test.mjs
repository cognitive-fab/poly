// S593 (PS4.4a, PT2, PT9.2, PT9.7 rule 6, PT10r, PT12.2, PT34.4): abstention as an outcome. A decision that writes
// `abstained -> A(args)` has a third completion beside `ok` and `failed`; the runtime turns a provider's abstention into
// an escalation with the reason `abstained`, the model's words kept by digest and never in the journal; a person's
// approval has the decision asked again; a timeout, or the bound of two returns to the gate, delivers `A`. A decision
// that does not write it keeps v1.7's path exactly. Written by a separate writer from the specification commit
// ab1bceb4 and its amendment 1 (a66e8887) alone, before any code (rule 7a). Every provider is recorded (S356): no test
// calls a model.
//
// The sources are test/fixtures/s593/desk.poly (a ticket desk whose decision writes `abstained`, its `failed` and
// `abstained` completions carrying the constants 1 and 2) and test/fixtures/s593/writer.poly (the S454 writer under a
// monthly budget, with `abstained`). The decision that does not write `abstained` is conformance/m4/router.poly's.
//
// Where the text leaves something open, this file reads it so:
//   - "at most once" is PL1002, as a decision that states `failed` twice is today; an argument that is not a constant
//     is PL1201, as for `failed` (PD1.2f, S67). The specification names no code for either.
//   - "in an effect it is a syntax error, in both surfaces" is PL0001 in the text and PL0301 in the embedded surface,
//     the codes each surface gives an item outside its grammar today. `abstained` binds nothing, so `abstained(r) ->`
//     is PL0001. These pass on today's tree and are named `guard`.
//   - The provider's question for the desk names the decision `route` (observed on today's tree), so the recorded
//     entries are written `{ match: { decision: 'route' }, abstain: "<reason>" }`, the form PT9.2 gives.
//   - "kept in the store by its digest" is read as: the store's body table gives the digest back as something that
//     holds the reason (`rt.store.body(abstention)`, the reader of every other digest a ledger event carries).
//   - The verdict event's `abstention` and the decision event's `abstention` are the same digest, of the same reason.
//   - A decision that does not write `abstained` (amendment 1): v1.7's path exactly. The call fails and ends
//     `exhausted`, wired to the failed action (the action id `<intent>:exhausted`, as test/outbox-intent.test.mjs reads
//     a hook), with no escalation and no decision event, which is what v1.7 writes on that path today. Its test passes
//     today and is named `guard`.
//   - PS4.4a (amendment 1): check offers the abstained completion over its parameters' check domains, as it offers
//     the failed one, so the instance prints the same domain for RouteAbstained.code as for RouteFailed.code; the
//     constant it is written with is the data the runtime delivers (asserted on the timeout's completion).
//   - A history entry is compared whole, as test/s592-one-decision.test.mjs compares it (amendment 1 of S592): an
//     escalation's entry is `{ outcome, reason, at }`, with no `abstention`.
//   - The load refusal names the hook and the action, as the kernel's refusal of the three other hooks does; the test
//     matches /onAbstain/ and /Nowhere/, not polyrun's wording.
//   - The bound: an intent that has gone back to the gate twice by abstentions (two approvals) abstains a third time,
//     and is Settled with the `abstained` completion and no escalation.
//   - The report (PT34.4, amendment 1): an escalation `abstained` is counted once per call, a call that abstains
//     twice with an approval between them included, and the timeout of an abstention's escalation is the runtime's
//     refusal `escalation-timeout`. An allow of a call a person approved is never counted in its scope (S592). A call
//     allowed, escalated by its abstention and refused at the timeout, with no approval, has no allow in its scope:
//     a call is counted by its final outcome (the owner's ruling of 2026-12-05, PT34.4), no longer a reading.
//   - Budget: the abstained call carries no usage, so it is charged its full reservation (S361) and settled; usage
//     replayed with an `abstain` entry is not covered here.
//   - Not covered: `poly journal fit`, `poly journal eval` and `poly refit` skipping an abstained record (PS22).
//
// Worker conformance (PT9.7 rule 6, amendment 1): a decision is tried once (PD1.7), so a real intent takes `Abstain`
// at bound 1 with n = 1, and the corpus of effect jobs in test/outbox-intent.test.mjs (bound 3) never takes it. The
// bound-1 `Abstain` edges are covered here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, format } from '@poly/lang';
import { canonicalize, checkModule, digest, sha256OfBytes, certificateDigest, signDigest } from '@poly/core';
import { printModule, readEmbedded } from '@poly/embed';
import { admit, checkFile, workerConformance } from '@poly/check';
import { checkMachine, flatten, translationValidate } from '@poly/ref';
import { load, LoadError, RefusedDispatch, recordedProvider } from '@poly/runtime';
import { modelSource, BOUNDS } from '@poly/runtime/model';
import { ACCEPT_TEST_ANCHORS, ROOT, TEST_STD, build } from './helpers.mjs';
import { PERSON, admitted, approveAs, loaded, makeKey, project } from './runtime-helpers.mjs';

const DESK = 'test/fixtures/s593/desk.poly';
const WRITER = 'test/fixtures/s593/writer.poly';
const ROUTER = 'conformance/m4/router.poly';
const DESK_SRC = readFileSync(join(ROOT, DESK), 'utf8');
const ROUTER_SRC = readFileSync(join(ROOT, ROUTER), 'utf8');
const OUT = join(ROOT, '.poly', 'test-s593');
const CLI = join(ROOT, 'packages', 'poly-check', 'dist', 'src', 'cli.js');
const WORKER_SOURCE = join(ROOT, 'packages', 'poly-runtime', 'src', 'worker.ts');
const TIMEOUT_MS = 600_000;
const TEXT = { text: 'where is my refund' };
const ABSTAINED_LINE = '    abstained -> RouteAbstained(code: 2)\n';
// The model's own words: unique, so a scan of the journal for them finds them only if they were written there.
const REASON = 'S593 recorded reason: the ticket reads as a refund and as a complaint, and I cannot decide which.';
const ABSTAIN = { match: { decision: 'route' }, abstain: REASON };
const STATUS = { match: { decision: 'route' }, answer: 'Status', distribution: [['Status', 0.9], ['Other', 0.1]] };

const swap = (src, from, to) => { assert.ok(src.includes(from), from); return src.split(from).join(to); };
const all = (r) => [...r.diagnostics, ...r.machines.flatMap((m) => m.diagnostics), ...(r.configurations ?? []).flatMap((c) => c.diagnostics)];
const text = (r) => `${r.error ?? ''} ${JSON.stringify(all(r).map((d) => `${d.code} ${d.message}`))}`;
const codesOf = (r) => all(r).map((d) => d.code);
const parsed = (src) => { const p = parse(src); assert.deepEqual(p.diagnostics.map((d) => `${d.code} ${d.message}`), [], 'S593: the source parses'); return p.module; };
const checkCodes = (src) => checkModule(parsed(src)).diagnostics.map((d) => d.code);

let n = 0;
/** Checks a source in a fresh directory, with the files of `copy` (directories) copied beside it. */
async function check(src, name = 'desk.poly', copy = []) {
  const d = join(OUT, `case-${n++}`);
  rmSync(d, { recursive: true, force: true });
  mkdirSync(d, { recursive: true });
  for (const [from, to] of copy) cpSync(from, join(d, to), { recursive: true });
  writeFileSync(join(d, name), src);
  return { r: await checkFile(join(d, name), { root: d, std: TEST_STD }), dir: d, build: join(d, '.poly', 'build') };
}

/** One recorded provider per question, in turn (the last answers every later one); `asked` lists the questions. */
function inTurn(...entries) {
  const recorded = entries.map((e) => recordedProvider([e]));
  const asked = [];
  const provider = (q, m) => { asked.push(q); return recorded[Math.min(asked.length - 1, recorded.length - 1)](q, m); };
  return { provider, asked };
}

// ── The desk, admitted once. A source the toolchain refuses fails each test on an assertion, never at import. ──────

let deskAdmitted;
const desk = () => (deskAdmitted ??= admitted('s593-desk', [DESK]).catch((error) => ({ error })));
async function deskRuntime(extra = {}) {
  const a = await desk();
  if (a.error) assert.fail(`S593: a decision that writes abstained is admitted: ${String(a.error.message).slice(0, 2000)}`);
  return { a, ...(await loaded(a, { gate: { escalationTimeoutMs: TIMEOUT_MS }, ...extra })) };
}

const ticks = async (rt, clock, k = 6) => { for (let i = 0; i < k; i++) { clock.advance(1_000); await rt.worker.tick(); } };
async function ask(rt, clock, id, machine = 's593desk.Ticket') {
  await rt.create(machine, { id });
  await rt.dispatch(id, 'Received', TEXT);
  await ticks(rt, clock);
}
const routeRow = async (rt, id) => (await rt.outbox(id)).find((r) => r.kind === 'decision.route');
const intentOf = async (rt, id) => (await routeRow(rt, id))?.intent_id;
const phaseOf = async (rt, id) => (await rt.getState(id)).state.phase;
const actionsOf = async (rt, id) => (await rt.getJournal(id)).map((r) => r.action);
const decisionsOf = async (rt, id) => (await rt.chain(id)).filter((e) => e.kind === 'decision');
const ledgerText = (rt) => rt.store.db.prepare('SELECT event FROM poly_ledger').all().map((r) => r.event).join('\n');

// The decision events of amendment 1 of S592: the gate verdicts with these outcomes. A `settled` event is not one.
const DECIDED = new Set(['escalated', 'approved', 'allowed', 'denied', 'rechecked']);
const gateEvents = async (rt, id) => (await rt.chain(id)).filter((e) => e.kind === 'verdict' && e.body?.stage === 'gate' && DECIDED.has(e.body.outcome));
const show = (es) => JSON.stringify(es.map((e) => [e.body.outcome, e.body.reason ?? null, e.body.by ?? null, e.body.history ?? null]));
const entry = (e) => ({
  outcome: e.body.outcome, at: e.at,
  ...(['escalated', 'rechecked', 'denied'].includes(e.body.outcome) ? { reason: e.body.reason } : {}),
  ...(e.body.outcome === 'approved' ? { by: e.body.by } : {}),
});
/** A call's path (PT9.2, S592): these outcomes in order under one intent; each event after the first carries the earlier ones. */
async function assertPath(rt, id, outcomes) {
  const es = await gateEvents(rt, id);
  assert.deepEqual(es.map((e) => e.body.outcome), outcomes, `${id}: ${show(es)}`);
  assert.equal(new Set(es.map((e) => e.body.intent)).size, 1, `${id}: one intent: ${show(es)}`);
  assert.ok(!Object.hasOwn(es[0].body, 'history'), `${id}: the first event carries no history: ${show(es)}`);
  for (let i = 1; i < es.length; i++) assert.deepEqual(es[i].body.history, es.slice(0, i).map(entry), `${id}: event ${i} (${es[i].body.outcome}) carries the earlier decision events: ${show(es)}`);
  return es;
}

/** The record of an abstained call (PT9.2): abstained and the reason's digest, and no answer of any kind. */
function assertAbstainedRecord(d, what) {
  assert.equal(d.abstained, true, `${what}: the decision event records abstained: ${JSON.stringify(d)}`);
  assert.match(String(d.abstention), /^sha256:[0-9a-f]{64}$/, `${what}: the reason's digest: ${JSON.stringify(d)}`);
  for (const k of ['answer', 'conf', 'margin', 'distribution']) assert.ok(!Object.hasOwn(d, k), `${what}: no ${k}: ${JSON.stringify(d)}`);
}

// ── The language (PT2, PS4.4a, PT10r, PT12.2) ───────────────────────────────────────────────────────────────

test('S593, PT2: `abstained -> A(args)` in a decision parses, checks CLEAN, formats back to itself, and prints and reads back in the embedded surface with one digest', { timeout: 300_000 }, async () => {
  const m = parsed(DESK_SRC);
  const text1 = format(m);
  assert.match(text1, /abstained -> RouteAbstained\(code: 2\)/, 'the formatter keeps the outcome');
  assert.equal(digest(parse(text1).module), digest(m), 'the formatted text has the digest of the source');
  const ts = printModule(m);
  assert.match(ts, /abstained\("RouteAbstained"/, 'the embedded printer writes the item abstained("A", args)');
  assert.match(ts.split('\n')[0], /\babstained\b/, 'the embedded file imports the combinator');
  const back = readEmbedded(ts, 'desk.ts');
  assert.deepEqual(back.diagnostics.map((d) => `${d.code} ${d.message}`), []);
  assert.equal(digest(back.module), digest(m), 'the embedded print reads back to the same module');
  const { r } = await check(DESK_SRC);
  assert.equal(r.verdict, 'CLEAN', text(r));
  // The embedded twin checks as the text does.
  const e = await check(ts, 'desk.ts');
  assert.equal(e.r.verdict, 'CLEAN', text(e.r));
});

test('S593, PS4.4a (amendment 1): check explores the abstained completion as it explores failed, over its parameters\' check domains: an invariant only an abstention breaks is a finding whose witness takes RouteAbstained', { timeout: 300_000 }, async () => {
  const src = swap(DESK_SRC, '  path property one-routing', '  invariant never-abstained: phase != Abstained\n  path property one-routing');
  const { r } = await check(src);
  assert.equal(r.verdict, 'FINDINGS', text(r));
  // The completion is offered over its domain, as the failed one is, not narrowed to the constant it is written with.
  const domains = r.machines[0].instance.domains;
  const failedDomain = domains.find((x) => x.startsWith('RouteFailed.code '));
  assert.ok(failedDomain, JSON.stringify(domains));
  assert.ok(domains.includes(failedDomain.replace('RouteFailed.code ', 'RouteAbstained.code ')), `RouteAbstained.code is offered as RouteFailed.code is: ${JSON.stringify(domains)}`);
  const d = all(r).find((x) => x.code === 'PL3001');
  assert.ok(d, text(r));
  assert.deepEqual(d.witness.trace.map((s) => s.action), ['Received', 'RouteAbstained'], JSON.stringify(d.witness.trace));
});

test('S593, PT9.2: `abstained` is written at most once (PL1002) and its arguments are constants (PL1201)', () => {
  assert.deepEqual(checkCodes(DESK_SRC), [], 'the desk has no diagnostic');
  assert.ok(checkCodes(swap(DESK_SRC, ABSTAINED_LINE, ABSTAINED_LINE + ABSTAINED_LINE)).includes('PL1002'), 'twice is PL1002');
  // A field is not a constant: a manifest cannot compute (S67).
  const field = swap(swap(DESK_SRC, '    phase : Phase = New\n', '    phase : Phase = New\n    tries : 0..3 = 0\n'), ABSTAINED_LINE, '    abstained -> RouteAbstained(code: tries)\n');
  assert.ok(checkCodes(field).includes('PL1201'), 'a field as an argument is PL1201, as for failed');
  // An abstention with no arguments, to an action with none, is accepted.
  const bare = swap(swap(swap(DESK_SRC, 'action RouteAbstained(code: 0..3)', 'action RouteAbstained()'), 'on RouteAbstained(code) {', 'on RouteAbstained {'), ABSTAINED_LINE, '    abstained -> RouteAbstained()\n');
  assert.deepEqual(checkCodes(bare), []);
});

// Guard (passes before the code, and must keep passing after it): `abstained` is a decision's outcome only, and binds
// nothing. Today it is outside every grammar, so these hold already; the code must not open them.
test('S593 guard: `abstained` in an effect is a syntax error in both surfaces, and `abstained(r) ->` is one too', () => {
  const effect = swap(ROUTER_SRC, '    class irreversible\n', '    class irreversible\n    abstained -> RefundDone()\n');
  assert.ok(parse(effect).diagnostics.some((d) => d.code === 'PL0001'), 'text: PL0001');
  const ts = printModule(parse(ROUTER_SRC).module);
  const imported = ts.replace(/^import \{ /, 'import { abstained, ');
  const embedded = swap(imported, 'cls("irreversible")', 'cls("irreversible"), abstained("RefundDone", [])');
  const r = readEmbedded(embedded, 'router.ts');
  assert.ok(r.diagnostics.some((d) => d.code === 'PL0301'), `embedded: PL0301: ${JSON.stringify(r.diagnostics)}`);
  assert.ok(parse(swap(DESK_SRC, ABSTAINED_LINE, '    abstained(r) -> RouteAbstained(code: 2)\n')).diagnostics.some((d) => d.code === 'PL0001'), 'abstained binds nothing');
});

test('S593, PT10r, PT12.2: a routed decision that writes `abstained` is PL6205 ABSTENTION_ON_ROUTED_DECISION', { timeout: 300_000 }, async () => {
  const M11 = join(ROOT, 'test', 'fixtures', 'm11');
  const routed = swap(readFileSync(join(M11, 'desk.poly'), 'utf8'), '    failed -> Unclassified()\n', '    failed -> Unclassified()\n    abstained -> Unclassified()\n');
  const { r } = await check(routed, 'desk.poly', [[join(M11, 'prices'), 'prices'], [join(M11, 'maps'), 'maps']]);
  assert.equal(r.verdict, 'REFUSED', text(r));
  assert.ok(codesOf(r).includes('PL6205'), text(r));
  assert.ok(!codesOf(r).includes('PL0001'), `a type error, not a syntax error: ${text(r)}`);
});

// ── The lowering (PT9.2, the standing rule) ─────────────────────────────────────────────────────────────────

test('S593, PT9.2: the decision\'s manifest entry gains onAbstain { action, data } as onFailure is; a decision that does not write abstained has none; translation validation agrees', { timeout: 300_000 }, async () => {
  let built;
  try { built = build(join(ROOT, DESK), 's593'); } catch (e) { assert.fail(`S593: the desk builds: ${e.message}`); }
  const [b] = built;
  const entry = JSON.parse(readFileSync(join(b.dir, 'effects.manifest.json'), 'utf8')).effects['decision.route'];
  assert.deepEqual(entry.onFailure, { action: 'RouteFailed', data: { code: 1 } }, JSON.stringify(entry));
  assert.deepEqual(entry.onAbstain, { action: 'RouteAbstained', data: { code: 2 } }, JSON.stringify(entry));
  const r = await translationValidate(b.module, b.machine, b.dir, { program: b.program, std: b.std, sourceDir: b.sourceDir });
  assert.deepEqual(r.mismatches.map((d) => d.message), []);
  const [router] = build(join(ROOT, ROUTER), 's593-router');
  const plain = JSON.parse(readFileSync(join(router.dir, 'effects.manifest.json'), 'utf8')).effects['decision.route'];
  assert.ok(!Object.hasOwn(plain, 'onAbstain'), JSON.stringify(plain));
});

// ── PT9.7 rule 6: the model ─────────────────────────────────────────────────────────────────────────────────

test('S593, PT9.7 rule 6: OutboxIntent at every bound 1 to 10 takes Abstain from Running{n, r} to Escalated{false, n - 1, r + 1} when r < 2, else to Settled{n, r}, rejects it elsewhere ("not-running", or "terminal" in a terminal state), and stays CLEAN with liveness over 17m + 8 states', { timeout: 600_000 }, async () => {
  const dir = join(OUT, 'model');
  mkdirSync(dir, { recursive: true });
  assert.deepEqual([...BOUNDS], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  for (const m of BOUNDS) {
    const ref = checkMachine(parse(modelSource(m)).module, 'OutboxIntent');
    const g = ref.graph;
    const abstain = g.edges.filter((e) => e.label.action === 'Abstain');
    const accepted = abstain.filter((e) => e.label.verdict.kind === 'accepted');
    assert.equal(accepted.length, 3 * m, `bound ${m}: one accepted Abstain from each Running{attempt 1..${m}, rechecks 0..2}`);
    for (const e of abstain) {
      const from = g.states[e.from].intent;
      if (from.ctor !== 'Running') {
        // A terminal state (the model's terminal clause) refuses every action, with the reason "terminal".
        const reason = ['Done', 'Denied', 'Dead'].includes(from.ctor) ? 'terminal' : 'not-running';
        assert.deepEqual(e.label.verdict, { kind: 'rejected', reason }, `bound ${m}: Abstain from ${JSON.stringify(from)}`);
        continue;
      }
      assert.equal(e.label.verdict.kind, 'accepted', `bound ${m}: Abstain from ${JSON.stringify(from)}`);
      const { attempt, rechecks } = from.payload;
      const want = rechecks < 2
        ? { ctor: 'Escalated', payload: { approved: false, attempts: attempt - 1, rechecks: rechecks + 1 } }
        : { ctor: 'Settled', payload: { attempt, rechecks } };
      assert.deepEqual(g.states[e.to].intent, want, `bound ${m}: Abstain from ${JSON.stringify(from)}`);
    }
    // No state is added: the state count is still 17m + 8, and the model is CLEAN with its liveness.
    assert.equal(g.states.length, 17 * m + 8, `bound ${m}: states`);
    const f = join(dir, `outbox-${m}.poly`);
    writeFileSync(f, modelSource(m));
    const r = await checkFile(f, { root: dir });
    const mc = r.machines[0];
    assert.equal(r.verdict, 'CLEAN', `bound ${m}: ${text(r)}`);
    assert.equal(mc.instance.states, 17 * m + 8, `bound ${m}`);
    for (const stage of ['model-check', 'deadlock', 'liveness']) assert.equal(mc.stages.find((s) => s.stage === stage)?.verdict, 'CLEAN', `bound ${m} ${stage}`);
    assert.deepEqual([mc.notRun, mc.vacuous], [[], []], `bound ${m}`);
  }
});

// ── Run time (PT9.2) ────────────────────────────────────────────────────────────────────────────────────────

test('S593, PT9.2: an abstention is escalated with reason abstained and the reason\'s digest; the call\'s decision event records abstained and no answer; an observation records abstained; the model\'s words are nowhere in the journal', { timeout: 300_000 }, async () => {
  const { rt, clock } = await deskRuntime();
  try {
    const p = inTurn(ABSTAIN);
    rt.provide('route', { provider: p.provider, model: 'jev-latest' });
    await ask(rt, clock, 'e-1');
    assert.equal(p.asked.length, 1, 'the provider was asked once');
    const es = await gateEvents(rt, 'e-1');
    assert.deepEqual(es.map((e) => e.body.outcome), ['allowed', 'escalated'], show(es));
    const esc = es[1].body;
    assert.equal(esc.reason, 'abstained', JSON.stringify(esc));
    assert.match(String(esc.abstention), /^sha256:[0-9a-f]{64}$/, JSON.stringify(esc));
    const ds = await decisionsOf(rt, 'e-1');
    assert.equal(ds.length, 1, 'the call\'s decision event is written with the escalation');
    assertAbstainedRecord(ds[0].body, 'e-1');
    assert.equal(ds[0].body.abstention, esc.abstention, 'the escalation and the record name one reason');
    const intent = await intentOf(rt, 'e-1');
    assert.ok((await rt.chain('e-1')).some((e) => e.kind === 'observation' && e.body.intent === intent && e.body.outcome === 'abstained'), 'an observation of outcome abstained (S138)');
    // The intent waits for a person, not approved, and the machine has taken no completion.
    const st = await rt.worker.intentState(await routeRow(rt, 'e-1'));
    assert.equal(st?.intent, 'Escalated', JSON.stringify(st));
    assert.equal(await phaseOf(rt, 'e-1'), 'Asking');
    assert.ok(!(await actionsOf(rt, 'e-1')).some((a) => a === 'RouteAbstained' || a === 'RouteFailed'), 'no completion yet');
    // S310: the model's words are kept by digest, in the store, and never in the journal.
    assert.ok(!ledgerText(rt).includes(REASON), 'the reason is in no ledger event');
    assert.ok(!JSON.stringify(await rt.getJournal('e-1')).includes(REASON), 'the reason is in no journal row');
    assert.ok(JSON.stringify(await rt.store.body(esc.abstention) ?? null).includes(REASON), 'the store keeps the reason under its digest');
  } finally { await rt.close(); }
});

test('S593, PT9.2, S592: an approval has the decision asked again; its answer completes it; the path is allowed, escalated (abstained), approved, allowed, each event after the first carrying the earlier ones', { timeout: 300_000 }, async () => {
  const { rt, clock } = await deskRuntime();
  try {
    const p = inTurn(ABSTAIN, STATUS);
    rt.provide('route', { provider: p.provider, model: 'jev-latest' });
    await ask(rt, clock, 'a-1');
    assert.equal(p.asked.length, 1);
    await approveAs(rt, await intentOf(rt, 'a-1'));
    await ticks(rt, clock);
    assert.equal(p.asked.length, 2, 'the provider was asked a second time');
    const es = await assertPath(rt, 'a-1', ['allowed', 'escalated', 'approved', 'allowed']);
    assert.equal(es[1].body.reason, 'abstained', show(es));
    assert.equal(es[2].body.by, PERSON.keyId, 'the approval names the approver\'s key id');
    assert.equal(await phaseOf(rt, 'a-1'), 'Answered');
    const ds = await decisionsOf(rt, 'a-1');
    assert.equal(ds.length, 2, 'one decision event per call');
    assertAbstainedRecord(ds[0].body, 'the first call');
    assert.equal(ds[1].body.answer, 'Status');
    const routed = (await rt.chain('a-1')).find((e) => e.kind === 'step' && e.body.action === 'Routed');
    assert.equal(routed?.body.decision, ds[1].hash, 'the completion links the answered call\'s decision event (PD2-A1)');
    assert.deepEqual(await rt.verifyProvenance('a-1'), []);
  } finally { await rt.close(); }
});

test('S593, PT9.2, S592: an abstention not approved before its timeout is denied escalation-timeout, carrying its history, and delivers the abstained completion, not the failed one', { timeout: 300_000 }, async () => {
  const { rt, clock } = await deskRuntime();
  try {
    const p = inTurn(ABSTAIN);
    rt.provide('route', { provider: p.provider, model: 'jev-latest' });
    await ask(rt, clock, 't-1');
    clock.advance(TIMEOUT_MS + 60_000);
    await ticks(rt, clock);
    const es = await assertPath(rt, 't-1', ['allowed', 'escalated', 'denied']);
    assert.equal(es[1].body.reason, 'abstained', show(es));
    assert.equal(es[2].body.reason, 'escalation-timeout', show(es));
    const actions = await actionsOf(rt, 't-1');
    assert.ok(actions.includes('RouteAbstained'), `the abstained completion: ${actions}`);
    // PS4.4a (amendment 1): the runtime delivers the constant the outcome is written with.
    const step = (await rt.chain('t-1')).find((e) => e.kind === 'step' && e.body.action === 'RouteAbstained');
    const data = typeof step.body.data === 'string' ? await rt.store.body(step.body.data) : step.body.data;
    assert.deepEqual(data, { code: 2 }, 'the abstained completion carries code 2');
    assert.ok(!actions.includes('RouteFailed'), `not the failed one: ${actions}`);
    assert.equal(await phaseOf(rt, 't-1'), 'Abstained');
    assert.equal(p.asked.length, 1, 'never asked again');
    assert.deepEqual(await rt.verifyProvenance('t-1'), []);
  } finally { await rt.close(); }
});

test('S593, PT9.7 rule 6: at the bound (two returns to the gate) a third abstention is not escalated: the intent settles and the abstained completion is delivered with the call\'s decision event', { timeout: 300_000 }, async () => {
  const { rt, clock } = await deskRuntime();
  try {
    const p = inTurn(ABSTAIN);
    rt.provide('route', { provider: p.provider, model: 'jev-latest' });
    await ask(rt, clock, 'b-1');
    await approveAs(rt, await intentOf(rt, 'b-1'));
    await ticks(rt, clock);
    await approveAs(rt, await intentOf(rt, 'b-1'));
    await ticks(rt, clock);
    assert.equal(p.asked.length, 3, 'asked three times');
    const es = await assertPath(rt, 'b-1', ['allowed', 'escalated', 'approved', 'allowed', 'escalated', 'approved', 'allowed']);
    assert.deepEqual(es.filter((e) => e.body.outcome === 'escalated').map((e) => e.body.reason), ['abstained', 'abstained'], show(es));
    assert.equal(await phaseOf(rt, 'b-1'), 'Abstained');
    const ds = await decisionsOf(rt, 'b-1');
    assert.equal(ds.length, 3, 'one decision event per call');
    for (const d of ds) assertAbstainedRecord(d.body, 'b-1');
    const done = (await rt.chain('b-1')).find((e) => e.kind === 'step' && e.body.action === 'RouteAbstained');
    assert.equal(done?.body.decision, ds[2].hash, 'the completion links the third call\'s decision event (K10)');
    const st = await rt.worker.intentState(await routeRow(rt, 'b-1'));
    assert.equal(st?.intent, 'Done', JSON.stringify(st));
    const obs = (await rt.chain('b-1')).filter((e) => e.kind === 'observation' && e.body.outcome === 'abstained');
    assert.equal(obs.length, 3, 'each abstention observed');
    assert.deepEqual(await rt.verifyProvenance('b-1'), []);
  } finally { await rt.close(); }
});

test('S593, K10: the abstained completion is a decision completion: an outside dispatch of it is refused before any step, with an audit row', { timeout: 300_000 }, async () => {
  const { rt } = await deskRuntime();
  try {
    await rt.create('s593desk.Ticket', { id: 'k-1' });
    await rt.dispatch('k-1', 'Received', TEXT);
    const before = (await rt.getJournal('k-1')).length;
    await assert.rejects(rt.dispatch('k-1', 'RouteAbstained', { code: 2 }, { actionId: 'outside-abstained' }), (e) => e instanceof RefusedDispatch && e.rule === 'K10');
    assert.equal((await rt.getJournal('k-1')).length, before);
    assert.ok((await rt.audit('k-1')).some((r) => r.rule === 'K10' && r.action === 'RouteAbstained'));
  } finally { await rt.close(); }
});

// Guard (amendment 1): a decision that does not write `abstained` keeps v1.7's path exactly, so this passes on today's
// tree and must keep passing after the code. The abstention gives no answer in the decision's type: the call fails and
// ends `exhausted`, wired to the failed action (PD1.7); nothing escalates; no decision event is written, as v1.7 writes
// none on that path; and the model's words are nowhere in the ledger.
test('S593 guard, PS4.4a (amendment 1): a decision that does not write abstained ends an abstention as v1.7 ends a call with no answer: exhausted, wired to failed, no escalation, no decision event', { timeout: 300_000 }, async () => {
  const a = await admitted('s593-router', [ROUTER]);
  const { rt, clock } = await loaded(a, { gate: { escalationTimeoutMs: TIMEOUT_MS } });
  try {
    const p = inTurn(ABSTAIN);
    rt.provide('route', { provider: p.provider, model: 'jev-latest' });
    await ask(rt, clock, 'r-1', 'support.Ticket');
    assert.equal(p.asked.length, 1, 'asked once');
    const es = await gateEvents(rt, 'r-1');
    assert.deepEqual(es.filter((e) => e.body.intent === es[0]?.body.intent).map((e) => e.body.outcome), ['allowed'], `one allow and no escalation: ${show(es)}`);
    assert.equal((await rt.getState('r-1')).state.status, 'NeedsHuman');
    const done = (await rt.getJournal('r-1')).find((r) => r.action === 'RouteFailed');
    assert.ok(done, 'RouteFailed ran');
    assert.match(done.action_id, /:exhausted$/, `the call ends exhausted, wired to the failed action: ${done.action_id}`);
    assert.deepEqual((await decisionsOf(rt, 'r-1')).map((e) => e.body), [], 'no decision event, as v1.7 writes none on this path');
    assert.ok(!(await rt.chain('r-1')).some((e) => e.kind === 'observation' && e.body.outcome === 'abstained'), 'no abstained observation');
    assert.ok(!ledgerText(rt).includes(REASON), 'the reason is in no ledger event');
  } finally { await rt.close(); }
});

test('S593, PT9.2: load refuses a manifest whose onAbstain names an action the machine does not export', { timeout: 300_000 }, async () => {
  // Signed by the admission key over the forged manifest, so only the hook's check can refuse it.
  const b = await admitted('s593-load', [ROUTER]);
  const m = b.cert.subject.machines.find((x) => x.id === 'support.Ticket');
  const f = join(b.dir, m.dir, 'effects.manifest.json');
  const man = JSON.parse(readFileSync(f, 'utf8'));
  man.effects['decision.route'].onAbstain = { action: 'Nowhere' };
  writeFileSync(f, JSON.stringify(man));
  const cert = JSON.parse(readFileSync(b.certificate, 'utf8'));
  cert.artefacts[`${m.dir}/effects.manifest.json`] = sha256OfBytes(readFileSync(f));
  cert.digest = certificateDigest(cert);
  cert.signatures = [signDigest(cert.digest, b.key.id, readFileSync(b.key.file, 'utf8'))];
  writeFileSync(b.certificate, JSON.stringify(cert));
  let rt;
  try {
    await assert.rejects((async () => { rt = await load(b.build, { certificate: b.certificate, trust: b.trust }); })(), (e) => e instanceof LoadError && /onAbstain/.test(e.message) && /Nowhere/.test(e.message));
  } finally { if (rt) await rt.close(); }
});

// ── Worker conformance at bound 1 (PT9.7, PL2401) ───────────────────────────────────────────────────────────

test('S593, PT9.7: the worker conforms on abstentions: every decision intent replays through OutboxIntent, and the three Abstain edges of bound 1 are taken', { timeout: 300_000 }, async () => {
  const { rt, clock } = await deskRuntime();
  try {
    rt.provide('route', { provider: inTurn(ABSTAIN, STATUS).provider, model: 'jev-latest' });
    await ask(rt, clock, 'c-approved');
    await approveAs(rt, await intentOf(rt, 'c-approved'));
    await ticks(rt, clock);
    rt.provide('route', { provider: inTurn(ABSTAIN).provider, model: 'jev-latest' });
    await ask(rt, clock, 'c-bound');
    for (let k = 0; k < 2; k++) { await approveAs(rt, await intentOf(rt, 'c-bound')); await ticks(rt, clock); }
    await ask(rt, clock, 'c-timeout');
    clock.advance(TIMEOUT_MS + 60_000);
    await ticks(rt, clock);
    const c = await workerConformance(rt, WORKER_SOURCE);
    assert.deepEqual(c.diagnostics.map((d) => d.message), []);
    const ref = checkMachine(parse(modelSource(1)).module, 'OutboxIntent');
    const key = (s) => canonicalize(flatten(s, ref.model));
    const want = ref.graph.edges.filter((e) => e.label.action === 'Abstain' && e.label.verdict.kind === 'accepted').map((e) => `${key(ref.graph.states[e.from])} -Abstain->`);
    assert.equal(want.length, 3, 'bound 1: Abstain from Running with rechecks 0, 1 and 2');
    const taken = new Set(c.edges);
    assert.deepEqual(want.filter((e) => !taken.has(e)), [], 'every Abstain edge of bound 1 taken');
  } finally { await rt.close(); }
});

// ── Budget (PS18.4a) ────────────────────────────────────────────────────────────────────────────────────────

const RESERVATION = 1800;
const budgetStates = async (rt, instance) => {
  const out = [];
  for (const e of await rt.chain(instance)) if (e.kind === 'step' && e.body.stepKind === 'accepted') out.push({ action: e.body.action, post: await rt.store.body(e.body.post) });
  return out;
};
const held = (rt) => rt.store.db.prepare("SELECT COUNT(*) AS n FROM poly_reservation WHERE status = 'held'").get().n;
const poly = (...args) => {
  const r = spawnSync(process.execPath, [...ACCEPT_TEST_ANCHORS, CLI, ...args], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { exit: r.status, stdout: r.stdout, out: `${r.stdout}${r.stderr}` };
};

test('S593, PS18.4a: an abstained call under a budget is over, so its cost is settled before the approval; the approved re-proposal reserves again; poly cost counts both calls', { timeout: 300_000 }, async () => {
  const key = makeKey('s593-writer');
  const dir = project('s593-writer', [WRITER], key, 'test-s593');
  cpSync(join(ROOT, 'test', 'fixtures', 'decision-budget', 'prices'), join(dir, 'src', 'prices'), { recursive: true });
  let admittedWriter;
  try { admittedWriter = await admit(dir); } catch (e) { assert.fail(`S593: the writer with abstained is admitted: ${String(e.message).slice(0, 2000)}`); }
  const db = join(dir, 'run.db');
  for (const f of [db, `${db}-wal`, `${db}-shm`, `${db}.lock.db`]) rmSync(f, { force: true });
  let t = Date.UTC(2026, 9, 7, 12);
  const rt = await load(join(dir, '.poly', 'build'), { certificate: admittedWriter.certificatePath, trust: { [key.id]: key.publicKey }, store: { sqlite: db }, now: () => t, gate: { escalationTimeoutMs: TIMEOUT_MS } });
  const month = `budget:monthly:month:${new Date(t).toISOString().slice(0, 7)}`;
  const tick = async () => { for (let k = 0; k < 4; k++) { t += 1_000; await rt.worker.tick(); } };
  try {
    // The abstention carries no usage, so its call is charged its whole reservation (S361).
    const p = inTurn({ match: { decision: 'draft' }, abstain: REASON }, { match: { decision: 'draft' }, answer: 'Warm', distribution: [['Warm', 0.9], ['Other', 0.1]], usage: { input: 2000, output: 4000 } });
    rt.provide('draft', { provider: p.provider, model: 'flash-2026-09' });
    await rt.create('writer.Draft', { id: 'w-1' });
    await rt.dispatch('w-1', 'Requested', { text: 'draft a reply' });
    await tick();
    const first = (await decisionsOf(rt, 'w-1')).map((e) => e.body);
    assert.equal(first.length, 1, 'the abstained call is recorded');
    assertAbstainedRecord(first[0], 'w-1');
    assert.deepEqual([first[0].cost, first[0].reservation], [{ units: RESERVATION, unit: 'micro-usd' }, RESERVATION], JSON.stringify(first[0]));
    // Settled at the escalation, never released, and nothing held while a person decides.
    let seen = await budgetStates(rt, month);
    assert.deepEqual(seen.filter((s) => ['Reserve', 'Settle', 'Release'].includes(s.action)).map((s) => s.action), ['Reserve', 'Settle']);
    assert.deepEqual([seen.at(-1).post.spent, seen.at(-1).post.reserved], [RESERVATION, 0]);
    assert.equal(held(rt), 0);
    await approveAs(rt, (await rt.outbox('w-1')).find((r) => r.kind === 'decision.draft').intent_id);
    await tick();
    assert.equal(p.asked.length, 2, 'asked again after the approval');
    assert.equal((await rt.getState('w-1')).state.status, 'Written');
    seen = await budgetStates(rt, month);
    assert.deepEqual(seen.filter((s) => ['Reserve', 'Settle', 'Release'].includes(s.action)).map((s) => s.action), ['Reserve', 'Settle', 'Reserve', 'Settle']);
    assert.deepEqual([seen.at(-1).post.spent, seen.at(-1).post.reserved], [2 * RESERVATION, 0]);
    assert.equal(held(rt), 0);
  } finally { await rt.close(); }
  const r = poly('cost', '--db', db, '--json');
  assert.equal(r.exit, 0, r.out);
  const report = JSON.parse(r.stdout);
  assert.equal(report.calls, 2, 'poly cost counts the abstained call');
  assert.deepEqual(report.total, { usd: 2 * RESERVATION });
});

// ── The report (PT34.4) ─────────────────────────────────────────────────────────────────────────────────────

test('S593, PT34.4 (amendment 1): poly report risks counts abstained under the runtime once per call: three calls escalated by their abstentions, one of them twice; the timeout of one is the runtime\'s refusal escalation-timeout; an approved call\'s allow is not in its scope', { timeout: 300_000 }, async () => {
  const a = await desk();
  if (a.error) assert.fail(`S593: a decision that writes abstained is admitted: ${String(a.error.message).slice(0, 2000)}`);
  const signer = makeKey('s593-desk-ledger');
  const db = join(a.dir, 'report.db');
  for (const f of [db, `${db}-wal`, `${db}-shm`, `${db}.lock.db`]) rmSync(f, { force: true });
  let t = 1_790_000_000_000;
  const clock = { now: () => t, advance: (ms) => { t += ms; } };
  const rt = await load(a.build, {
    certificate: a.certificate, trust: a.trust, now: clock.now, store: { sqlite: db },
    ledger: { keyId: signer.id, privateKeyPem: readFileSync(signer.file, 'utf8') }, gate: { escalationTimeoutMs: TIMEOUT_MS },
  });
  try {
    rt.provide('route', { provider: inTurn(STATUS).provider, model: 'jev-latest' });
    await ask(rt, clock, 'p-direct');
    rt.provide('route', { provider: inTurn(ABSTAIN, STATUS).provider, model: 'jev-latest' });
    await ask(rt, clock, 'p-approved');
    await approveAs(rt, await intentOf(rt, 'p-approved'));
    await ticks(rt, clock);
    // Abstains twice, approved in between, then answers: one call, so one abstained escalation (amendment 1).
    rt.provide('route', { provider: inTurn(ABSTAIN, ABSTAIN, STATUS).provider, model: 'jev-latest' });
    await ask(rt, clock, 'p-twice');
    for (let k = 0; k < 2; k++) { await approveAs(rt, await intentOf(rt, 'p-twice')); await ticks(rt, clock); }
    assert.deepEqual((await gateEvents(rt, 'p-twice')).map((e) => e.body.outcome), ['allowed', 'escalated', 'approved', 'allowed', 'escalated', 'approved', 'allowed'], 'the call abstained twice');
    assert.equal(await phaseOf(rt, 'p-twice'), 'Answered');
    rt.provide('route', { provider: inTurn(ABSTAIN).provider, model: 'jev-latest' });
    await ask(rt, clock, 'p-timeout');
    clock.advance(TIMEOUT_MS + 60_000);
    await ticks(rt, clock);
    await rt.signHeads();
    await rt.publishAnchor({ from: 0, to: clock.now() + 1 });
  } finally { await rt.close(); }
  const ledger = join(a.dir, 'ledger.pub.pem');
  const adm = join(a.dir, 'admission.pub.pem');
  writeFileSync(ledger, signer.publicKey);
  writeFileSync(adm, a.key.publicKey);
  const r = poly('report', 'risks', '--db', db, '--build', a.build, '--certificate', a.certificate, '--trust', `${signer.id}=${ledger}`, '--trust', `${a.key.id}=${adm}`, '--format', 'json');
  let j = null;
  try { j = JSON.parse(r.stdout); } catch { /* reported below */ }
  assert.ok(j, `poly report risks --format json printed JSON (exit ${r.exit}): ${r.out.slice(0, 3000)}`);
  const rows = j.runtime ?? [];
  assert.ok(rows.some((x) => x.kind === 'escalated' && x.reason === 'abstained' && x.count === 3), `three calls escalated by their abstentions, p-twice once: ${JSON.stringify(rows)}`);
  assert.ok(rows.some((x) => x.kind === 'refused' && x.reason === 'escalation-timeout' && x.count === 1), `the abstention's timeout is the runtime's: ${JSON.stringify(rows)}`);
  assert.deepEqual(j.risks ?? [], [], 'no item is credited with an abstention');
  // S592: the approved calls (p-approved, p-twice) are never counted in the scope. p-direct counts; p-timeout ends in a
  // denial at its timeout with no approval, so it has no allow in its scope (the owner's ruling of 2026-12-05, PT34.4).
  assert.deepEqual(Object.fromEntries((j.scopes ?? []).map((x) => [x.scope, x.allowed])), { s593desk: 1 }, JSON.stringify(j.scopes));
});
