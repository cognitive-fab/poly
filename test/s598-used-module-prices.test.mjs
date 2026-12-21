// S598 (PT10r, "A used module's files"): "beside the source" is beside the source of the module that names the file. A
// module the program uses is checked with its own price tables, resolved under the directory of its own source file
// and never under the directory of the module that uses it; a file missing there is PL1001, reported at this program's
// `use` with the message `in module <m>, line <n>, which this program uses: … no price table at <path> beside the
// source (PS18.3)`. Written by a separate writer from the specification commit a6623ba6 alone (PT10r and
// docs/history/decisions-v1.9.md, "What the separate test writer covers"), before any code (rule 7a). No test calls a
// model: a check never does.
//
// The fixture is test/fixtures/s598: a project (poly.json) whose parent desk/desk.poly (module s598desk) uses
// s598agent and spawns its machine detached, and whose child agent/agent.poly (module s598agent) declares a decision
// priced from prices/flash.json under a monthly budget. The table is agent/prices/flash.json, beside the child; there
// is no prices/ under desk/.
//
// Readings this file takes where the text leaves a choice:
//   - The parent and the child are in different directories, so "beside its own source" is not also "beside the
//     parent": a fix that read the child's tables beside the parent would still refuse the fixture. That needs a
//     project, since a file checked outside a project finds a used module only among the .poly files of its own
//     directory (PT1, as built in S176). "poly check of the parent" is read as the project's check (`checkProject`, and
//     `poly check <project dir>` once), and its report for the parent's file (module s598desk). One more test checks
//     the lone-file form, parent and child in one directory, with `checkFile`.
//   - The spawn is detached: an attached spawn of another module's machine is PL0901 (S176).
//   - "its own line" is a line of the used module: either the decision's line or its `prices` clause's line is
//     accepted. The diagnostic's position is the parent's `use s598agent` line, as "at this program's `use`" says.
//   - Today's tree already gives the missing-table PL1001, with this message, for the intact fixture (the bug). So the
//     missing-table test first checks the intact copy (no PL1001), then removes the child's table: the PL1001 must come
//     from the removal. The removed half alone would pass today. It also puts the same table beside the parent, so
//     that a table there does not stand in for the child's ("never under the directory of the module that uses it").
//   - The guards (pass today): the child checked alone is CLEAN, and the same pair with the child naming no file is
//     CLEAN ("a program that uses no module, or uses one that names no file, is checked as before").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkFile, checkProject } from '@poly/check';
import { ROOT, TEST_STD } from './helpers.mjs';

const FIX = join(ROOT, 'test', 'fixtures', 's598');
const OUT = join(ROOT, '.poly', 'test-s598');
const CLI = join(ROOT, 'packages', 'poly-check', 'dist', 'src', 'cli.js');
const CHILD = readFileSync(join(FIX, 'agent', 'agent.poly'), 'utf8');
const PARENT = readFileSync(join(FIX, 'desk', 'desk.poly'), 'utf8');
const TABLE = 'prices/flash.json';

/** The 1-based line of the one line of `text` that contains `needle`. */
function lineOf(text, needle) {
  const lines = text.split(/\r?\n/);
  const at = lines.flatMap((l, i) => (l.includes(needle) ? [i + 1] : []));
  assert.equal(at.length, 1, `one line holds ${needle}`);
  return at[0];
}
// The child's own lines a missing table may be reported at, and the parent's `use` the report is placed at.
const DECISION_LINE = lineOf(CHILD, 'decision draft(');
const PRICES_LINE = lineOf(CHILD, `prices "${TABLE}"`);
const USE_LINE = lineOf(PARENT, 'use s598agent');

const all = (f) => [...f.diagnostics, ...f.machines.flatMap((m) => m.diagnostics), ...(f.configurations ?? []).flatMap((c) => c.diagnostics)];
const said = (f) => JSON.stringify(all(f).map((d) => `${d.code} ${d.message}`));
const fileOf = (r, module) => {
  const f = r.files.find((x) => x.module === module);
  assert.ok(f, `the project's report has a file of module ${module}: ${JSON.stringify(r.files.map((x) => x.module))}`);
  return f;
};

let n = 0;
/** A fresh copy of the fixture project under .poly/test-s598, and a scratch root for its check. */
function copy() {
  const d = join(OUT, `case-${n++}`);
  rmSync(d, { recursive: true, force: true });
  mkdirSync(d, { recursive: true });
  cpSync(FIX, join(d, 'project'), { recursive: true });
  return { dir: join(d, 'project'), root: join(d, 'root') };
}
const checkCopy = ({ dir, root }) => checkProject(dir, { root, std: TEST_STD });

test('S598, PT10r: a parent that uses a module and spawns its machine checks CLEAN, the priced decision\'s table beside the child', { timeout: 300_000 }, async () => {
  const c = copy();
  assert.ok(existsSync(join(c.dir, 'agent', TABLE)), 'the table is beside the child');
  assert.ok(!existsSync(join(c.dir, 'desk', TABLE)), 'no table is beside the parent');
  const r = await checkCopy(c);
  const desk = fileOf(r, 's598desk');
  assert.ok(!all(desk).some((d) => d.code === 'PL1001'), `no PL1001 on the parent: ${said(desk)}`);
  assert.equal(desk.verdict, 'CLEAN', said(desk));
  assert.equal(fileOf(r, 's598agent').verdict, 'CLEAN', said(fileOf(r, 's598agent')));
  assert.equal(r.verdict, 'CLEAN');
});

test('S598, PT10r: `poly check` of the project prints CLEAN for the parent', { timeout: 300_000 }, () => {
  const c = copy();
  let code = 0;
  let out;
  try {
    out = execFileSync(process.execPath, [CLI, 'check', c.dir, '--json', '--no-cache', '--root', c.root], { encoding: 'utf8', env: { ...process.env, POLY_NO_CACHE: '1' } });
  } catch (e) { code = e.status; out = e.stdout; }
  const r = JSON.parse(out);
  const desk = fileOf(r, 's598desk');
  assert.ok(!all(desk).some((d) => d.code === 'PL1001'), `no PL1001 on the parent: ${said(desk)}`);
  assert.equal(desk.verdict, 'CLEAN', said(desk));
  assert.equal(r.verdict, 'CLEAN');
  assert.equal(code, 0);
});

test('S598, PT10r: a lone file that uses a module of its directory checks CLEAN, the table beside both', { timeout: 300_000 }, async () => {
  // PT1 (S176): outside a project a used module is found among the .poly files of the checked file's directory, so
  // here the child's directory is the parent's, and the table beside the child is also beside the parent.
  const d = join(OUT, `case-${n++}`);
  rmSync(d, { recursive: true, force: true });
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'desk.poly'), PARENT);
  writeFileSync(join(d, 'agent.poly'), CHILD);
  cpSync(join(FIX, 'agent', 'prices'), join(d, 'prices'), { recursive: true });
  const r = await checkFile(join(d, 'desk.poly'), { root: join(d, 'root'), std: TEST_STD });
  assert.ok(!all(r).some((x) => x.code === 'PL1001'), `no PL1001: ${said(r)}`);
  assert.equal(r.verdict, 'CLEAN', said(r));
});

test('S598, PT10r, B-F1: the child\'s table removed, the parent is refused PL1001 at its `use`, naming the child\'s module and line', { timeout: 300_000 }, async () => {
  const c = copy();
  // The intact copy first: the PL1001 below must come from the removal, not from the parent's check alone.
  const before = fileOf(await checkCopy(c), 's598desk');
  assert.ok(!all(before).some((d) => d.code === 'PL1001'), `the intact copy has no PL1001 on the parent: ${said(before)}`);
  assert.equal(before.verdict, 'CLEAN', said(before));

  rmSync(join(c.dir, 'agent', TABLE));
  // The same table beside the parent: a used module's files are never resolved under the user's directory.
  mkdirSync(join(c.dir, 'desk', 'prices'), { recursive: true });
  cpSync(join(FIX, 'agent', TABLE), join(c.dir, 'desk', TABLE));
  rmSync(c.root, { recursive: true, force: true });
  const r = await checkCopy(c);
  const desk = fileOf(r, 's598desk');
  assert.equal(desk.verdict, 'REFUSED', said(desk));
  const missing = all(desk).filter((d) => d.code === 'PL1001' && /no price table at /.test(d.message));
  assert.equal(missing.length, 1, `one PL1001 for the missing table: ${said(desk)}`);
  const [d] = missing;
  const m = /in module s598agent, line (\d+), which this program uses: .*no price table at prices\/flash\.json beside the source/.exec(d.message);
  assert.ok(m, d.message);
  assert.ok([DECISION_LINE, PRICES_LINE].includes(Number(m[1])), `the child's own line (${DECISION_LINE} or ${PRICES_LINE}): ${d.message}`);
  assert.equal(d.at?.module, 's598desk', JSON.stringify(d.at));
  assert.equal(d.at?.line, USE_LINE, JSON.stringify(d.at));
  assert.equal(r.verdict, 'REFUSED');
});

test('S598 guard: the child checked on its own is CLEAN', { timeout: 300_000 }, async () => {
  const c = copy();
  const r = await checkFile(join(c.dir, 'agent', 'agent.poly'), { root: c.root, std: TEST_STD });
  assert.ok(!all(r).some((x) => x.code === 'PL1001'), `no PL1001: ${said(r)}`);
  assert.equal(r.verdict, 'CLEAN', said(r));
});

test('S598 guard: a parent that uses a module naming no file is checked as before, CLEAN', { timeout: 300_000 }, async () => {
  const c = copy();
  const src = join(c.dir, 'agent', 'agent.poly');
  const clause = CHILD.split(/\r?\n/)[PRICES_LINE - 1];
  const budget = /\r?\nbudget monthly \{[^}]*\}\r?\n/.exec(CHILD);
  assert.ok(budget, 'the child declares its budget');
  writeFileSync(src, CHILD.replace(`${clause}\n`, '').replace(`${clause}\r\n`, '').replace(budget[0], '\n'));
  rmSync(join(c.dir, 'agent', 'prices'), { recursive: true });
  assert.ok(!readFileSync(src, 'utf8').includes('prices "'), 'the variant names no price table');
  const r = await checkCopy(c);
  const desk = fileOf(r, 's598desk');
  assert.equal(desk.verdict, 'CLEAN', said(desk));
  assert.equal(r.verdict, 'CLEAN');
});
