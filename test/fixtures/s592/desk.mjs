// S592 (PT9.2, PT34.4): the store test/s592-one-decision.test.mjs reads, built through the runtime on a store file with a
// ledger signer, signed heads and an anchor, so `poly journal verify` vouches for each run and `poly report risks`
// counts it. Built as test/fixtures/s586/risk-desk.mjs builds the desk's store; one admission serves every test.
import { copyFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { admit } from '@poly/check';
import { load } from '@poly/runtime';
import { ROOT } from '../../helpers.mjs';
import { approveAs, handleWith, makeKey, project, signPolicies } from '../../runtime-helpers.mjs';

const FIX = join(ROOT, 'test', 'fixtures', 's592');
export const T0 = 1_790_000_000_000; // 2026-09-21T14:13:20Z
export const ESCALATION_TIMEOUT_MS = 600_000;

// Each run and the path of its one call (PT9.2, S592):
//   noteDirect     allowed, one event;
//   wireDirect     denied by s592-desk.no-wire, one event;
//   noteRechecked  allowed, rechecked once (S147, the worker's isStale says so once), allowed again, then run;
//   noteStale      allowed and rechecked twice (isStale always says so), allowed a third time, then denied
//                  stale-allow (S147, amendment 1 of S592);
//   approved       escalated by s592-desk.refund-reviewed, approved by PERSON, allowed on the re-proposal;
//   timedOut       escalated, then denied escalation-timeout;
//   open           escalated and still open at the end;
//   approvedDenied escalated, the till frozen while it waits, approved, denied on the re-proposal by
//                  s592-desk.no-refund-while-frozen.
// The till is frozen last: every earlier allow of the scope records the till's seq (finding 35), so a freeze before
// one of them started would recheck it (S147), and a refund proposed after the freeze is denied at once, the deny
// behind its escalation replacing it (PS8.3). The escalation left open is proposed before the freeze, and the clock
// moves less than the timeout after it.
export const RUNS = {
  till: 'till', noteDirect: 'n-direct', wireDirect: 'w-direct', noteRechecked: 'n-rechecked',
  noteStale: 'n-stale', approved: 'r-approved', timedOut: 'r-timeout', open: 'r-open', approvedDenied: 'r-approved-denied',
};

/** Admits the desk, runs RUNS through the runtime on a store file, signs every head and publishes an anchor. */
export async function s592Scenario({ name = 's592-desk' } = {}) {
  const key = makeKey(name);
  const dir = project(name, [], key, 'test-s592');
  writeFileSync(join(dir, 'src', 'desk.poly'), readFileSync(join(FIX, 'desk.poly'), 'utf8'));
  writeFileSync(join(dir, 'src', 'desk.policy.poly'), readFileSync(join(FIX, 'desk.policy.poly'), 'utf8'));
  await signPolicies(dir);
  const admitted = await admit(dir);
  const build = join(dir, '.poly', 'build');
  const certificate = join(dir, 'certificate.json');
  copyFileSync(admitted.certificatePath, certificate);
  const signer = makeKey(`${name}-ledger`);
  const db = join(dir, 'store.db');
  for (const f of [db, `${db}-wal`, `${db}-shm`, `${db}.lock.db`]) rmSync(f, { force: true });
  let t = T0;
  const clock = { now: () => t, advance: (ms) => { t += ms; } };
  let staleOnce = true;
  const rt = await load(build, {
    certificate: admitted.certificatePath, trust: { [key.id]: key.publicKey }, now: clock.now,
    store: { sqlite: db }, ledger: { keyId: signer.id, privateKeyPem: readFileSync(signer.file, 'utf8') },
    gate: { escalationTimeoutMs: ESCALATION_TIMEOUT_MS },
    worker: { isStale: (row) => { if (row.instance_id === RUNS.noteStale) return true; if (row.instance_id === RUNS.noteRechecked && staleOnce) { staleOnce = false; return true; } return false; } },
  });
  const calls = [];
  try {
    for (const kind of ['s592.note', 's592.wire', 's592.refund']) handleWith(rt, kind, (_p, _c, ctx) => { calls.push(ctx.instanceId); return 'ok'; });
    const go = async (machine, id) => { await rt.create(`s592desk.${machine}`, { id }); await rt.dispatch(id, 'Go'); };
    const settle = async (n = 8) => { for (let k = 0; k < n; k++) { clock.advance(1_000); await rt.worker.tick(); } };
    const intentOf = async (id) => (await rt.outbox(id))[0].intent_id;
    await rt.create('s592desk.Till', { id: RUNS.till });
    await go('Note', RUNS.noteDirect);
    await go('Wire', RUNS.wireDirect);
    await settle();
    await go('Note', RUNS.noteRechecked);
    await settle();
    await go('Note', RUNS.noteStale);
    await settle(12);
    await go('Refund', RUNS.approved);
    await settle(2);
    await approveAs(rt, await intentOf(RUNS.approved));
    await settle();
    await go('Refund', RUNS.timedOut);
    await settle(2);
    clock.advance(ESCALATION_TIMEOUT_MS + 60_000);
    await settle(2);
    await go('Refund', RUNS.open);
    await settle(2);
    await go('Refund', RUNS.approvedDenied);
    await settle(2);
    await rt.dispatch(RUNS.till, 'Freeze');
    await approveAs(rt, await intentOf(RUNS.approvedDenied));
    await settle();
    await rt.signHeads();
    await rt.publishAnchor({ from: 0, to: clock.now() + 1 });
  } finally { await rt.close(); }
  const ledger = join(dir, 'ledger.pub.pem');
  const adm = join(dir, 'admission.pub.pem');
  writeFileSync(ledger, signer.publicKey);
  writeFileSync(adm, key.publicKey);
  return { dir, key, signer, db, build, certificate, trust: { ledger: { id: signer.id, file: ledger }, admission: { id: key.id, file: adm } }, calls, end: clock.now() };
}
