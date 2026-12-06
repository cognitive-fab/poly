// S586, RT15: for every policy in examples/, demo/ and conformance/ that has no tag, the lowered document, its digest,
// the signed subject and `poly check`'s output are byte-identical to v1.5.1's. Written by a separate writer from the
// specification alone, before any code (rule 7a).
//
// How v1.5.1's bytes were obtained: from the tag itself. A detached worktree of v1.5.1 was built with its own packages
// (test/fixtures/s586/record-v151.mjs says how), and test/fixtures/s586/untagged-policies.mjs recorded every policy
// source there into test/fixtures/s586/v1.5.1-untagged.json. This test records the same on the tree under test and
// compares, record for record. The comparison covers each scope's document as lowerPolicyScope gives it, and, for a
// policy with its program beside it, the document `poly check` writes and its SHA-256, the subject of each scope
// (policySubjects, PT12.5), the text `poly check` prints with its exit code, and the report it writes (the stages'
// timings left out). Paths are written relative to the repository.
//
// S591 (PT12.3a, "Every property by name", v1.8) adds to `poly check`'s output and changes nothing else of it: one
// line `  property  <name>  <kind>  <outcome>` per property under each unit's stage line, and `properties` on each
// entry of the report's `machines`, `configurations` and `policies`. So the text is compared with those lines removed,
// each removed line asserted to have PT12.3a's form, and the report with exactly that field removed from those entries,
// each asserted to carry it as an array. Everything else is still compared with v1.5.1's bytes. recordPolicy hashes the
// report and then removes its directory, so a project source is recorded here by a copy of recordPolicy's project
// branch (the same steps in the same order) that removes the field before hashing. A source with no program beside it
// still goes through recordPolicy: no report of it is compared.
//
// It runs in the serial group (test/after/, ruled 2026-10-10), since it checks the concierge and the inbox with their
// whole pipelines. A guard: it holds on the tree before S586 is built, and must hold after.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, join, relative, sep } from 'node:path';
import { parse } from '@poly/lang';
import { lowerPolicyScope } from '@poly/lower';
import { canonicalize } from '@poly/core';
import { policySubjects } from '@poly/check';
import { ACCEPT_TEST_ANCHORS, ROOT } from '../helpers.mjs';
import { makeKey, project } from '../runtime-helpers.mjs';
import { QUIET, normalized, policySources, recordPolicy, tagged, timeless } from '../fixtures/s586/untagged-policies.mjs';

const BASELINE = JSON.parse(readFileSync(join(ROOT, 'test', 'fixtures', 's586', 'v1.5.1-untagged.json'), 'utf8'));
const byFile = new Map(BASELINE.records.map((r) => [r.file, r]));
const sha = (b) => `sha256:${createHash('sha256').update(b).digest('hex')}`;
// RT15 is about the policies v1.5.1 had: an untagged policy written since (a defect variant of a new example, say) has
// no v1.5.1 bytes to equal, and is listed rather than failed.
const untaggedNow = policySources().filter((f) => !tagged(readFileSync(join(ROOT, f), 'utf8')));
const untagged = untaggedNow.filter((f) => byFile.has(f));

// PT12.3a: `  property  <name>  <kind>  <outcome>`, then ` <code>` for a finding and `, <reason>` for one not run.
const PROPERTY_LINE = /^ {2}property {2}/;
const PROPERTY_FORM = /^ {2}property {2}\S+ {2}(invariant|step|reject|path|compose|never|liveness|policy-never) {2}(held|vacuous|ruled-out|finding PL\d{4}|not-run, .+)$/;

/** The text with S591's property lines removed, each asserted to have PT12.3a's form. */
function withoutPropertyLines(text) {
  const lines = text.split('\n');
  for (const l of lines.filter((x) => PROPERTY_LINE.test(x))) assert.match(l, PROPERTY_FORM, 'a property line has the form of PT12.3a');
  return lines.filter((x) => !PROPERTY_LINE.test(x)).join('\n');
}

/**
 * The report with S591's `properties` removed from each entry of machines, configurations and policies, and nowhere
 * else. A project's report holds one such report per module, under `files`.
 */
function withoutProperties(report) {
  for (const unit of report.files ?? [report]) {
    for (const k of ['machines', 'configurations', 'policies']) {
      for (const e of unit[k] ?? []) {
        assert.ok(Array.isArray(e.properties), `PT12.3a: each entry of ${k} has properties`);
        delete e.properties;
      }
    }
  }
  return report;
}

// recordPolicy's own `poly check` run, as the fixture writes it.
const CLI = join(ROOT, 'packages', 'poly-check', 'dist', 'src', 'cli.js');
const slashed = (f) => relative(ROOT, f).split(sep).join('/');
function check(target, root) {
  const r = spawnSync(process.execPath, [...ACCEPT_TEST_ANCHORS, CLI, 'check', target, '--root', root, '--no-cache'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env: { ...process.env, POLY_NO_CACHE: '1' } });
  const err = r.stderr.split(/\r?\n/).filter((l) => !QUIET.test(l)).join('\n');
  return { exit: r.status, out: `${r.stdout}${err}` };
}

/** recordPolicy's project branch, step for step, with the report hashed after withoutProperties. */
async function recordProject(rel) {
  const file = join(ROOT, rel);
  const pols = (parse(readFileSync(file, 'utf8')).module?.decls ?? []).filter((d) => d.kind === 'Policy');
  const scopes = [...new Set(pols.map((p) => p.scope))].sort();
  const lowered = Object.fromEntries(scopes.map((s) => {
    try { return [s, sha(canonicalize(lowerPolicyScope(s, pols.filter((p) => p.scope === s), 'sha256:s586-rt15')))]; } catch (e) { return [s, `error: ${e.message}`]; }
  }));
  const program = join(dirname(file), `${basename(file, '.policy.poly')}.poly`);
  const slug = rel.replace(/[^a-z0-9]+/gi, '-');
  const key = makeKey(`s586-${slug}`);
  const dir = project(`s586-${slug}`, [slashed(program), rel], key, 'test-s586-untagged');
  for (const d of ['maps', 'prices']) if (existsSync(join(dirname(file), d))) cpSync(join(dirname(file), d), join(dir, 'src', d), { recursive: true });
  const keysDir = dirname(key.file);
  const c = check(dir, dir);
  const reportFile = join(dir, '.poly', 'report.json');
  const documents = {};
  const policiesDir = join(dir, '.poly', 'build', 'policies');
  if (existsSync(policiesDir)) for (const f of readdirSync(policiesDir).filter((x) => x.endsWith('.policy.json')).sort()) documents[f] = sha(readFileSync(join(policiesDir, f)));
  let subjects;
  try { subjects = (await policySubjects(dir)).map((s) => ({ scope: s.scope, subject: s.subject })); } catch (e) { subjects = `error: ${normalized(e.message, [[keysDir, '<keys>']])}`; }
  const report = existsSync(reportFile) ? normalized(canonicalize(withoutProperties(timeless(JSON.parse(readFileSync(reportFile, 'utf8'))))), [[keysDir, '<keys>']]) : null;
  rmSync(dir, { recursive: true, force: true });
  return { lowered, exit: c.exit, output: normalized(c.out, [[keysDir, '<keys>']]), report: report && sha(report), documents, subjects };
}

test('RT15: every untagged policy source that v1.5.1 had is the source it was recorded on', (t) => {
  const added = untaggedNow.filter((f) => !byFile.has(f));
  if (added.length) t.diagnostic(`untagged and new since v1.5.1, so not compared: ${added.join(', ')}`);
  assert.ok(untagged.length > 0, 'sources are compared');
  for (const f of untagged) assert.equal(sha(readFileSync(join(ROOT, f))), byFile.get(f).sourceDigest, `${f} is the source v1.5.1 was recorded on`);
});

for (const file of untagged) {
  test(`RT15: ${file}: the lowered document, its digest, the signed subject and poly check's output are v1.5.1's`, { timeout: 1_800_000 }, async () => {
    const want = byFile.get(file);
    assert.ok(want, 'recorded at v1.5.1');
    const got = want.project ? await recordProject(file) : await recordPolicy(file);
    assert.deepEqual(got.lowered, want.lowered, 'the document of each scope');
    if (want.project) {
      assert.deepEqual(got.documents, want.documents, 'the document poly check writes, by its SHA-256');
      assert.deepEqual(got.subjects, want.subjects, 'the signed subject of each scope');
      assert.equal(got.report, want.report, 'the report poly check writes, without S591\'s properties (PT12.3a)');
    }
    assert.equal(got.exit, want.exit, 'the exit code');
    assert.equal(withoutPropertyLines(got.output), want.output, 'the text poly check prints, without S591\'s property lines (PT12.3a)');
  });
}
