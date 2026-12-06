// S592 (PT9.2, PT34.4): one decision per call. A call is one intent, and the gate's decision on it one decision whatever
// its path; the journal keeps every gate verdict event, every gate event of a call after its first carries `history`
// (the call's earlier decision events in order), a decision of one event is written as in v1.7, and every count of the
// gate's work counts decisions, a journal written before v1.8 being read by grouping each intent's events in order.
// Written by a separate writer from the amendment (342eb509) and its amendment 1 (b64e22f0) alone, before any code
// (rule 7a).
//
// The store is test/fixtures/s592/desk.mjs's: one admission, one runtime, each path on its own run (a direct allow, a
// direct deny, an allow rechecked and allowed again, an allow rechecked until it is denied stale-allow, an approved
// allow, an approved call denied by an item, a timeout, an escalation left open). The journals written before v1.8
// are the kept stores of docs/examples/risk-report/, read in place, and a copy of the kept store of v1.5.1 under
// test/fixtures/s586/prefix-escalate-once; the report writes nothing to any of them.
//
// What amendment 1 states and this file asserts exactly: the decision events are the gate verdict events whose outcome
// is escalated, approved, allowed, rechecked or denied; a `settled` event is in no history and carries none; each entry
// is `{ outcome, at }`, `at` being its event's `at` as the ledger records it, with `reason` as its event records it for
// an escalation, a recheck or a denial, and `by` for an approval. Entries are compared whole, as the amendment gives
// their fields.
//
// Left open, and how this file reads it:
//   - "every gate event of a call after its first carries history" is read as: the first carries none. A decision of
//     one event carries none by the text; the first event of a longer one was written when it was the only one;
//   - a call that is rechecked and then denied `stale-allow` (no person approved it): ruled by the owner on 2026-12-05
//     (126b9f9d, PT34.4), not read: a call is counted by its final outcome, so it has no allow in its scope, whatever
//     allows it took on the way, and its denial is the runtime's refusal;
//   - the `escalate-once` denial's history (stated by amendment 1) is not asserted: the only store that reaches it is
//     finding 34's concierge run, heavier than this file's desk.
//
// What the amendment keeps as v1.7 had it (a direct allow or deny is one event with no history; an open escalation has
// no later event; an item's deny of an approved re-proposal is its refusal) is asserted inside a test whose other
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

// The decision events of amendment 1: the gate verdicts with these outcomes. A `settled` event is not one.
const DECIDED = new Set(['escalated', 'approved', 'allowed', 'denied', 'rechecked']);
const decisionEvents = (db, run) => eventsOf(db, 'verdict').filter((e) => e.run === run && e.body?.stage === 'gate' && DECIDED.has(e.body.outcome));
const show = (es) => JSON.stringify(es.map((e) => [e.body.outcome, e.body.reason ?? null, e.body.by ?? null, e.at, e.body.history ?? null]));

/** A history entry as amendment 1 gives it: outcome and at, reason for an escalation, a recheck or a denial, by for an approval. */
const entry = (e) => ({
  outcome: e.body.outcome, at: e.at,
  ...(['escalated', 'rechecked', 'denied'].includes(e.body.outcome) ? { reason: e.body.reason } : {}),
  ...(e.body.outcome === 'approved' ? { by: e.body.by } : {}),
});

/**
 * A call's path (PT9.2): its decision events have these outcomes in order and one intent; the first carries no history,
 * and each later one carries the call's earlier decision events in order.
 */
function assertPath(db, run, outcomes) {
  const es = decisionEvents(db, run);
  assert.deepEqual(es.map((e) => e.body.outcome), outcomes, `${run}: ${show(es)}`);
  assert.ok(es[0].body.intent, `${run}: each event carries the intent`);
  assert.equal(new Set(es.map((e) => e.body.intent)).size, 1, `${run}: one intent: ${show(es)}`);
  assert.ok(!Object.hasOwn(es[0].body, 'history'), `${run}: the first event carries no history: ${show(es)}`);
  for (let i = 1; i < es.length; i++) {
    assert.deepEqual(es[i].body.history, es.slice(0, i).map(entry), `${run}: event ${i} (${es[i].body.outcome}) carries the call's earlier decision events: ${show(es)}`);
  }
  return es;
}

let built;
const desk = () => (built ??= s592Scenario());

// ── The journal (PT9.2) ─────────────────────────────────────────────────────────────────────────────────

test('S592: an approved call is one decision: escalated, approved and allowed under one intent, each event after the first carrying the earlier ones as history; a direct allow and a direct deny are one event with no history, as in v1.7; a settle is in no history and carries none (PT9.2)', { timeout: 600_000 }, async () => {
  const s = await desk();
  // A decision of one event carries no history, so its event is the one v1.7 wrote.
  for (const [run, outcome] of [[RUNS.noteDirect, 'allowed'], [RUNS.wireDirect, 'denied']]) {
    const es = decisionEvents(s.db, run);
    assert.deepEqual(es.map((e) => e.body.outcome), [outcome], `${run}: one gate event: ${show(es)}`);
    assert.ok(!Object.hasOwn(es[0].body, 'history'), `${run}: no history: ${show(es)}`);
  }
  // A settle records the effect's settle, not a decision: it carries no history (and assertPath's whole-entry
  // comparison keeps it out of every history).
  const settles = eventsOf(s.db, 'verdict').filter((e) => e.body?.stage === 'gate' && e.body.outcome === 'settled');
  assert.ok(settles.some((e) => e.run === RUNS.approved), 'the approved refund settled');
  assert.ok(settles.every((e) => !Object.hasOwn(e.body, 'history')), `no settle carries history: ${show(settles)}`);
  // The approved call: the approval carries the escalation, the allow the escalation and the approval.
  const es = assertPath(s.db, RUNS.approved, ['escalated', 'approved', 'allowed']);
  assert.match(String(es[0].body.reason), /s592-desk\.refund-reviewed:escalate$/, show(es));
  assert.equal(es[2].body.history[1].by, PERSON.keyId, 'the approval names the approver\'s key id');
});

test('S592: an approved call denied on its re-proposal by an item is one decision, and the denial carries the escalation and the approval as history (PT9.2)', { timeout: 600_000 }, async () => {
  const s = await desk();
  const es = assertPath(s.db, RUNS.approvedDenied, ['escalated', 'approved', 'denied']);
  assert.match(String(es[2].body.reason), /s592-desk\.no-refund-while-frozen$/, `denied by the item: ${show(es)}`);
});

test('S592: an escalation that times out is one decision, and the denial at the timeout carries the escalation as history; an escalation still open has written no later event (PT9.2)', { timeout: 600_000 }, async () => {
  const s = await desk();
  const es = assertPath(s.db, RUNS.timedOut, ['escalated', 'denied']);
  assert.equal(es[1].body.reason, 'escalation-timeout', show(es));
  const open = decisionEvents(s.db, RUNS.open);
  assert.deepEqual(open.map((e) => e.body.outcome), ['escalated'], `still open, no later event: ${show(open)}`);
  assert.ok(!Object.hasOwn(open[0].body, 'history'), show(open));
});

test('S592 amendment 1: a rechecked call is one decision: the recheck and the second allow carry the earlier events, and a stale-allow denial after two rechecks carries the whole path (PT9.2, S147)', { timeout: 600_000 }, async () => {
  const s = await desk();
  const once = assertPath(s.db, RUNS.noteRechecked, ['allowed', 'rechecked', 'allowed']);
  assert.equal(once[1].body.reason, 'stale-allow', show(once));
  const stale = assertPath(s.db, RUNS.noteStale, ['allowed', 'rechecked', 'allowed', 'rechecked', 'allowed', 'denied']);
  assert.equal(stale[5].body.reason, 'stale-allow', show(stale));
});

// ── The report (PT34.4) ─────────────────────────────────────────────────────────────────────────────────

test('S592: poly report risks counts each call once: an approved call under its item, escalated and approved, and not again in its scope; a rechecked allow once; a deny of an approved re-proposal as the item\'s refusal (PT34.4)', { timeout: 600_000 }, async () => {
  const s = await desk();
  // What the journal holds: seven allowed events (the direct note, the rechecked note twice, the stale note three
  // times, the approved refund), which a count of events would give the scope. A count of decisions by their final
  // outcome gives two: the direct note and the rechecked note, each once. The stale note ends in a denial, so it has no
  // allow in its scope (the owner's ruling of 2026-12-05, PT34.4).
  const allowedEvents = eventsOf(s.db, 'verdict').filter((e) => e.body?.stage === 'gate' && e.body.outcome === 'allowed');
  assert.deepEqual(allowedEvents.map((e) => e.run).sort(), [RUNS.approved, RUNS.noteDirect, RUNS.noteRechecked, RUNS.noteRechecked, RUNS.noteStale, RUNS.noteStale, RUNS.noteStale].sort(), show(allowedEvents));
  const j = reportJson({ db: s.db, build: s.build, certificates: [s.certificate], trust: { [s.trust.ledger.id]: s.trust.ledger.file, [s.trust.admission.id]: s.trust.admission.file } });
  // The item that sent four refunds to a person: two approved (one then allowed, one then denied), one timed out, one open.
  assert.deepEqual(itemOf(j, 'mit:7.3', 's592-desk.refund-reviewed')?.counts, { refused: 0, escalated: 4, approved: 2, timedOut: 1, open: 1, onUnknown: 0 }, JSON.stringify(j.risks));
  // A deny of an approved re-proposal by an item is that item's refusal.
  assert.equal(itemOf(j, 'mit:4.3', 's592-desk.no-refund-while-frozen')?.counts.refused, 1, JSON.stringify(j.risks));
  assert.equal(itemOf(j, 'mit:2.1', 's592-desk.no-wire')?.counts.refused, 1, JSON.stringify(j.risks));
  // The stale note's denial is the runtime's refusal, once.
  assert.ok((j.runtime ?? []).some((x) => x.kind === 'refused' && x.reason === 'stale-allow' && x.count === 1), JSON.stringify(j.runtime));
  // Allows per decision, by final outcome: the two notes that end allowed, once each; the stale note ends denied and
  // the approved refund is never counted in its scope.
  assert.deepEqual(scopes(j), { s592desk: 2 }, `allowed per decision, by final outcome: ${JSON.stringify(j.scopes)}`);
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
 * counted once when its last decision event is an allow and no person approved it (an approved one is counted under
 * its item). PT34.4 as the owner ruled it on 2026-12-05, computed from the ledger so the kept numbers below are seen
 * to follow from it; no kept store holds a call that ends in a denial after an allow, so no number below moves.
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
    const last = bodies.filter((b) => DECIDED.has(b.outcome)).at(-1);
    const allow = last?.outcome === 'allowed' ? last : null;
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
