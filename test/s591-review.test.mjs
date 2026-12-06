// S591, PT12.3a, after its code review: three places where the property listing may disagree with "Every property by
// name (S591, v1.8)" and with the standing rule "No silent clean" (CLAUDE.md). Written by a separate writer (rule 7a)
// from that paragraph, its bullets and its amendments 1 and 2, and from PS15.5 for the configurations a channel gives.
// The fixtures are written to temporary folders by the tests themselves. Light: no model call, no network, short checks.
//
// What each part found on the tree at 62b9a072:
// 1. A property's stage that did not run to the end. The PT12.3 stage table says of model-check's one error (PL2501,
//    polygraph and poly-ref disagree) "no source reaches the error", and no source makes model-check end REFUSED or
//    ERROR while its machine has an invariant (a seeded poly-ref fault is a toolchain seam, not a source, and none of
//    the faults the tests name reaches model-check). So no test is written for that case. The nearest case a source
//    reaches is a refusal at the stage before it: `lower` REFUSED with PL0901, so model-check does not run. PT12.3a
//    lists each property then `not-run` with that stage's refusal; today's tree does so, and the test is a guard.
// 2. A configuration's instance never statements. A channel's generated configuration (PS15.5) checks its own
//    conversation's never statements and leaves another channel's conversation to that channel's configuration
//    (`neverInstances.elsewhere`). Today a generated configuration lists none of its instances' never statements, not
//    even the one it checked and lists under `vacuous`; that test fails. The absence of the elsewhere ones is a guard.
// 3. Machines found by their module-qualified name. With modules `api` and `myapp.api` each declaring `Order`, each
//    machine and each configuration instance lists its own module's properties today; the test is a guard.
//
// Readings chosen where the paragraph leaves a detail open:
// - "Each `never` statement of an instance's machine checked on its global steps" is read as restrictive: a
//   configuration lists the never statements its own global steps checked, which for a channel's configuration are
//   those of the instances in `neverInstances.checked`. A never left to another configuration (`elsewhere`) is not
//   listed there, neither `held` nor `not-run`: it is checked, and listed, in its own channel's configuration, so its
//   absence is no silent clean. The paragraph is read as closed on this, so the not-run fallback is not used.
// - A conversation of a channel is an instance of the configuration (PS15.5: "Another channel's conversation is an
//   instance of c"), and its never is named `<instance>.<never>` as its findings and its `vacuous` entry are
//   (`app/support.no-send-while-closed`).
// - In a declared configuration over the application, the order of the conversations PS15.5 adds is not fixed by the
//   "Order" bullet, so their never statements are compared as a set there.
// - The channel kind with a never is the tests' own kind `std.channels.test` with one never added, in a temporary std,
//   so the check runs in process (`checkFile` with `std`, as test/review-m8b-a.test.mjs does): the command line has no
//   option for a std, and the std kinds with never statements (sms, email) make a check of two channels heavy.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkFile } from '@poly/check';
import { ROOT } from './helpers.mjs';

const CLI = join(ROOT, 'packages', 'poly-check', 'dist', 'src', 'cli.js');

const made = [];
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

function tmp(name) {
  const d = mkdtempSync(join(tmpdir(), `poly-s591-review-${name}-`));
  made.push(d);
  return d;
}

function write(dir, files) {
  for (const [rel, text] of Object.entries(files)) {
    const p = join(dir, ...rel.split('/'));
    mkdirSync(join(p, '..'), { recursive: true });
    writeFileSync(p, text);
  }
  return dir;
}

/** `poly check` on a file or a project, as JSON and as text. */
function check(target, cwd) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const run = (extra) => spawnSync(process.execPath, [CLI, 'check', target, '--no-cache', ...extra], { cwd, env, timeout: 120_000 });
  const js = run(['--json']);
  const out = js.stdout.toString('utf8');
  let json;
  try { json = JSON.parse(out); } catch (e) { assert.fail(`--json printed no JSON (${e.message}): ${out.slice(0, 400)} ${js.stderr.toString('utf8').slice(0, 400)}`); }
  const text = run([]).stdout.toString('utf8').replace(/\r\n/g, '\n');
  return { json, status: js.status, text };
}

const filesOf = (json) => json.files ?? [json];
const fileOf = (json, module) => { const f = filesOf(json).find((x) => x.module === module); assert.ok(f, `module ${module} has a file in the report`); return f; };
const machineIn = (file, name) => { const m = (file.machines ?? []).find((x) => x.machine === name); assert.ok(m, `machine ${name} is in ${file.module}'s report`); return m; };
const configurationIn = (r, name) => { const c = (r.configurations ?? []).find((x) => x.configuration === name); assert.ok(c, `configuration ${name} is in the report`); return c; };

/** The unit's properties, after asserting the field is an array, so that its absence fails on an assertion. */
function props(unit, label) {
  assert.ok(Array.isArray(unit.properties), `${label} has properties, an array (S591, PT12.3a); it has ${JSON.stringify(unit.properties)}`);
  return unit.properties;
}

const P = (name, kind, outcome, extra = {}) => ({ name, kind, outcome, ...extra });
const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

// ── 1. A property whose stage did not run to the end ────────────────────────────────────────────────────────────────
// An action parameter of map type is PL0901 at `lower` (the PT12.3 stage table's row for lower): the machine is
// refused there, after stage 0, and model-check, which checks the invariant and the step property, does not run.
const LOWMAP = [
  'module lowmap',
  '',
  'machine Ledger {',
  '  state { x : 0..1 = 0 }',
  '',
  '  action Put(m: map<0..1, 0..1>)',
  '',
  '  on Put {',
  "    x' = 1",
  '  }',
  '',
  '  invariant small: x <= 1',
  '  step property puts-one: (action == Put) implies post.x == 1',
  '}',
  '',
].join('\n');

test('guard, S591, PT12.3a: a machine refused at lower lists its invariant and step property not-run with that refusal, never held', { timeout: 180_000 }, () => {
  // A guard: today's tree lists both not-run with the lowering's refusal. Model-check does not end REFUSED or ERROR
  // from any source (PT12.3's stage table), so this is the case a source reaches of a stage that did not run.
  const dir = write(tmp('lowmap'), { 'lowmap.poly': LOWMAP });
  const r = check(join(dir, 'lowmap.poly'), dir);
  const m = machineIn(fileOf(r.json, 'lowmap'), 'Ledger');
  assert.deepEqual([r.json.verdict, r.status, m.verdict], ['REFUSED', 2, 'REFUSED'], 'the machine is refused, exit 2');
  assert.deepEqual(m.stages.filter((s) => s.stage === 'lower').map((s) => [s.status, s.verdict]), [['ran', 'REFUSED']], 'lower ran and refused the machine');
  const mc = m.stages.find((s) => s.stage === 'model-check');
  assert.ok(mc && mc.status === 'not-run' && mc.reason, `model-check is not run, with a reason: ${JSON.stringify(mc)}`);
  // PT12.3a, Outcomes: no stage that checks them ran to the end, so each is not-run with the reason the stage that
  // checks it did not run (for a machine refused at an earlier stage, that stage's refusal).
  assert.deepEqual(props(m, 'machine Ledger'), [
    P('small', 'invariant', 'not-run', { reason: mc.reason }),
    P('puts-one', 'step', 'not-run', { reason: mc.reason }),
  ]);
  const lines = r.text.split('\n').filter((l) => l.startsWith('  property  '));
  assert.deepEqual(lines, [`  property  small  invariant  not-run, ${mc.reason}`, `  property  puts-one  step  not-run, ${mc.reason}`]);
});

// ── 2. A configuration's instance never statements, checked there or elsewhere ──────────────────────────────────────
// The tests' channel kind, with one never: its Conversation never sends while its window is closed. On the machine
// alone it is tested and held; in a channel's configuration the application replies only after an inbound message
// opened the window, so there it is vacuous (it is listed under `vacuous`, PS5.2a, PT12.3).
const KIND = readFileSync(join(ROOT, 'test', 'fixtures', 'std', 'channels-test.poly'), 'utf8');
const NEVER = 'no-send-while-closed';
const KIND_NEVER = (() => {
  const at = '  // No never here:';
  assert.ok(KIND.includes(at), 'the test kind has its comment on never statements');
  return KIND.replace(at, `  never ${NEVER}: emit send while window is Closed\n${at}`);
})();

// One application on two channels of that kind, support and help. PS15.5: each channel's configuration checks its
// own conversation's never statements, and leaves the other conversation's to its own configuration.
const TWO_CHANNELS = [
  'module concierge',
  '',
  'enum Status { New, Open, Closed }',
  '',
  'channel support: test {',
  '  adapter "test"',
  '  thread "{from}"',
  '  starts Ticket.Start on inbound',
  '  Message -> Ticket.Got',
  '  Delivered -> Ticket.Delivered',
  '  Rejected -> Ticket.SendRejected',
  '  Failed -> Ticket.SendFailed',
  '}',
  '',
  'channel help: test {',
  '  adapter "test"',
  '  thread "{from}"',
  '  starts Ticket.Start on inbound',
  '  Message -> Ticket.Got2',
  '  Delivered -> Ticket.Delivered2',
  '  Rejected -> Ticket.SendRejected2',
  '  Failed -> Ticket.SendFailed2',
  '}',
  '',
  'machine Ticket {',
  '  state {',
  '    status  : Status = New',
  '    replies : 0..1 = 0',
  '  }',
  '  terminal status is Closed',
  '',
  '  action Start()',
  '  action Got(body: Content)',
  '  action Delivered()',
  '  action SendRejected(reason: string check { "window-closed" })',
  '  action SendFailed()',
  '  action Got2(body: Content)',
  '  action Delivered2()',
  '  action SendRejected2(reason: string check { "window-closed" })',
  '  action SendFailed2()',
  '',
  '  on Start {',
  '    require status is New else reject "started"',
  "    status' = Open",
  '  }',
  '  on Got(body) {',
  '    require status is Open else reject "closed"',
  '    require replies == 0 else reject "replied"',
  "    replies' = 1",
  '    emit support.reply(body: body)',
  '  }',
  '  on Delivered {',
  '    require status is Open else reject "closed"',
  "    status' = Closed",
  '  }',
  '  on SendRejected(reason) {',
  '    require status is Open else reject "closed"',
  "    status' = Closed",
  '  }',
  '  on SendFailed {',
  '    require status is Open else reject "closed"',
  "    status' = Closed",
  '  }',
  '  on Got2(body) {',
  '    require status is Open else reject "closed"',
  '    require replies == 0 else reject "replied"',
  "    replies' = 1",
  '    emit help.reply(body: body)',
  '  }',
  '  on Delivered2 {',
  '    require status is Open else reject "closed"',
  "    status' = Closed",
  '  }',
  '  on SendRejected2(reason) {',
  '    require status is Open else reject "closed"',
  "    status' = Closed",
  '  }',
  '  on SendFailed2 {',
  '    require status is Open else reject "closed"',
  "    status' = Closed",
  '  }',
  '}',
  '',
].join('\n');

// The same program with a declared configuration over the application: PS15.5 gives it the conversation of each
// channel, and it checks the never statements of both.
const WITH_DESK = `${TWO_CHANNELS}configuration desk {\n  t : Ticket\n  inputs { t.Start }\n  bounds { transit 2 }\n}\n`;

let channelRun = null;
async function channels() {
  if (channelRun) return channelRun;
  const dir = write(tmp('channels'), { 'std/channels-test.poly': KIND_NEVER, 'concierge.poly': WITH_DESK });
  channelRun = await checkFile(join(dir, 'concierge.poly'), { root: dir, std: join(dir, 'std') });
  return channelRun;
}

test('S591, PT12.3a, PS15.5: a channel\'s configuration lists the never statements of the conversation it checked, as <instance>.<never>, with their outcome', { timeout: 300_000 }, async () => {
  const r = await channels();
  for (const [name, other] of [['support', 'help'], ['help', 'support']]) {
    const c = configurationIn(r, name);
    // The setting, as PS15.5 and the M8b review's ruling give it: this configuration checked app and app/<name>, and
    // left app/<other> to the configuration <other>.
    assert.deepEqual(c.neverInstances, { checked: ['app', `app/${name}`], elsewhere: [{ instance: `app/${other}`, configuration: other }] }, `${name}: the instances whose never statements it checked`);
    // The report lists the checked conversation's never under vacuous, by that name.
    assert.deepEqual(c.vacuous.map((v) => v.property), [`app/${name}.${NEVER}`], `${name}: the never is vacuous here`);
    // PT12.3a: "A property is listed whatever its outcome", a configuration lists "each never statement of an
    // instance's machine checked on its global steps, named <instance>.<never> as its findings are", and `vacuous` is
    // the outcome of a property listed under vacuous. The configuration declares no property of its own, and app's
    // machine has no never, so this is the whole list; it holds no entry of app/<other> (reading 1, the guard below).
    assert.deepEqual(props(c, `configuration ${name}`), [P(`app/${name}.${NEVER}`, 'never', 'vacuous')]);
  }
});

test('S591, PT12.3a, PS15.5: a declared configuration over a channel\'s application lists the never statements of each conversation PS15.5 adds to it', { timeout: 300_000 }, async () => {
  const r = await channels();
  const c = configurationIn(r, 'desk');
  assert.deepEqual(c.neverInstances?.elsewhere, [], 'desk checks every conversation\'s never statements');
  const vac = c.vacuous.map((v) => v.property).sort();
  assert.deepEqual(vac, [`t/help.${NEVER}`, `t/support.${NEVER}`], 'both conversations\' never statements are vacuous here');
  // Reading 3: the order of the conversations PS15.5 adds is not fixed, so the entries are compared as a set.
  assert.deepEqual([...props(c, 'configuration desk')].sort(byName), [P(`t/help.${NEVER}`, 'never', 'vacuous'), P(`t/support.${NEVER}`, 'never', 'vacuous')]);
});

test('guard, S591, PT12.3a, PS15.5: a channel\'s configuration does not list as held, nor at all, the never statements it left to another configuration', { timeout: 300_000 }, async () => {
  // A guard: today's tree lists no never of the elsewhere conversation (it lists none at all, which the test above
  // shows). Reading 1: such a never is not checked on this configuration's global steps, so it is not listed here;
  // it is listed in its own channel's configuration, where it was checked.
  const r = await channels();
  for (const [name, other] of [['support', 'help'], ['help', 'support']]) {
    const c = configurationIn(r, name);
    assert.deepEqual(c.neverInstances?.elsewhere?.map((e) => e.instance), [`app/${other}`], `${name} left app/${other} to ${other}`);
    const leaked = props(c, `configuration ${name}`).filter((p) => p.name.startsWith(`app/${other}.`));
    assert.deepEqual(leaked, [], `${name} lists no never of app/${other}, which ${other} checks`);
  }
  // The conversation machines alone: each lists its never, checked on its own graph and held there.
  for (const m of ['support.Conversation', 'help.Conversation']) {
    const unit = r.machines.find((x) => x.machine === m);
    assert.ok(unit, `machine ${m} is in the report`);
    assert.deepEqual(props(unit, `machine ${m}`), [P(NEVER, 'never', 'held')]);
  }
});

// ── 3. Machines found by their module-qualified name ────────────────────────────────────────────────────────────────
// Two modules, api and myapp.api, each declare a machine Order with an invariant and a never of its own names. A third
// module, shop, composes both in one configuration. The file of myapp.api comes first in the project's order of files,
// so a lookup that took the first machine whose qualified name ends in `api.Order` would find myapp.api's.
const ORDER = (module, prefix, limit) => [
  `module ${module}`,
  '',
  'machine Order {',
  '  state { n : 0..2 = 0 }',
  '',
  '  action Add()',
  '',
  '  on Add {',
  '    require n < 2 else reject "full"',
  "    n' = n + 1",
  '    if n == 1 { emit ship(1) }',
  '  }',
  '',
  '  effect ship(k: 0..1) {',
  `    kind "${module}.ship"`,
  '    labels { write:store }',
  '    class compensable',
  '  }',
  '',
  `  invariant ${prefix}-bounded: n <= ${limit}`,
  `  never ${prefix}-no-ship-from-zero: emit ship while n == 0`,
  '}',
  '',
].join('\n');
const SHOP = [
  'module shop',
  'use api',
  'use myapp.api',
  '',
  'configuration pair {',
  '  a : api.Order',
  '  m : myapp.api.Order',
  '  inputs { a.Add, m.Add }',
  '  bounds { transit 1 }',
  '}',
  '',
].join('\n');

function twoApis(name, apiLimit) {
  const dir = write(tmp(name), {
    'poly.json': JSON.stringify({ poly: '1', name: `s591-review-${name}`, modules: ['src/*.poly'] }),
    'src/a-myapp-api.poly': ORDER('myapp.api', 'qualified', 2),
    'src/b-api.poly': ORDER('api', 'plain', apiLimit),
    'src/c-shop.poly': SHOP,
  });
  return check(dir, dir);
}

test('guard, S591, PT12.3a: api.Order and myapp.api.Order each list their own properties, and a configuration over both names each instance\'s own never', { timeout: 300_000 }, () => {
  // A guard: today's tree finds each machine by its module-qualified name.
  for (const [name, apiLimit, apiBounded] of [
    ['two-apis-held', 2, P('plain-bounded', 'invariant', 'held')],
    // Only api's invariant is violated (n reaches 2), so an outcome taken from the wrong Order would show here too.
    ['two-apis-api-broken', 1, P('plain-bounded', 'invariant', 'finding', { code: 'PL3001' })],
  ]) {
    const r = twoApis(name, apiLimit);
    assert.deepEqual(filesOf(r.json).map((f) => f.module), ['myapp.api', 'api', 'shop'], `${name}: the project's order of files`);
    assert.deepEqual(props(machineIn(fileOf(r.json, 'api'), 'Order'), 'machine api.Order'), [
      apiBounded,
      P('plain-no-ship-from-zero', 'never', 'held'),
    ], `${name}: api.Order lists api's properties`);
    assert.deepEqual(props(machineIn(fileOf(r.json, 'myapp.api'), 'Order'), 'machine myapp.api.Order'), [
      P('qualified-bounded', 'invariant', 'held'),
      P('qualified-no-ship-from-zero', 'never', 'held'),
    ], `${name}: myapp.api.Order lists myapp.api's properties`);
    const pair = (fileOf(r.json, 'shop').configurations ?? []).find((c) => c.configuration === 'pair');
    assert.ok(pair, `${name}: configuration pair is in shop's report`);
    assert.deepEqual(pair.instance?.instances, ['a: api.Order', 'm: myapp.api.Order'], `${name}: the instances`);
    assert.deepEqual(props(pair, 'configuration pair'), [
      P('a.plain-no-ship-from-zero', 'never', 'held'),
      P('m.qualified-no-ship-from-zero', 'never', 'held'),
    ], `${name}: each instance lists its own machine's never`);
  }
});
