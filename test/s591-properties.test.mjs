// S591, PT12.3a: every property by name. Written by a separate writer (rule 7a) from the paragraph "Every property by
// name (S591, v1.8)" of PT12.3a and its bullets, before any code, and brought in line with its amendment 1 (b247d83f):
// not-run also covers a property no stage checked, with the reason its stage did not run; the order of a
// configuration's and a scope's properties is fixed; an unselected configuration is not listed property by property; a
// scope with no never has []; the schema describes configurations and policies. Then with amendment 2 (8e4b883a): the
// listing changes no verdict, so a CLEAN lists properties that held, were ruled out, or are not-run only because no
// stage checks them, and a property under vacuous or notRun keeps the verdict INCONCLUSIVE at best, as before.
// Light: no model call, no network, short child processes only. The fixtures are written to temporary folders by the
// tests themselves, so each test shows the source it reads, and nothing is written beside a source in the repository.
//
// Readings chosen where the paragraph leaves a detail open:
// - "Which properties" and "What is not listed" are read as the whole list, so the tests compare the whole array.
// - An entry holds exactly `name`, `kind` and `outcome`, with `code` only for `finding` and `reason` only for `not-run`.
// - A configuration's `invariant` has kind `invariant`, its `liveness` kind `liveness`, and `<instance>.<never>` kind
//   `never`. A machine's `never` that is ruled out has kind `never`, outcome `ruled-out` and no code.
// - "The code of its first in the unit's diagnostics" is the first diagnostic of severity `finding` whose `property`
//   is the property's name. A property listed under `notRun` is `not-run` with that entry's reason, the same string in
//   the JSON and after `, ` in the text.
// - "That stage's refusal", for a machine refused at stage 0, is the reason its later stages are listed not run with
//   (`the program was refused at stage 0` today); the test reads it from the report's stage entries.
// - "The project's order of files" is the order of the report's `files`. A scope's policies in two files are refused
//   today (PL1002), so the scope fixture holds two policies in one file, and the order across files is not built.
// - "Under each stage line, after its other lines": the property lines are the last lines of the unit's block (the
//   indented lines after its stage line, up to the next line that is not indented), one per property and contiguous. A
//   unit with no property has no property line. An unselected configuration has no property line anywhere.
// - Amendment 2's CLEAN is asserted per unit and per file: a unit or file whose verdict is CLEAN lists only held,
//   ruled-out, and not-run properties that are under no `notRun` entry; one with a property under `vacuous` or
//   `notRun` is not CLEAN. "Not-run for that reason alone" is read as not-run with no `notRun` entry of its unit.
// - "What does not change" is compared with the output of the tree before S591 (v1.7's behaviour), recorded below as
//   literal strings: the verdict, the exit code, each unit's diagnostics (code, property, line), the verdict line with
//   its instance lines, and the `vacuous:` and `not run:` lines. The `engines:` line is left out, since its versions
//   move. The certificate is not compared here: it needs an admission, which is heavier than this file.
// - `lone`, a machine whose only unchecked property is a compose invariant with no attached child, checks CLEAN, exit 0,
//   before S591, and stays so with its not-run property listed (amendment 2).
// - Not built by a fixture: a property with several findings (none of these fixtures gives one). The one-entry and
//   first-code rules are asserted on every unit.
// - The policy tests need the Polyaxion peer, as test/stage-verdicts.test.mjs does, and are skipped without it.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { polyaxionPeer } from '@poly/runtime';
import { ROOT } from './helpers.mjs';

const CLI = join(ROOT, 'packages', 'poly-check', 'dist', 'src', 'cli.js');
const axionPeer = polyaxionPeer();
const axionSkip = axionPeer.ok ? false : `not run: ${axionPeer.reason}`;

const KINDS = ['invariant', 'step', 'reject', 'path', 'compose', 'never', 'liveness', 'policy-never'];
const OUTCOMES = ['held', 'finding', 'vacuous', 'not-run', 'ruled-out'];

// ── Fixtures ────────────────────────────────────────────────────────────────────────────────────────────────────────
// A machine with one property of each of the seven kinds, every one held and none vacuous, written out of kind order
// so that the order of the source is neither the order of the kinds nor the order of the stages. Order spawns an
// attached child, so the composition stage checks its compose invariant. The never is tested: Ping is taken from a
// hurried state and can emit notify. Checked alone this module is CLEAN, exit 0.
const CLEAN = [
  'module clean',
  '',
  'enum OrderStatus { Open, Shipping, Done, Cancelled }',
  'enum ShipStatus { Pending, Sent, Delivered, Voided }',
  '',
  'machine Shipment {',
  '  state {',
  '    ship : ShipStatus = Pending',
  '  }',
  '  terminal ship in { Delivered, Voided }',
  '',
  '  action Start()',
  '  action Send()',
  '  action Deliver()',
  '  action Void(reason: string check { "parent-terminal" })',
  '',
  '  on Start {',
  '    require ship == Pending else reject "started"',
  "    ship' = Pending",
  '  }',
  '  on Send {',
  '    require ship == Pending else reject "not-pending"',
  "    ship' = Sent",
  '  }',
  '  on Deliver {',
  '    require ship == Sent else reject "not-sent"',
  "    ship' = Delivered",
  '  }',
  '  on Void(reason) {',
  '    require ship != Delivered else reject "delivered"',
  "    ship' = Voided",
  '  }',
  '}',
  '',
  'machine Order {',
  '  state {',
  '    status  : OrderStatus = Open',
  '    hurried : bool        = false',
  '    pinged  : bool        = false',
  '  }',
  '  terminal status in { Done, Cancelled }',
  '',
  '  action Checkout()',
  '  action Hurry()',
  '  action Ping()',
  '  action Shipped()',
  '  action Cancel()',
  '',
  '  on Checkout {',
  '    require status == Open else reject "not-open"',
  "    status' = Shipping",
  '    spawn Shipment as box -> Start() on complete -> Shipped on parent terminal -> Void',
  '  }',
  '  on Hurry {',
  '    require status == Shipping else reject "not-shipping"',
  '    require !hurried else reject "hurried"',
  "    hurried' = true",
  '    signal box -> Send()',
  '  }',
  '  on Ping {',
  '    require status == Shipping else reject "not-shipping"',
  '    require !pinged else reject "pinged"',
  "    pinged' = true",
  '    if !hurried { emit notify(1) }',
  '  }',
  '  on Shipped {',
  '    require status == Shipping else reject "not-shipping"',
  "    status' = Done",
  '  }',
  '  on Cancel {',
  '    require status in { Open, Shipping } else reject "too-late"',
  "    status' = Cancelled",
  '  }',
  '',
  '  effect notify(n: 0..1) {',
  '    kind "clean.notify"',
  '    labels { egress:external }',
  '    class irreversible',
  '    retry { attempts 1, base 500ms, timeout 30s }',
  '  }',
  '',
  'PROPERTIES',
  '}',
  '',
].join('\n');

const CLEAN_PROPERTIES = [
  '  liveness settles: status == Shipping leads to status in { Done, Cancelled }',
  '    under fair { Cancel }',
  '  compose invariant done-means-settled: parent.status == Done implies (box spawned && children.box.ship in { Delivered, Voided })',
  '  invariant pinged-after-open: pinged implies status != Open',
  '  never no-notify-when-hurried: emit notify while hurried',
  '  step property checkout-from-open: (action == Checkout && post.status == Shipping) implies pre.status == Open',
  '  path property notify-once: count("clean.notify") <= 1',
  '  reject property ping-twice: (action == Ping && pre.pinged && pre.status == Shipping) implies rejected("pinged")',
].join('\n');

// The same machines with one property of each kind violated, and one step property that is vacuous (Checkout is never
// accepted from Done). Their findings are reported in an order that is not the order of the source.
const BROKEN_PROPERTIES = [
  '  invariant never-done: status != Done',
  '  step property hurry-finishes: (action == Hurry) implies post.status == Done',
  '  reject property cancel-late: (action == Cancel && pre.status == Done) implies rejected("too-late")',
  '  path property no-notify-path: count("broken.notify") <= 0',
  '  compose invariant box-delivered: box spawned implies children.box.ship == Delivered',
  '  never no-notify: emit notify',
  '  liveness hurried-done: status == Shipping leads to status == Done',
  '    under fair { Hurry }',
  '  step property checkout-from-done: (action == Checkout && pre.status == Done) implies post.status == Done',
].join('\n');

const CLEAN_SRC = CLEAN.replace('PROPERTIES', CLEAN_PROPERTIES);
const BROKEN_SRC = CLEAN.replace('module clean', 'module broken').replace('kind "clean.notify"', 'kind "broken.notify"').replace('PROPERTIES', BROKEN_PROPERTIES);

// A configuration with two instances of a machine with three `never` statements (vacuous, violated, held on each
// instance), two invariants (one violated, one held) and a liveness property (violated), declared with the liveness
// between the invariants. A second configuration over a machine with no property has no property at all.
const CONF = [
  'module conf',
  '',
  'machine Counter {',
  '  state { n : 0..2 = 0 }',
  '',
  '  action Inc()',
  '  action Reset()',
  '',
  '  on Inc {',
  '    require n < 2 else reject "full"',
  "    n' = n + 1",
  '    if n == 1 { emit tick(1) }',
  '  }',
  '  on Reset {',
  '    require n == 2 else reject "not-full"',
  "    n' = 0",
  '  }',
  '',
  '  effect tick(k: 0..1) {',
  '    kind "conf.tick"',
  '    labels { write:store }',
  '    class compensable',
  '  }',
  '',
  '  never no-tick-when-full: emit tick while n == 2',
  '  never no-tick-from-one: emit tick while n == 1',
  '  never no-tick-from-zero: emit tick while n == 0',
  '}',
  '',
  'machine Plain {',
  '  state { on : bool = false }',
  '  terminal on',
  '  action Go()',
  '  on Go {',
  '    require !on else reject "on"',
  "    on' = true",
  '  }',
  '}',
  '',
  'configuration pair {',
  '  y : Counter',
  '  x : Counter',
  '  inputs { x.Inc, x.Reset, y.Inc }',
  '  bounds { transit 1 }',
  '  invariant not-both-full: !(x.n == 2 && y.n == 2)',
  '  liveness x-full: eventually x.n == 2',
  '  invariant in-range: x.n <= 2',
  '}',
  '',
  'configuration bare {',
  '  p : Plain',
  '  inputs { p.Go }',
  '  bounds { transit 1 }',
  '}',
  '',
].join('\n');

// Amendment 1: a compose invariant of a machine with no attached child is checked by no stage (the machine has no
// composition stage, before S591), so it is not-run with the reason `the machine has no attached child`; the invariant
// beside it is held. The same machine with a type error is refused at stage 0, and each of its properties is not-run
// with that refusal.
const LONE = [
  'module lone',
  '',
  'enum Status { Open, Done }',
  '',
  'machine Ticket {',
  '  state { status : Status = Open }',
  '  terminal status in { Done }',
  '',
  '  action Close()',
  '',
  '  on Close {',
  '    require status == Open else reject "closed"',
  "    status' = Done",
  '  }',
  '',
  '  invariant known: status in { Open, Done }',
  '  compose invariant no-child: parent.status == Done implies parent.status != Open',
  '}',
  '',
].join('\n');
const REFUSED = LONE.replace('module lone', 'module refused').replace("    status' = Done", "    status' = true")
  .replace('  compose invariant no-child: parent.status == Done implies parent.status != Open\n', '  step property closes: (action == Close) implies post.status == Done\n');
const NO_CHILD = 'the machine has no attached child';

// PS5.2a: test/fixtures/m9/chat-ruled-out-plain.poly, read and copied to a temporary folder. Alone, Chat's never has
// a finding whose witness needs a Reply nothing sent; the configuration pair, the only one that includes Chat, rules it
// out, and there the never is vacuous.
const CHAT_SRC = readFileSync(join(ROOT, 'test', 'fixtures', 'm9', 'chat-ruled-out-plain.poly'), 'utf8');

// A trust scope over AC4's program (conformance/m5/orders.poly, copied): three policy `never` statements, held,
// violated (PL6503: after a reserve, a charge is allowed) and vacuous (no fee is compensable), with obligations between
// them, which are not properties. A second scope over a decision whose answer is Content: its `never` reads a value with
// no finite domain, so it is listed as not run (S149).
const ORDERS_SRC = readFileSync(join(ROOT, 'conformance', 'm5', 'orders.poly'), 'utf8');
const GUARD = [
  'module orders_guard',
  '',
  'policy guard {',
  '  scope "orders"',
  '  never no-fee-ever "No fee is allowed.": allow when effect.kind == "payment.fee"',
  '  obligation reserve-first "Charge only after reserve." machine {',
  '    states open, reserved',
  '    initial open',
  '    from open when effect.kind == "stock.reserve" -> reserved',
  '    deny in open when effect.kind == "payment.charge" reason "charge-before-reserve"',
  '    end open, reserved',
  '  }',
  '  never no-charge "No charge.": allow when effect.kind == "payment.charge"',
  '  obligation no-fee "No fee." rule {',
  '    when effect.kind == "payment.fee"',
  '    require false else deny',
  '  }',
  '  never fee-compensable "No compensable fee.": allow when effect.kind == "payment.fee" && effect.class == "compensable"',
  '}',
  '',
  // A second policy of the same scope in the same file: its never comes after guard's, in the order of the source.
  'policy extra {',
  '  scope "orders"',
  '  never extra-no-fee "No fee, from a second policy.": allow when effect.kind == "payment.fee"',
  '}',
  '',
].join('\n');
// A scope whose policy holds an obligation and no never: its properties are [].
const KIOSK = [
  'module kiosk',
  '',
  'machine Kiosk {',
  '  state { on : bool = false }',
  '  terminal on',
  '  action Print()',
  '  on Print {',
  '    require !on else reject "on"',
  "    on' = true",
  '    emit print(1)',
  '  }',
  '  effect print(n: 0..1) {',
  '    kind "kiosk.print"',
  '    labels { write:store }',
  '    class compensable',
  '  }',
  '}',
  '',
].join('\n');
const KIOSK_RULES = [
  'module kiosk_policy',
  '',
  'policy kiosk-rules {',
  '  scope "kiosk"',
  '  obligation print-ok "Printing is allowed." rule {',
  '    when effect.kind == "kiosk.print"',
  '    require true else deny',
  '  }',
  '}',
  '',
].join('\n');
const TAGGER = [
  'module tagger',
  '',
  'enum Status { New, Asking, Done }',
  '',
  'machine Tagger {',
  '  state { status : Status = New }',
  '  terminal status in { Done }',
  '',
  '  action Start(text: string check { "hi" })',
  '  action Answered(a: Content)',
  '  action Failed()',
  '',
  '  on Start(text) {',
  '    require status == New else reject "not-new"',
  "    status' = Asking",
  '    decide label(text)',
  '  }',
  '  on Answered(a) {',
  '    require status == Asking else reject "not-asking"',
  "    status' = Done",
  '    emit ship(1)',
  '  }',
  '  on Failed {',
  '    require status == Asking else reject "not-asking"',
  "    status' = Done",
  '  }',
  '',
  '  decision label(text: string) -> Content {',
  '    provider "jev"',
  '    labels { egress:external }',
  '    timeout 800ms',
  '    ok(r) -> Answered(a: r.answer)',
  '    failed -> Failed()',
  '  }',
  '',
  '  effect ship(n: 0..1) {',
  '    kind "goods.ship"',
  '    labels { write:store }',
  '    class irreversible',
  '  }',
  '}',
  '',
].join('\n');
const TAG_GUARD = [
  'module tag_policy',
  '',
  'policy tag-guard {',
  '  scope "tagger"',
  '  obligation no-ship-early "Ship only after a label." rule {',
  '    when effect.kind == "goods.ship"',
  '    require decision("label").taken else deny',
  '  }',
  '  never no-odd-label "Never ship on the label odd.": allow when effect.kind == "goods.ship" && decision("label").answer == "odd"',
  '}',
  '',
].join('\n');
const RUNTIME_ONLY = 'runtime-only: it reads a value with no finite domain (S149)';

// ── Running the command line ────────────────────────────────────────────────────────────────────────────────────────
const made = [];
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

function tmp(name) {
  const d = mkdtempSync(join(tmpdir(), `poly-s591-${name}-`));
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

function poly(args, cwd) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, env, timeout: 120_000 });
  return { status: r.status, out: r.stdout.toString('utf8'), err: r.stderr.toString('utf8') };
}

/** Each fixture is checked once in this process, as text and as JSON, and the results are shared by the tests. */
const runs = new Map();
function checked(name) {
  if (runs.has(name)) return runs.get(name);
  let dir; let target; let extra = [];
  if (name === 'policies') {
    dir = write(tmp(name), {
      'poly.json': JSON.stringify({ poly: '1', name: 's591-policies', modules: ['src/*.poly'] }),
      'src/orders.poly': ORDERS_SRC, 'src/guard.policy.poly': GUARD, 'src/tagger.poly': TAGGER, 'src/tag.policy.poly': TAG_GUARD,
      'src/kiosk.poly': KIOSK, 'src/kiosk.policy.poly': KIOSK_RULES,
    });
    target = dir;
  } else {
    // conf-bare is conf checked with --config bare: the configuration pair is not selected.
    const file = name === 'conf-bare' ? 'conf' : name;
    if (name === 'conf-bare') extra = ['--config', 'bare'];
    const src = { clean: CLEAN_SRC, broken: BROKEN_SRC, conf: CONF, chat: CHAT_SRC, lone: LONE, refused: REFUSED }[file];
    dir = write(tmp(name), { [`${file}.poly`]: src });
    target = join(dir, `${file}.poly`);
  }
  const text = poly(['check', target, '--no-cache', ...extra], dir);
  const js = poly(['check', target, '--no-cache', '--json', ...extra], dir);
  let json;
  try { json = JSON.parse(js.out); } catch (e) { assert.fail(`${name}: --json printed no JSON (${e.message}): ${js.out.slice(0, 400)} ${js.err.slice(0, 400)}`); }
  const r = { text: text.out.replace(/\r\n/g, '\n'), status: text.status, jsonStatus: js.status, json };
  runs.set(name, r);
  return r;
}

/** A lone file's report is the module's; a project's has `files`. */
const filesOf = (json) => json.files ?? [json];
const machine = (json, name) => { const m = filesOf(json).flatMap((f) => f.machines ?? []).find((x) => x.machine === name); assert.ok(m, `machine ${name} is in the report`); return m; };
const configuration = (json, name) => { const c = filesOf(json).flatMap((f) => f.configurations ?? []).find((x) => x.configuration === name); assert.ok(c, `configuration ${name} is in the report`); return c; };
const scope = (json, name) => { const s = filesOf(json).flatMap((f) => f.policies ?? []).find((x) => x.scope === name); assert.ok(s, `scope ${name} is in the report`); return s; };
const unitsOf = (json) => filesOf(json).flatMap((f) => [
  ...(f.machines ?? []).map((u) => [`machine ${u.machine}`, u]),
  ...(f.configurations ?? []).map((u) => [`configuration ${u.configuration}`, u]),
  ...(f.policies ?? []).map((u) => [`scope ${u.scope}`, u]),
]);

/** The unit's properties, after asserting the field is an array, so that its absence fails on an assertion. */
function props(unit, label) {
  assert.ok(Array.isArray(unit.properties), `${label} has properties, an array (S591, PT12.3a); it has ${JSON.stringify(unit.properties)}`);
  return unit.properties;
}

/** The line PT12.3a prints for a property. */
function line(p) {
  return `  property  ${p.name}  ${p.kind}  ${p.outcome}${p.outcome === 'finding' ? ` ${p.code}` : ''}${p.outcome === 'not-run' ? `, ${p.reason}` : ''}`;
}

/** The indented lines under the unit's stage line, up to the next line that is not indented. */
function block(text, header) {
  const lines = text.split('\n');
  const i = lines.findIndex((l) => l.startsWith(header));
  assert.ok(i >= 0, `the text has a stage line starting ${JSON.stringify(header)}`);
  const out = [];
  for (let j = i + 1; j < lines.length && lines[j].startsWith('  '); j++) out.push(lines[j]);
  return out;
}

/** The property lines of a block, after asserting they are its last lines and contiguous. */
function propertyLines(lines, label) {
  const at = lines.map((l, i) => (l.startsWith('  property  ') ? i : -1)).filter((i) => i >= 0);
  if (at.length) assert.deepEqual(at, at.map((_, k) => lines.length - at.length + k), `${label}: the property lines come after the unit's other lines, together`);
  return at.map((i) => lines[i]);
}

const P = (name, kind, outcome, extra = {}) => ({ name, kind, outcome, ...extra });

// ── Machines ────────────────────────────────────────────────────────────────────────────────────────────────────────
const CLEAN_EXPECTED = [
  P('settles', 'liveness', 'held'),
  P('done-means-settled', 'compose', 'held'),
  P('pinged-after-open', 'invariant', 'held'),
  P('no-notify-when-hurried', 'never', 'held'),
  P('checkout-from-open', 'step', 'held'),
  P('notify-once', 'path', 'held'),
  P('ping-twice', 'reject', 'held'),
];
const BROKEN_EXPECTED = [
  P('never-done', 'invariant', 'finding', { code: 'PL3001' }),
  P('hurry-finishes', 'step', 'finding', { code: 'PL3002' }),
  P('cancel-late', 'reject', 'finding', { code: 'PL3003' }),
  P('no-notify-path', 'path', 'finding', { code: 'PL4001' }),
  P('box-delivered', 'compose', 'finding', { code: 'PL5001' }),
  P('no-notify', 'never', 'finding', { code: 'PL3002' }),
  P('hurried-done', 'liveness', 'finding', { code: 'PL3301' }),
  P('checkout-from-done', 'step', 'vacuous'),
];

test('S591, PT12.3a: a CLEAN machine lists each of its properties of the seven kinds by name, held, in the order of the source', { timeout: 180_000 }, () => {
  const r = checked('clean');
  assert.deepEqual([r.json.verdict, r.jsonStatus], ['CLEAN', 0], 'the fixture checks CLEAN, exit 0');
  assert.deepEqual(props(machine(r.json, 'Order'), 'machine Order'), CLEAN_EXPECTED);
  // PT12.3a: a machine with no property has "properties": [].
  assert.deepEqual(props(machine(r.json, 'Shipment'), 'machine Shipment'), []);
});

test('S591, PT12.3a: a machine lists each property once, with the code of its finding or as vacuous, in the order of the source, not the order of the findings', { timeout: 180_000 }, () => {
  const r = checked('broken');
  assert.deepEqual(props(machine(r.json, 'Order'), 'machine Order'), BROKEN_EXPECTED);
  assert.deepEqual(props(machine(r.json, 'Shipment'), 'machine Shipment'), []);
});

// ── Configurations ──────────────────────────────────────────────────────────────────────────────────────────────────
const PAIR_OWN = [
  P('not-both-full', 'invariant', 'finding', { code: 'PL5401' }),
  P('x-full', 'liveness', 'finding', { code: 'PL3301' }),
  P('in-range', 'invariant', 'held'),
];
const pairNevers = (i) => [
  P(`${i}.no-tick-when-full`, 'never', 'vacuous'),
  P(`${i}.no-tick-from-one`, 'never', 'finding', { code: 'PL3002' }),
  P(`${i}.no-tick-from-zero`, 'never', 'held'),
];
test('S591, PT12.3a: a configuration lists its own properties in source order, then each instance\'s never as <instance>.<never>, instances in declaration order', { timeout: 180_000 }, () => {
  const r = checked('conf');
  // Amendment 1, Order: the configuration's own properties (the liveness property between the invariants, as
  // declared), then y's never statements (y is declared before x), then x's, each in Counter's source order.
  assert.deepEqual(props(configuration(r.json, 'pair'), 'configuration pair'), [...PAIR_OWN, ...pairNevers('y'), ...pairNevers('x')]);
  // A configuration with no property, over a machine with none, has "properties": [].
  assert.deepEqual(props(configuration(r.json, 'bare'), 'configuration bare'), []);
  // The machines: Counter's never statements on its own graph, and Plain with none.
  assert.deepEqual(props(machine(r.json, 'Counter'), 'machine Counter'), [
    P('no-tick-when-full', 'never', 'vacuous'),
    P('no-tick-from-one', 'never', 'finding', { code: 'PL3002' }),
    P('no-tick-from-zero', 'never', 'held'),
  ]);
  assert.deepEqual(props(machine(r.json, 'Plain'), 'machine Plain'), []);
});

test('S591, PT12.3a: a configuration left out by --config is listed as not run, as before, and its properties are not listed one by one', { timeout: 180_000 }, () => {
  const r = checked('conf-bare');
  // As before S591: pair is not selected, and the text says so on its own line.
  assert.deepEqual(r.json.notSelected, ['pair'], 'pair is listed as not selected');
  assert.ok(r.text.split('\n').includes('configuration pair: not run (not selected with --config)'), r.text);
  // No entry of the report and no line of the text lists pair's properties.
  const pairNames = [...PAIR_OWN, ...pairNevers('y'), ...pairNevers('x')].map((p) => p.name);
  for (const [label, u] of unitsOf(r.json)) {
    const names = props(u, label).map((p) => p.name);
    for (const n of pairNames) assert.ok(!names.includes(n), `${label} does not list ${n}`);
  }
  assert.deepEqual(props(configuration(r.json, 'bare'), 'configuration bare'), []);
  for (const l of r.text.split('\n').filter((x) => x.startsWith('  property  '))) {
    assert.ok(!pairNames.includes(l.split('  ')[2]), `no property line of the unselected configuration: ${l}`);
  }
  assert.deepEqual(propertyLines(block(r.text, 'configuration pair: '), 'configuration pair'), []);
  // The machines still list their own properties.
  assert.deepEqual(props(machine(r.json, 'Counter'), 'machine Counter').map((p) => p.name), ['no-tick-when-full', 'no-tick-from-one', 'no-tick-from-zero']);
});

// ── Properties no stage checked ─────────────────────────────────────────────────────────────────────────────────────
test('S591, PT12.3a: a compose invariant of a machine with no attached child is not-run, with the reason the machine has no attached child', { timeout: 180_000 }, () => {
  const r = checked('lone');
  // Before S591 the machine has no composition stage, run or not run: no stage checks no-child.
  assert.ok(!machine(r.json, 'Ticket').stages.some((s) => s.stage === 'composition'), 'Ticket has no composition stage');
  // Amendment 2: the listing changes no verdict. CLEAN, exit 0, as before S591, with the not-run property shown.
  assert.deepEqual([r.json.verdict, r.json.exit, r.status, r.jsonStatus, machine(r.json, 'Ticket').verdict], ['CLEAN', 0, 0, 0, 'CLEAN']);
  assert.deepEqual(verdictLines(r.text), ['verdict: CLEAN (exit 0)  lone.Ticket  over 2 states; kernel assumptions K7']);
  assert.deepEqual(props(machine(r.json, 'Ticket'), 'machine Ticket'), [
    P('known', 'invariant', 'held'),
    P('no-child', 'compose', 'not-run', { reason: NO_CHILD }),
  ]);
  assert.deepEqual(propertyLines(block(r.text, 'Ticket: '), 'Ticket'), [
    '  property  known  invariant  held',
    `  property  no-child  compose  not-run, ${NO_CHILD}`,
  ]);
});

test('S591, PT12.3a: each property of a machine refused at stage 0 is not-run, with that refusal', { timeout: 180_000 }, () => {
  const r = checked('refused');
  const t = machine(r.json, 'Ticket');
  // As before S591: REFUSED, exit 2, and the later stages not run with one reason, the refusal.
  assert.deepEqual([r.json.verdict, r.status, t.verdict], ['REFUSED', 2, 'REFUSED']);
  const reasons = [...new Set(t.stages.filter((s) => s.status === 'not-run').map((s) => s.reason))];
  assert.equal(reasons.length, 1, JSON.stringify(t.stages));
  const [refusal] = reasons;
  assert.ok(refusal, 'the refusal has a reason');
  assert.deepEqual(props(t, 'machine Ticket'), [
    P('known', 'invariant', 'not-run', { reason: refusal }),
    P('closes', 'step', 'not-run', { reason: refusal }),
  ]);
  assert.deepEqual(propertyLines(block(r.text, 'Ticket: '), 'Ticket'), [
    `  property  known  invariant  not-run, ${refusal}`,
    `  property  closes  step  not-run, ${refusal}`,
  ]);
});

test('S591, PT12.3a, PS5.2a: a machine\'s never finding that every configuration including the machine ruled out is ruled-out', { timeout: 180_000 }, () => {
  const r = checked('chat');
  assert.deepEqual(props(machine(r.json, 'Chat'), 'machine Chat'), [P('free-when-closed', 'never', 'ruled-out')]);
  assert.deepEqual(props(machine(r.json, 'App'), 'machine App'), []);
  // In the configuration that ruled it out, the instance's never is vacuous (it is listed under vacuous there).
  assert.deepEqual(props(configuration(r.json, 'pair'), 'configuration pair'), [P('chat.free-when-closed', 'never', 'vacuous')]);
});

// ── Trust scopes ────────────────────────────────────────────────────────────────────────────────────────────────────
const GUARD_EXPECTED = [
  P('guard.no-fee-ever', 'policy-never', 'held'),
  P('guard.no-charge', 'policy-never', 'finding', { code: 'PL6503' }),
  P('guard.fee-compensable', 'policy-never', 'vacuous'),
  P('extra.extra-no-fee', 'policy-never', 'held'),
];
const TAG_EXPECTED = [P('tag-guard.no-odd-label', 'policy-never', 'not-run', { reason: RUNTIME_ONLY })];

test('S591, PT12.3a: a trust scope lists each policy never as <policy>.<never>, kind policy-never, held, finding, vacuous or not run with its reason, and [] with none', { skip: axionSkip, timeout: 180_000 }, () => {
  const r = checked('policies');
  // No obligation is listed: only the never statements, in the order of the source, guard's before extra's.
  assert.deepEqual(props(scope(r.json, 'orders'), 'scope orders'), GUARD_EXPECTED);
  assert.deepEqual(props(scope(r.json, 'tagger'), 'scope tagger'), TAG_EXPECTED);
  // Amendment 1: a scope with no never statement has "properties": [].
  assert.deepEqual(props(scope(r.json, 'kiosk'), 'scope kiosk'), []);
  assert.deepEqual(props(machine(r.json, 'Kiosk'), 'machine Kiosk'), []);
  // The machines the scopes govern declare no property.
  assert.deepEqual(props(machine(r.json, 'Order'), 'machine Order'), []);
  assert.deepEqual(props(machine(r.json, 'Tagger'), 'machine Tagger'), []);
});

// ── One outcome per property ────────────────────────────────────────────────────────────────────────────────────────
test('S591, PT12.3a: every property has exactly one outcome, is listed once, a finding carries the code of its first finding, and a CLEAN holds only held, ruled-out and unchecked not-run properties', { timeout: 300_000 }, () => {
  const names = ['clean', 'broken', 'conf', 'conf-bare', 'chat', 'lone', 'refused', ...(axionSkip ? [] : ['policies'])];
  // Amendment 2: a property under its unit's vacuous or notRun keeps the verdict INCONCLUSIVE at best; a CLEAN lists
  // properties that held, were ruled out, or are not-run with no notRun entry (no stage checks them).
  const listed = (u, p) => (u.vacuous ?? []).some((v) => v.property === p.name) || (u.notRun ?? []).some((v) => v.property === p.name);
  const allowed = (u, p) => p.outcome === 'held' || p.outcome === 'ruled-out' || (p.outcome === 'not-run' && !listed(u, p));
  const rule = (verdict, pairs, at) => {
    if (verdict === 'CLEAN') assert.deepEqual(pairs.filter(([u, p]) => !allowed(u, p)).map(([, p]) => p), [], `${at} is CLEAN, so each property held, was ruled out, or is checked by no stage`);
    if (pairs.some(([u, p]) => listed(u, p))) assert.notEqual(verdict, 'CLEAN', `${at} has a property under vacuous or notRun, so it is not CLEAN`);
  };
  for (const n of names) {
    const json = checked(n).json;
    for (const f of filesOf(json)) {
      const units = [...(f.machines ?? []), ...(f.configurations ?? []), ...(f.policies ?? [])];
      rule(f.verdict, units.flatMap((u) => props(u, `${n}: ${f.file}`).map((p) => [u, p])), `${n}: ${f.file}`);
    }
    for (const [label, u] of unitsOf(json)) {
      const ps = props(u, `${n}: ${label}`);
      rule(u.verdict, ps.map((p) => [u, p]), `${n}: ${label}`);
      const seen = new Set();
      for (const p of ps) {
        const at = `${n}: ${label}: ${p.name}`;
        assert.equal(typeof p.name, 'string', at);
        assert.ok(!seen.has(p.name), `${at} is listed once`);
        seen.add(p.name);
        assert.ok(KINDS.includes(p.kind), `${at}: kind ${p.kind}`);
        assert.ok(OUTCOMES.includes(p.outcome), `${at}: outcome ${p.outcome}`);
        const keys = ['name', 'kind', 'outcome', ...(p.outcome === 'finding' ? ['code'] : []), ...(p.outcome === 'not-run' ? ['reason'] : [])];
        assert.deepEqual(Object.keys(p).sort(), keys.sort(), `${at}: its fields`);
        const findings = (u.diagnostics ?? []).filter((d) => d.severity === 'finding' && d.property === p.name);
        if (p.outcome === 'finding') {
          assert.match(p.code, /^PL\d{4}$/, at);
          assert.ok(findings.length > 0, `${at}: a finding outcome has a finding`);
          assert.equal(p.code, findings[0].code, `${at}: the code of its first finding`);
        }
        const vac = (u.vacuous ?? []).some((v) => v.property === p.name);
        assert.equal(p.outcome === 'vacuous', vac, `${at}: vacuous exactly when listed under vacuous`);
        // Amendment 1: a property listed as not run is not-run with that reason; one no stage checked is not-run too,
        // with the reason its stage did not run, so not-run does not imply a notRun entry.
        const nr = (u.notRun ?? []).find((v) => v.property === p.name);
        if (nr) assert.deepEqual([p.outcome, p.reason], ['not-run', nr.reason], `${at}: listed as not run, with its reason`);
        if (p.outcome === 'not-run') assert.ok(typeof p.reason === 'string' && p.reason.length > 0, `${at}: not-run with a reason`);
      }
    }
  }
});

// ── The text ────────────────────────────────────────────────────────────────────────────────────────────────────────
test('S591, PT12.3a: the text prints one property line per machine property under its stage line, after its other lines', { timeout: 180_000 }, () => {
  const clean = checked('clean');
  assert.deepEqual(propertyLines(block(clean.text, 'Order: '), 'clean Order'), CLEAN_EXPECTED.map(line));
  assert.deepEqual(propertyLines(block(clean.text, 'Shipment: '), 'clean Shipment'), []);
  // The exact form, written out once: two spaces between fields, the code after a space.
  assert.ok(clean.text.split('\n').includes('  property  settles  liveness  held'), 'the line of a held liveness property');
  const broken = checked('broken');
  const lines = block(broken.text, 'Order: ');
  assert.deepEqual(propertyLines(lines, 'broken Order'), BROKEN_EXPECTED.map(line));
  assert.ok(lines.includes('  property  never-done  invariant  finding PL3001'), 'the line of an invariant with a finding');
  // The vacuous line is printed as before, above the property lines.
  assert.ok(lines.includes('  vacuous: checkout-from-done, its antecedent action == Checkout && pre.status == Done is never true (PT12.3)'), lines.join('\n'));
});

test('S591, PT12.3a: the text prints a configuration\'s property lines under its stage line, in the JSON\'s order, and none for a configuration with no property', { timeout: 180_000 }, () => {
  const r = checked('conf');
  const lines = block(r.text, 'configuration pair: ');
  assert.deepEqual(propertyLines(lines, 'configuration pair'), props(configuration(r.json, 'pair'), 'configuration pair').map(line));
  for (const l of ['  property  not-both-full  invariant  finding PL5401', '  property  x-full  liveness  finding PL3301', '  property  in-range  invariant  held',
    '  property  x.no-tick-from-one  never  finding PL3002', '  property  y.no-tick-when-full  never  vacuous', '  property  y.no-tick-from-zero  never  held']) {
    assert.ok(lines.includes(l), `${l}\n${lines.join('\n')}`);
  }
  // The vacuous lines are printed as before.
  for (const i of ['y', 'x']) assert.ok(lines.includes(`  vacuous: ${i}.no-tick-when-full, its antecedent never no-tick-when-full: its while holds, and no action that can emit tick (Inc) is taken from such a state is never true (PT12.3)`), i);
  assert.deepEqual(propertyLines(block(r.text, 'configuration bare: '), 'configuration bare'), []);
  assert.deepEqual(propertyLines(block(r.text, 'Plain: '), 'Plain'), []);
  assert.deepEqual(propertyLines(block(r.text, 'Counter: '), 'Counter'), [
    '  property  no-tick-when-full  never  vacuous',
    '  property  no-tick-from-one  never  finding PL3002',
    '  property  no-tick-from-zero  never  held',
  ]);
});

test('S591, PT12.3a: the text prints a ruled-out never under its machine and the vacuous instance never under the configuration', { timeout: 180_000 }, () => {
  const r = checked('chat');
  assert.deepEqual(propertyLines(block(r.text, 'Chat: '), 'Chat'), ['  property  free-when-closed  never  ruled-out']);
  assert.deepEqual(propertyLines(block(r.text, 'App: '), 'App'), []);
  const pair = block(r.text, 'configuration pair: ');
  assert.deepEqual(propertyLines(pair, 'configuration pair'), ['  property  chat.free-when-closed  never  vacuous']);
  assert.ok(pair.includes('  vacuous: chat.free-when-closed, its antecedent never free-when-closed: its while holds, and no action that can emit send (Reply) is taken from such a state is never true (PT12.3)'), pair.join('\n'));
});

test('S591, PT12.3a: the text prints a scope\'s property lines under its stage line, a not-run one with its reason, and the not run: line as before', { skip: axionSkip, timeout: 180_000 }, () => {
  const r = checked('policies');
  const orders = block(r.text, 'scope "orders" (guard, extra): ');
  assert.deepEqual(propertyLines(orders, 'scope orders'), [
    '  property  guard.no-fee-ever  policy-never  held',
    '  property  guard.no-charge  policy-never  finding PL6503',
    '  property  guard.fee-compensable  policy-never  vacuous',
    '  property  extra.extra-no-fee  policy-never  held',
  ]);
  assert.deepEqual(propertyLines(block(r.text, 'scope "kiosk" (kiosk-rules): '), 'scope kiosk'), []);
  assert.ok(orders.includes('  vacuous: guard.fee-compensable, no proposal of the program satisfies its condition (S113, S149)'), orders.join('\n'));
  const tagger = block(r.text, 'scope "tagger" (tag-guard): ');
  assert.ok(tagger.includes(`  not run: tag-guard.no-odd-label, ${RUNTIME_ONLY}`), tagger.join('\n'));
  assert.deepEqual(propertyLines(tagger, 'scope tagger'), [`  property  tag-guard.no-odd-label  policy-never  not-run, ${RUNTIME_ONLY}`]);
});

// ── The schema ──────────────────────────────────────────────────────────────────────────────────────────────────────
test('S591, PT12.3a: schemas/check.output.json states properties on the entries of machines, configurations and policies', () => {
  // The schema is published from the command registry by scripts/publish-schemas.mjs; test/agent-registry.test.mjs
  // keeps the two equal, so this reads the published file.
  const schema = JSON.parse(readFileSync(join(ROOT, 'schemas', 'check.output.json'), 'utf8'));
  const file = schema.properties.files.items.properties;
  const stated = (entry, what) => {
    const f = entry?.items?.properties?.properties;
    assert.ok(f, `the schema states properties on each entry of ${what} (S591, PT12.3a)`);
    assert.equal(f.type, 'array', `${what}[].properties is an array`);
    for (const k of ['name', 'kind', 'outcome']) assert.ok(f.items?.properties?.[k], `${what}[].properties[] states ${k}`);
  };
  // Amendment 1: the schema describes the entries of configurations and policies with the same field.
  for (const k of ['machines', 'configurations', 'policies']) stated(file[k], k);
});

// ── What does not change ────────────────────────────────────────────────────────────────────────────────────────────
// The diagnostics each unit records before S591, as `code property line`: S591 changes none of them.
const BROKEN_DIAGNOSTICS = {
  Shipment: [],
  Order: ['PL3002 hurry-finishes 83', 'PL3002 no-notify 87', 'PL3001 never-done 82', 'PL3003 cancel-late 84', 'PL3301 hurried-done 88', 'PL4001 no-notify-path 85', 'PL5001 box-delivered 86'],
};
const CONF_DIAGNOSTICS = {
  Counter: ['PL3002 no-tick-from-one 26'],
  Plain: [],
  pair: ['PL5401 not-both-full 45', 'PL3301 x-full 46', 'PL3002 y.no-tick-from-one 26', 'PL3002 x.no-tick-from-one 26'],
  bare: [],
};
const diagOf = (u) => (u.diagnostics ?? []).map((d) => `${d.code} ${d.property ?? ''} ${d.at?.line ?? ''}`);
/** The verdict line and its instance lines: from `verdict:` up to the `engines:` line. */
const verdictLines = (text) => {
  const l = text.split('\n');
  const i = l.findIndex((x) => x.startsWith('verdict: '));
  assert.ok(i >= 0, `the text has a verdict line:\n${text}`);
  const j = l.findIndex((x, k) => k > i && x.startsWith('engines: '));
  // A missing engines line would make slice(i, -1) drop the last line silently; it fails here instead.
  assert.ok(j > i, `an engines: line follows the verdict line:\n${text}`);
  return l.slice(i, j);
};

test('S591, PT12.3a: no verdict, exit code, diagnostic, verdict line or instance line changes; a CLEAN program stays CLEAN, with the property lines added', { timeout: 300_000 }, () => {
  // First what S591 must not change, which holds before the code as after it.
  const clean = checked('clean');
  assert.deepEqual([clean.json.verdict, clean.json.exit, clean.status, clean.jsonStatus], ['CLEAN', 0, 0, 0]);
  assert.deepEqual(verdictLines(clean.text), [
    'verdict: CLEAN (exit 0)  clean.Shipment  over Void.reason ∈ {"parent-terminal"}; 4 states; kernel assumptions K7',
    '         clean.Order  over 13 states; 20 joint states with its attached children; kernel assumptions K1, K2, K3, K7, K9',
  ]);
  assert.deepEqual(clean.json.machines.map((m) => [m.machine, m.verdict, diagOf(m)]), [['Shipment', 'CLEAN', []], ['Order', 'CLEAN', []]]);
  const broken = checked('broken');
  assert.deepEqual([broken.json.verdict, broken.status, broken.jsonStatus], ['FINDINGS', 1, 1]);
  assert.deepEqual(Object.fromEntries(broken.json.machines.map((m) => [m.machine, diagOf(m)])), BROKEN_DIAGNOSTICS);
  assert.deepEqual(verdictLines(broken.text), [
    'verdict: FINDINGS (exit 1)  broken.Shipment  over Void.reason ∈ {"parent-terminal"}; 4 states; kernel assumptions K7',
    '         broken.Order  over 13 states; 20 joint states with its attached children; kernel assumptions K1, K2, K3, K7, K9',
  ]);
  const conf = checked('conf');
  assert.deepEqual([conf.json.verdict, conf.status, conf.jsonStatus], ['FINDINGS', 1, 1]);
  assert.deepEqual(Object.fromEntries([...conf.json.machines.map((m) => [m.machine, diagOf(m)]), ...conf.json.configurations.map((c) => [c.configuration, diagOf(c)])]), CONF_DIAGNOSTICS);
  const chat = checked('chat');
  assert.deepEqual([chat.json.verdict, chat.status, chat.jsonStatus], ['INCONCLUSIVE', 2, 2]);
  assert.deepEqual(chat.json.machines.find((m) => m.machine === 'Chat').ruledOut?.map((x) => x.property), ['free-when-closed']);
  // Then what S591 adds: the property lines, which are the only lines the text gains under the stage lines.
  const added = clean.text.split('\n').filter((l) => l.startsWith('  property  '));
  assert.deepEqual(added, CLEAN_EXPECTED.map(line), 'a CLEAN program is CLEAN with the property lines added');
});
