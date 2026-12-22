// S599 (PT5, "Emit without state change (S33)", "A step that only sends (S599)"; decisions-v1.9.md, S599): polyrun's
// check-effects reports identity-accept-emits for an accepted, state-preserving step that produces any intent, a send
// included, by its own rule. poly reads that report through S63: when poly-ref finds the step accepted, its state
// unchanged and every intent a send, the two engines agree, and the effects stage records a note, not PL2501 and not
// PL4002. A state-preserving step that emits an effect, arms a timer or spawns a child stays PL4002, with or without a
// send beside it. Written from the specification alone (rule 7a).
//
// Every machine under test has an effect and a path property, so that polyrun's check-effects runs (S33, M3-2). The
// path property counts only k.ping, which each machine emits once, on the step that sets busy; the state-preserving
// step of a reverse case emits k.echo, which no property counts, so its only finding is the PL4002 under test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { checkFile, render } from '@poly/check';
import { BUILD } from './helpers.mjs';

const OUT = join(BUILD, 's599');

const write = (name, src) => {
  const dir = join(OUT, 'sources');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, name);
  writeFileSync(file, src);
  return file;
};

// The receiver of the sends: its own check is clean (PS5.6: told is terminal, and No reaches it).
const CLIENT = `machine Client {
  state { told: bool = false }
  terminal told == true
  action No()
  on No { told' = true }
}
`;

// An attached child with a creation action (S43), for the spawn cases (PT6.4).
const WORKER = `machine Worker {
  state { started: bool = false }
  terminal started == true
  action Start()
  on Start { started' = true }
}
`;

const PING = `  path property ping-once: count("k.ping") <= 1
  effect ping(n: 0..1) {
    kind "k.ping"
    labels { exec }
  }
  effect echo() {
    kind "k.echo"
    labels { exec }
  }
`;

/**
 * A server whose Go sets busy and emits k.ping once; once busy, the action `name` is accepted and leaves the state
 * unchanged, doing `body`. `from` gives the action a Ref<Client> parameter, for the bodies that send.
 */
const reverse = (mod, { name, body, from = false, timer = false, spawn = false }) => `module ${mod}
${from ? CLIENT : ''}${spawn ? WORKER : ''}
service machine Server {
  state {
    busy  : bool = false
    fired : bool = false
  }
  action Go()
  action ${name}(${from ? 'from: Ref<Client>' : ''})
${timer ? '  action Tick()\n' : ''}
  on Go {
    require !busy else reject "busy"
    busy' = true
    emit ping(1)
  }
  on ${name}${from ? '(from)' : ''} {
${from ? '    require from != none else reject "no-sender"\n' : ''}    require busy == true else reject "idle"
    ${body}
  }
${timer ? "  on Tick { fired' = true }\n" : ''}
${PING}}
`;

const server = (r) => r.machines.find((m) => m.machine === 'Server');
const effectsStage = (m) => m.stages.find((s) => s.stage === 'effects');
const notesOf = (stage) => [...(stage.notes ?? []), ...(stage.note ? [stage.note] : [])];
const codesOf = (m) => m.diagnostics.map((d) => d.code);
const S599_NOTE = /only intents are sends/;

// ---------------------------------------------------------------------------------------------------------------
// 1. A step that only sends: an agreement, recorded as a note.
// ---------------------------------------------------------------------------------------------------------------

const SEND_ONLY = `module sendonly
${CLIENT}
service machine Server {
  state { busy: bool = false }
  action Ask(from: Ref<Client>)

  on Ask(from) {
    require from != none else reject "no-sender"
    if busy {
      send from <- No()
    } else {
      busy' = true
      emit ping(1)
    }
  }
${PING}}
`;

test('S599: an accepted step that only sends and leaves the state unchanged is neither PL2501 nor PL4002, the machine is CLEAN, and the effects stage notes the agreement', async () => {
  const r = await checkFile(write('send-only.poly', SEND_ONLY), { root: OUT });
  const m = server(r);
  assert.ok(m, render(r));
  const stage = effectsStage(m);
  assert.ok(stage, render(r));
  // S33: polyrun's check-effects ran, so its report was read.
  assert.match(stage.engine ?? '', /polyrun/, render(r));
  assert.ok(!codesOf(m).includes('PL2501'), `no PL2501\n${render(r)}`);
  assert.ok(!codesOf(m).includes('PL4002'), `no PL4002 (S63)\n${render(r)}`);
  assert.equal(m.verdict, 'CLEAN', render(r));
  assert.equal(r.machines.find((x) => x.machine === 'Client')?.verdict, 'CLEAN', render(r));
  assert.equal(r.verdict, 'CLEAN', render(r));
  // PT5 (S599): the note names the step; match its stable words, not the whole text.
  const note = notesOf(stage).find((n) => /identity-accept-emits/.test(n));
  assert.ok(note, `a note on polyrun's identity-accept-emits: ${JSON.stringify(notesOf(stage))}`);
  assert.match(note, /polyrun reports identity-accept-emits at/);
  assert.match(note, /Ask/);
  assert.match(note, /a step whose only intents are sends/);
  assert.match(note, /not counted \(S63\)/);
  assert.match(note, /confirmed by poly-ref/);
});

// PT5 (S599): "a send-only example may stand in front of another action's real one; poly-ref's own PL4002 for that
// action stands". Beyond the decisions list, taken from the same paragraph: whichever example polyrun prints, the
// result is one PL4002, on Echo, and no PL2501.
test('S599: beside a step that only sends, another action that emits without a state change is still PL4002, and Ask is not', async () => {
  const src = SEND_ONLY.replace('  action Ask(from: Ref<Client>)\n', '  action Ask(from: Ref<Client>)\n  action Echo()\n')
    .replace('\n  path property', '\n  on Echo {\n    require busy == true else reject "idle"\n    emit echo()\n  }\n  path property');
  assert.notEqual(src, SEND_ONLY);
  const r = await checkFile(write('send-only-beside-echo.poly', src), { root: OUT });
  const m = server(r);
  assert.ok(m, render(r));
  assert.match(effectsStage(m)?.engine ?? '', /polyrun/, render(r));
  assert.ok(!codesOf(m).includes('PL2501'), `no PL2501\n${render(r)}`);
  const idle = m.diagnostics.filter((d) => d.code === 'PL4002');
  assert.deepEqual(idle.map((d) => d.property), ['Echo'], render(r));
});

// ---------------------------------------------------------------------------------------------------------------
// 2. The reverse cases: a state-preserving step with an effect, a timer or a child intent stays PL4002 (S33), also
// when the same step sends a message. Each was PL4002 before S599 (S33, and S63's "an effect beside it still is"),
// so each is a guard.
// ---------------------------------------------------------------------------------------------------------------

const REVERSE = [
  { title: 'emits an effect', mod: 'revemit', name: 'Echo', body: 'emit echo()' },
  { title: 'arms a timer', mod: 'revtimer', name: 'Rearm', body: 'after 5s -> Tick() as t', timer: true },
  { title: 'spawns a child', mod: 'revspawn', name: 'Respawn', body: 'spawn Worker as w -> Start()', spawn: true },
];

for (const c of REVERSE) {
  for (const send of [false, true]) {
    const label = send ? `${c.title} and also sends a message` : c.title;
    test(`S599 guard (PL4002 before S599): a state-preserving accepted step that ${label} is PL4002 naming its action, not PL2501`, async () => {
      const body = send ? `send from <- No()\n    ${c.body}` : c.body;
      const src = reverse(`${c.mod}${send ? 'send' : ''}`, { ...c, body, from: send });
      const r = await checkFile(write(`${c.mod}${send ? '-send' : ''}.poly`, src), { root: OUT });
      const m = server(r);
      assert.ok(m, `the source checks\n${render(r)}`);
      assert.match(effectsStage(m)?.engine ?? '', /polyrun/, render(r));
      assert.ok(!codesOf(m).includes('PL2501'), `no PL2501\n${render(r)}`);
      const idle = m.diagnostics.filter((d) => d.code === 'PL4002');
      assert.ok(idle.some((d) => d.property === c.name), `PL4002 on ${c.name}\n${render(r)}`);
      assert.ok(!notesOf(effectsStage(m)).some((n) => S599_NOTE.test(n)), `no send-only note\n${render(r)}`);
    });
  }
}

// ---------------------------------------------------------------------------------------------------------------
// 3. A guard: state-preserving steps that emit nothing check as before.
// ---------------------------------------------------------------------------------------------------------------

test('S599 guard: a program whose state-preserving steps emit nothing checks CLEAN, with no PL2501, no PL4002 and no send-only note', async () => {
  // Mark is accepted in every state and, once fired, leaves the state unchanged and produces no intent. Go sends
  // only on the step that sets busy.
  const src = `module quiet
${CLIENT}
service machine Server {
  state {
    busy  : bool = false
    fired : bool = false
  }
  action Go(from: Ref<Client>)
  action Mark()

  on Go(from) {
    require from != none else reject "no-sender"
    require !busy else reject "busy"
    busy' = true
    emit ping(1)
    send from <- No()
  }
  on Mark { fired' = true }
${PING.replace(/  effect echo\(\) \{[\s\S]*?\n  \}\n/, '')}}
`;
  const r = await checkFile(write('quiet.poly', src), { root: OUT });
  const m = server(r);
  assert.ok(m, render(r));
  const stage = effectsStage(m);
  assert.match(stage?.engine ?? '', /polyrun/, render(r));
  assert.ok(!codesOf(m).includes('PL2501'), `no PL2501\n${render(r)}`);
  assert.ok(!codesOf(m).includes('PL4002'), `no PL4002\n${render(r)}`);
  assert.equal(m.verdict, 'CLEAN', render(r));
  assert.equal(r.verdict, 'CLEAN', render(r));
  assert.ok(!notesOf(stage).some((n) => S599_NOTE.test(n)), JSON.stringify(notesOf(stage)));
});
