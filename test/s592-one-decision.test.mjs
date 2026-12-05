// S592 (PT9.2, PT34.4): one decision per call. A call is one intent, and the gate's decision on it one decision whatever
// its path; the journal keeps every gate verdict event, the event that ends a decision of more than one event carries
// `history`, a decision of one event is written as in v1.7, and every count of the gate's work counts decisions, a
// journal written before v1.8 being read by grouping each intent's events in order. Written by a separate writer from
// the amendment (342eb509) alone, before any code (rule 7a).
//
// The store is test/fixtures/s592/desk.mjs's: one admission, one runtime, every path of PT9.2's list on its own run.
// The journals written before v1.8 are the kept stores of docs/examples/risk-report/ and the kept store of v1.5.1
// under test/fixtures/s586/prefix-escalate-once, each read in place and never written (the report writes nothing).
//
// Left open by the amendment, and how this file reads it:
//   - which events are "the gate's events" of a decision: the verdict events of stage `gate` with the outcomes the gate
//     decides (escalated, approved, allowed, denied, rechecked). A `settled` event, also of stage `gate`, follows the
//     allow and is not part of the decision's history;
//   - a history entry's `at` is the `at` of the event it records, compared as a time so a number and an ISO string
//     both match;
//   - a history entry's `reason`: the amendment's example gives `refunds.large-refund-reviewed:escalate`, while the
//     escalated event records `wrong-state:poly/<scope>::<policy>.<item>:escalate`; either is accepted, the entry
//     must end with `<policy>.<item>:escalate`. The entries are checked for the fields the amendment names, not for
//     the absence of others;
//   - whether the events before the end of a decision carry `history`: not asserted, the amendment says only that
//     the ending event does. Whether a rechecked allow carries `history`: not asserted, PT9.2's list of ending events
//     names the approved re-proposal's allow or deny and the denial at the timeout only;
//   - a rechecked intent that ends in a `stale-allow` denial (test/s586-report.test.mjs's stale run): its allows count
//     once, as PT34.4's row says of a rechecked allow, and the denial is also the runtime's refusal. This file's own
//     rechecked run ends in an allow, where both readings agree.
//
// What the amendment keeps as v1.7 had it (a direct allow or deny is one event with no history; an open escalation has
// no ending event; an item's deny of an approved re-proposal is its refusal) is asserted inside a test whose other
// assertions fail before the code. One test passes before the code and is named `guard`: the escalate-once row, which
// PT34.4 keeps "as before", read from a journal written before v1.8. It is a departure from "each new test fails
// first", kept because the amendment states it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { ACCEPT_TEST_ANCHORS, ROOT } from './helpers.mjs';
import { PERSON } from './runtime-helpers.mjs';
import { copyStore, eventsOf } from './fixtures/s586/risk-desk.mjs';
import { RUNS, s592Scenario } from './fixtures/s592/desk.mjs';

const CLI = join(ROOT, 'packages', 'poly-check', 'dist', 'src', 'cli.js');
const KEPT = join(ROOT, 'docs', 'examples', 'risk-report');
const PREFIX = join(ROOT, 'test', 'fixtures', 's586', 'prefix-escalate-once');
const rel = (p) => relative(ROOT, p).split(sep).join('/');

const poly = (...args) => {
  const r = spawnSync(process.execPath, [...ACCEPT_TEST_ANCHORS, CLI, ...args], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { exit: r.status, stdout: r.stdout, out: `${r.stdout}${r.stderr}` };
};
/** `poly report risks --format json` over a store, parsed. */
function reportJson({ db, build, certificates, trust }) {
  const r = poly('report', 'risks', '--db', db, '--build', build, ...certificates.flatMap((c) => ['--certificate', c]), ...Object.entries(trust).flatMap(([id, f]) => ['--trust', `${id}=${f}`]), '--format', 'json');
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* reported below */ }
  assert.ok(json, `poly report risks --format json printed JSON (exit ${r.exit}): ${r.out.slice(0, 3000)}`);
  return json;
}
const bare = (id) => String(id).replace(/^(risk|control):/, '');
const itemOf = (j, risk, item) => (j.risks ?? []).find((r) => bare(r.id) === risk)?.items.find((i) => i.id === item);
const scopes = (j) => Object.fromEntries((j.scopes ?? []).map((x) => [x.scope, x.allowed]));

// The gate's decision events (see the readings above): every gate verdict but a settle.
const DECIDED = new Set(['escalated', 'approved', 'allowed', 'denied', 'rechecked']);
const decisionEvents = (db, run) => eventsOf(db, 'verdict').filter((e) => e.run === run && e.body?.stage === 'gate' && DECIDED.has(e.body.outcome));
const show = (es) => JSON.stringify(es.map((e) => [e.body.outcome, e.body.reason ?? null, e.body.by ?? null, e.at, e.body.history ?? null]));

/** The history an ending event must carry: one entry per earlier event, in order, with the fields PT9.2 names. */
function assertHistory(ending, earlier) {
  const h = ending.body.history;
  assert.ok(Array.isArray(h), `the ending event carries history: ${JSON.stringify(ending.body)}`);
  assert.equal(h.length, earlier.length, `one entry per earlier event: ${JSON.stringify(h)}`);
  earlier.forEach((e, i) => {
    const x = h[i];
    assert.equal(x.outcome, e.body.outcome, `entry ${i} is the ${e.body.outcome} event: ${JSON.stringify(h)}`);
    assert.ok(x.at != null && new Date(x.at).getTime() === new Date(e.at).getTime(), `entry ${i}'s at is its event's at (${e.at}): ${JSON.stringify(x)}`);
    if (e.body.outcome === 'escalated' || e.body.outcome === 'denied') {
      assert.equal(typeof x.reason, 'string', `entry ${i} carries its reason: ${JSON.stringify(x)}`);
      assert.ok(String(e.body.reason).endsWith(x.reason), `entry ${i}'s reason is its event's (${e.body.reason}): ${JSON.stringify(x)}`);
    }
    if (e.body.outcome === 'approved') assert.equal(x.by, PERSON.keyId, `entry ${i} names the approver's key id: ${JSON.stringify(x)}`);
  });
}

let built;
const desk = () => (built ??= s592Scenario());

// ── The journal (PT9.2) ─────────────────────────────────────────────────────────────────────────────────

test('S592: an approved call is one decision: escalated, approved and allowed in order under one intent, the allow carrying the escalation and the approval as history; a direct allow and a direct deny are one event with no history, as in v1.7 (PT9.2)', { timeout: 600_000 }, async () => {
  const s = await desk();
  // A decision of one event carries no history, so its event is the one v1.7 wrote.
  for (const [run, outcome] of [[RUNS.noteDirect, 'allowed'], [RUNS.wireDirect, 'denied']]) {
    const es = decisionEvents(s.db, run);
    assert.deepEqual(es.map((e) => e.body.outcome), [outcome], `${run}: one gate event: ${show(es)}`);
    assert.ok(!Object.hasOwn(es[0].body, 'history'), `${run}: no history: ${show(es)}`);
  }
  // The approved call: three events in order, each naming the call's intent; the allow ends it and carries history.
  const es = decisionEvents(s.db, RUNS.approved);
  assert.deepEqual(es.map((e) => e.body.outcome), ['escalated', 'approved', 'allowed'], show(es));
  assert.equal(new Set(es.map((e) => e.body.intent)).size, 1, `one intent: ${show(es)}`);
  assert.ok(es[0].body.intent, 'each event carries the intent');
  assert.match(String(es[0].body.reason), /s592-desk\.refund-reviewed:escalate$/, show(es));
  assertHistory(es[2], es.slice(0, 2));
  assert.match(es[2].body.history[0].reason, /s592-desk\.refund-reviewed:escalate$/, 'the escalation names the item that sent it');
});

test('S592: an approved call denied on its re-proposal by an item is one decision, and the denial carries the escalation and the approval as history (PT9.2)', { timeout: 600_000 }, async () => {
  const s = await desk();
  const es = decisionEvents(s.db, RUNS.approvedDenied);
  assert.deepEqual(es.map((e) => e.body.outcome), ['escalated', 'approved', 'denied'], show(es));
  assert.equal(new Set(es.map((e) => e.body.intent)).size, 1, `one intent: ${show(es)}`);
  assert.match(String(es[2].body.reason), /s592-desk\.no-refund-while-frozen$/, `denied by the item: ${show(es)}`);
  assertHistory(es[2], es.slice(0, 2));
});

test('S592: an escalation that times out is one decision, and the denial at the timeout carries the escalation as history; an escalation still open has written no ending event (PT9.2)', { timeout: 600_000 }, async () => {
  const s = await desk();
  const es = decisionEvents(s.db, RUNS.timedOut);
  assert.deepEqual(es.map((e) => [e.body.outcome, e.body.reason]), [['escalated', es[0].body.reason], ['denied', 'escalation-timeout']], show(es));
  assert.equal(new Set(es.map((e) => e.body.intent)).size, 1, `one intent: ${show(es)}`);
  assertHistory(es[1], es.slice(0, 1));
  const open = decisionEvents(s.db, RUNS.open);
  assert.deepEqual(open.map((e) => e.body.outcome), ['escalated'], `still open, no ending event: ${show(open)}`);
});

// ── The report (PT34.4) ─────────────────────────────────────────────────────────────────────────────────

test('S592: poly report risks counts each call once: an approved call under its item, escalated and approved, and not again in its scope; a rechecked allow once; a deny of an approved re-proposal as the item\'s refusal (PT34.4)', { timeout: 600_000 }, async () => {
  const s = await desk();
  // What the journal holds: four allowed events (the direct note, the rechecked note twice, the approved refund),
  // which a count of events would give the scope. A count of decisions gives two: the two notes.
  const allowedEvents = eventsOf(s.db, 'verdict').filter((e) => e.body?.stage === 'gate' && e.body.outcome === 'allowed');
  assert.deepEqual(allowedEvents.map((e) => e.run).sort(), [RUNS.approved, RUNS.noteDirect, RUNS.noteRechecked, RUNS.noteRechecked].sort(), show(allowedEvents));
  const j = reportJson({ db: s.db, build: s.build, certificates: [s.certificate], trust: { [s.trust.ledger.id]: s.trust.ledger.file, [s.trust.admission.id]: s.trust.admission.file } });
  // The item that sent four refunds to a person: two approved (one then allowed, one then denied), one timed out, one open.
  assert.deepEqual(itemOf(j, 'mit:7.3', 's592-desk.refund-reviewed')?.counts, { refused: 0, escalated: 4, approved: 2, timedOut: 1, open: 1, onUnknown: 0 }, JSON.stringify(j.risks));
  // A deny of an approved re-proposal by an item is that item's refusal.
  assert.equal(itemOf(j, 'mit:4.3', 's592-desk.no-refund-while-frozen')?.counts.refused, 1, JSON.stringify(j.risks));
  assert.equal(itemOf(j, 'mit:2.1', 's592-desk.no-wire')?.counts.refused, 1, JSON.stringify(j.risks));
  // Allows per decision: the direct note and the rechecked note, once each; the approved refund is not counted again.
  assert.deepEqual(scopes(j), { s592desk: 2 }, `allowed per decision, not per event: ${JSON.stringify(j.scopes)}`);
  for (const r of j.risks) for (const i of r.items) assert.ok(!Object.hasOwn(i.counts ?? {}, 'allowed'), `no allow is counted for ${i.id}`);
});

// ── Journals written before v1.8 (PT9.2, PT34.4) ────────────────────────────────────────────────────────

/** A kept folder's paths: the one store, every certificate, the build and the trust file's keys. */
function keptFolder(dir) {
  const files = readdirSync(dir);
  const trust = JSON.parse(readFileSync(join(dir, files.find((f) => /trust.*\.json$/.test(f))), 'utf8'));
  return {
    db: rel(join(dir, 'store.db')), build: rel(join(dir, 'build')),
    certificates: files.filter((f) => /certificate.*\.json$/.test(f)).sort().map((f) => rel(join(dir, f))),
    trust: Object.fromEntries(Object.entries(trust).map(([id, f]) => [id, rel(join(dir, String(f).replace(/^file:/, '')))])),
  };
}

/**
 * The allows of a store counted per decision, by scope: the gate events grouped by intent, in order, and an intent
 * counted once when it has an allow and no approval (an approved one is counted under its item). This file's reading
 * of PT34.4, computed from the ledger so the kept numbers below are seen to follow from it.
 */
function allowsPerDecision(db) {
  const byIntent = new Map();
  for (const e of eventsOf(db, 'verdict')) {
    if (e.body?.stage !== 'gate' || !e.body.intent || String(e.run).startsWith('runtime:')) continue;
    const k = `${e.run}|${e.body.intent}`;
    if (!byIntent.has(k)) byIntent.set(k, []);
    byIntent.get(k).push(e.body);
  }
  const out = {};
  for (const bodies of byIntent.values()) {
    const allow = bodies.find((b) => b.outcome === 'allowed');
    if (!allow || bodies.some((b) => b.outcome === 'approved')) continue;
    const scope = String(allow.session ?? '').replace(/^scope:/, '');
    out[scope] = (out[scope] ?? 0) + 1;
  }
  return out;
}

// The kept stores and the counts the amendment gives them. Each kept report counted an approved call twice: under its
// item and again as an allow in its scope. The item counts are unchanged.
const KEPT_COUNTS = {
  concierge: { scopes: { concierge: 23, 'concierge.staff': 5, 'concierge.support': 9, 'concierge.triage': 4 }, item: ['mit:7.3', 'refunds.large-refund-reviewed', { escalated: 1, approved: 1 }] },
  'airline-desk': { scopes: { airline_desk: 3 }, item: ['mit:7.3', 'airline.large-certificate-reviewed', { escalated: 4, approved: 2, timedOut: 1, open: 1 }] },
  'pii-guard': { scopes: { pii: 20 }, untagged: ['outbound.new-recipient-approved', { escalated: 3, approved: 1, timedOut: 1, open: 1 }] },
};

for (const [example, want] of Object.entries(KEPT_COUNTS)) {
  test(`S592: a journal written before v1.8 is read by grouping each intent's events: the kept store of ${example} counts each approved call under its item only (PT9.2, PT34.4)`, { timeout: 300_000 }, () => {
    const k = keptFolder(join(KEPT, example));
    const db = join(ROOT, k.db);
    // Written before v1.8: no gate event carries history.
    assert.ok(!eventsOf(db, 'verdict').some((e) => Object.hasOwn(e.body ?? {}, 'history')), `${example}: a journal with no history`);
    assert.deepEqual(allowsPerDecision(db), want.scopes, `${example}: the store grouped by intent gives the counts below`);
    const j = reportJson(k);
    assert.deepEqual(scopes(j), want.scopes, `${example}: allowed per decision: ${JSON.stringify(j.scopes)}`);
    if (want.item) {
      const [risk, id, counts] = want.item;
      const got = itemOf(j, risk, id)?.counts ?? {};
      assert.deepEqual(Object.fromEntries(Object.keys(counts).map((c) => [c, got[c]])), counts, `${example}: ${id} unchanged: ${JSON.stringify(got)}`);
    }
    if (want.untagged) {
      const [id, counts] = want.untagged;
      const got = (j.untagged ?? []).find((x) => x.id === id)?.counts ?? {};
      assert.deepEqual(Object.fromEntries(Object.keys(counts).map((c) => [c, got[c]])), counts, `${example}: ${id} unchanged: ${JSON.stringify(j.untagged)}`);
    }
  });
}

// Guard (passes before the code; the amendment keeps this row "as before"): the v1.5.1 store's escalate-once call,
// escalated by an item (untagged in that store), approved and denied escalate-once at its re-proposal, is the item's
// escalation and approval and the runtime's escalation, never a refusal. The store's one allow is another intent's.
test('S592 guard: in a journal written before v1.8, an escalate-once denial of an approved call stays the runtime\'s (PT34.4)', { timeout: 300_000 }, () => {
  // The kept store is copied out first, as test/s586-report.test.mjs does, so the test never writes into the fixture.
  const dir = join(ROOT, '.poly', 'test-s592', 'prefix');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const k = { ...keptFolder(PREFIX), db: rel(copyStore(join(PREFIX, 'store.db'), join(dir, 'store.db'))) };
  const j = reportJson(k);
  const item = (j.untagged ?? []).find((x) => x.id === 'review-answers.person-reviews');
  assert.ok(item, JSON.stringify(j.untagged));
  assert.deepEqual([item.counts.refused, item.counts.escalated, item.counts.approved], [0, 1, 1], JSON.stringify(item.counts));
  assert.ok((j.runtime ?? []).some((x) => x.kind === 'escalated' && x.endedBy === 'escalate-once' && x.count === 1), JSON.stringify(j.runtime));
  assert.ok(!(j.runtime ?? []).some((x) => x.kind === 'refused' && x.reason === 'escalate-once'), 'never a refusal');
  assert.deepEqual(scopes(j), allowsPerDecision(join(ROOT, k.db)), `the allows are the other intents': ${JSON.stringify(j.scopes)}`);
  assert.deepEqual(scopes(j), { concierge_memory: 1 }, JSON.stringify(j.scopes));
});
