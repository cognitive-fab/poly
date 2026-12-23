// S600 (PT7, "A child is lowered as its own stages lower it"): for the product check, each attached child machine is
// lowered with the same inputs as its own stages lower it, the price tables of its module read beside its source
// (PT10r) among them. So a child whose decision is priced and under a budget is lowered with its price table, and the
// composition stage neither refuses it nor reads it differently from its own check. Written by a separate writer from
// the specification commit da0159ca alone (PT7 and docs/history/decisions-v1.9.md, "What the separate test writer
// covers"), before any code (rule 7a). The brief first named the commit 1d55ac37, which does not exist here; the
// coordinator corrected it to da0159ca. No test calls a model: a check never does.
//
// The fixture is test/fixtures/s600: desk.poly (module s600desk), whose Desk spawns its Agent attached and holds a
// compose invariant, and whose Agent declares a decision priced from prices/flash.json under a monthly budget. The
// table is prices/flash.json beside the source, copied unchanged from test/fixtures/decision-budget/prices.
//
// Readings this file takes where the text leaves a choice:
//   - "The composition stage runs polyrun's check-product" is read as the parent's composition stage having status
//     `ran` and an engine that names polyrun, and the joint machine not decided by poly-ref alone.
//   - "A finding of the composition stage, not a refusal" is read as: one PL5001 on the parent for the broken
//     invariant, its engine naming both poly-ref and polyrun (as test/children.test.mjs reads a confirmed compose
//     finding), the composition stage `ran` with verdict FINDINGS, no PL2501, and the file neither REFUSED nor ERROR
//     but FINDINGS, exit 1 (PT12.3: a finding is not an error; today the check stops with an ERROR). A PL5001 from
//     poly-ref alone would not show that the child was lowered for check-product, so the engine is asserted.
//   - The broken invariant is `a spawned implies children.a.status == New`. The creation action moves the child to
//     Writing in the spawn's own cascade, so the product breaks it at the first step whatever the joint check does
//     with the decision's outcomes.
//   - The guard derives its variant from the fixture as the S598 guard does: the `prices` clause and the budget are
//     removed, and so is prices/. It passes today.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkFile, render } from '@poly/check';
import { ROOT, TEST_STD } from './helpers.mjs';

const FIX = join(ROOT, 'test', 'fixtures', 's600');
const OUT = join(ROOT, '.poly', 'test-s600');
const SRC = readFileSync(join(FIX, 'desk.poly'), 'utf8');
const TABLE = 'prices/flash.json';
const HOLDS = 'compose invariant done-means-settled: parent.status == Done implies (a spawned && children.a.status in { Written, Unwritten })';
const BREAKS = 'compose invariant done-means-settled: a spawned implies children.a.status == New';

const all = (f) => [...f.diagnostics, ...f.machines.flatMap((m) => m.diagnostics)];
const machine = (r, name) => {
  const m = r.machines.find((x) => x.machine === name);
  assert.ok(m, `the report has machine ${name}: ${render(r)}`);
  return m;
};
const composition = (r) => {
  const s = machine(r, 'Desk').stages.find((x) => x.stage === 'composition');
  assert.ok(s, `the parent has a composition stage: ${render(r)}`);
  return s;
};

let n = 0;
/** A fresh copy of the fixture under .poly/test-s600, its source replaced by `src`, and a scratch root for its check. */
function copy(src = SRC, { table = true } = {}) {
  const d = join(OUT, `case-${n++}`);
  rmSync(d, { recursive: true, force: true });
  mkdirSync(join(d, 'src'), { recursive: true });
  writeFileSync(join(d, 'src', 'desk.poly'), src);
  if (table) cpSync(join(FIX, 'prices'), join(d, 'src', 'prices'), { recursive: true });
  return { file: join(d, 'src', 'desk.poly'), dir: join(d, 'src'), root: join(d, 'root') };
}
const check = ({ file, root }) => checkFile(file, { root, std: TEST_STD });

/** The parent's composition stage ran with polyrun's check-product, and the joint machine is not poly-ref's alone. */
function assertProductChecked(r) {
  const stage = composition(r);
  assert.equal(stage.status, 'ran', `the composition stage ran: ${JSON.stringify(stage)}\n${render(r)}`);
  assert.match(String(stage.engine), /polyrun/, `polyrun's check-product is among its engines: ${JSON.stringify(stage)}\n${render(r)}`);
  assert.notEqual(machine(r, 'Desk').instance?.compositionByRefOnly, true, `not decided by poly-ref alone: ${render(r)}`);
}

test('S600, PT7: a parent whose attached child has a priced, budgeted decision is checked as a product, CLEAN', { timeout: 300_000 }, async () => {
  const c = copy();
  assert.ok(existsSync(join(c.dir, TABLE)), 'the table is beside the source');
  assert.ok(SRC.includes(`prices "${TABLE}" max input tokens 2000 max tokens 4000 budget monthly`), 'the child\'s decision is priced and budgeted');
  const r = await check(c);
  assert.ok(!all(r).some((d) => d.code === 'PL2501'), `no PL2501: ${render(r)}`);
  assert.ok(!all(r).some((d) => d.code === 'PL1001'), `no PL1001: ${render(r)}`);
  // The child's own stages are CLEAN: its own check reads the table beside the source.
  const agent = machine(r, 'Agent');
  assert.equal(agent.verdict, 'CLEAN', render(r));
  assert.ok(agent.stages.every((s) => s.status !== 'ran' || s.verdict === 'CLEAN'), `the child's stages that ran are CLEAN: ${JSON.stringify(agent.stages)}`);
  assertProductChecked(r);
  assert.equal(composition(r).verdict, 'CLEAN', render(r));
  assert.equal(machine(r, 'Desk').verdict, 'CLEAN', render(r));
  assert.equal(r.verdict, 'CLEAN', render(r));
});

test('S600, PT7: the same program with a compose invariant the product breaks is a finding of the composition stage, not a refusal', { timeout: 300_000 }, async () => {
  const broken = SRC.replace(HOLDS, BREAKS);
  assert.notEqual(broken, SRC, 'the invariant was replaced');
  const r = await check(copy(broken));
  assert.ok(!['REFUSED', 'ERROR'].includes(r.verdict), `neither refused nor stopped with an error: ${render(r)}`);
  assert.ok(!all(r).some((d) => d.code === 'PL2501'), `no PL2501: ${render(r)}`);
  assert.equal(machine(r, 'Agent').verdict, 'CLEAN', render(r));
  const found = machine(r, 'Desk').diagnostics.filter((d) => d.code === 'PL5001');
  assert.equal(found.length, 1, `one PL5001 on the parent: ${render(r)}`);
  assert.equal(found[0].property, 'done-means-settled');
  assert.match(String(found[0].engine), /poly-ref.*polyrun/, `confirmed by check-product: ${JSON.stringify(found[0])}`);
  assertProductChecked(r);
  assert.equal(composition(r).verdict, 'FINDINGS', render(r));
  assert.deepEqual([r.verdict, r.exit], ['FINDINGS', 1], render(r));
});

test('S600 guard: a parent whose attached child names no price table checks as before, CLEAN', { timeout: 300_000 }, async () => {
  const lines = SRC.split(/\r?\n/);
  const clause = lines.find((l) => l.includes(`prices "${TABLE}"`));
  assert.ok(clause, 'the child names its table');
  const budget = /\r?\nbudget monthly \{[^}]*\}\r?\n/.exec(SRC);
  assert.ok(budget, 'the module declares its budget');
  const plain = SRC.replace(`${clause}\n`, '').replace(`${clause}\r\n`, '').replace(budget[0], '\n');
  assert.ok(!plain.includes('prices "'), 'the variant names no price table');
  assert.ok(!plain.includes('budget monthly'), 'the variant declares no budget');
  const c = copy(plain, { table: false });
  assert.ok(!existsSync(join(c.dir, 'prices')), 'no prices/ beside the source');
  const r = await check(c);
  assert.equal(machine(r, 'Agent').verdict, 'CLEAN', render(r));
  assertProductChecked(r);
  assert.equal(composition(r).verdict, 'CLEAN', render(r));
  assert.equal(r.verdict, 'CLEAN', render(r));
});
