// The effect worker (PT9.7, S118, S119): it hosts the OutboxIntent machine. Each intent is an instance of the
// lowered OutboxIntent for its kind's retry bound (S120), and every transition the worker takes is a dispatch of
// one of that machine's actions, written in one transaction with the matching change to polyrun's outbox row and
// with the gate's verdict event on the emitting run. An action the machine rejects is a runtime fault: the worker
// stops on that intent, records it, and never takes the transition (PL2401 at runtime).
//
// Ordering, as polyrun's worker: a completion is dispatched first and the transition written second; the
// completion's action id dedupes a repeat, and recovery checks its journal row. A crash or an expired lease while
// Running is HandlerFailed and counts an attempt; the idempotency key keeps a re-run from repeating the effect.
// A row whose machine or manifest is unavailable is parked and takes no transition. Dead is terminal.
import { digest } from '@cognitive-fab/polyflow-kernel/digest';
import type { OutboxRow, Runtime } from '@cognitive-fab/polygraph/polyrun/src/index.mjs';
import { InputOutsideType, DecisionWithoutRecord, type LedgerStore } from './ledger-store.js';
import { machineOfBound } from './model.js';
import { isAbstention } from './provider.js';

export interface Proposal {
  kind: 'effect';
  effectKind: string;
  labels: string[];
  class: string;
  machine: string;
  instance: string;
  seq: number;
  idempotencyKey: string;
  payloadDigest: string;
  stateDigest: string;
  approved?: { by: string; ref: string };
  /** S401, PT9.3: an approved re-proposal's second snapshot, the emitter's latest post-state when it is re-proposed. */
  later?: { seq: number; stateDigest: string };
  /** S147: how many times a stale allow of this intent was rechecked, when it was. */
  rechecks?: number;
  /** PT25.1, S185: a channel send's channel. */
  channel?: { name: string; kind: string; recipient: string; recipientClass: string; messageKind?: string };
  /** PS16.3, S199: the grant of an effect that uses a credential, as the runtime's check read it; never its holder. */
  credential?: { name: string; grantState: string; scopes: string[] };
  /** PT25.1, PT10k: the join of the taints of the Content an intent carries, owners by keyed digest. */
  taint?: { class: string; owners: string[] };
  /** PT25.1, PT10k: the item sets an intent carries: their count, class and greatest age. */
  items?: { count: number; class: string; ageMs: number; provenance: string };
  /** PT25.1, PS18.2: a tier's call: its route, its tier and its reservation in micro-units. */
  route?: { route: string; tier: string; reservation: number };
  /**
   * PT25.1, PS18.4, PS18.4a: a tier's call, or an unrouted decision's, under a budget: the budget, its scope, and the
   * least it has left before this call.
   */
  budget?: { budget: string; scope: string | null; remaining: number };
}

/**
 * A gate's decision. `reads` names each singleton instance the decision read, with its `seq` (S147): no allow is acted
 * on once one of them has moved on. `record` is what the gate adds to the `verdict` event (its session, `sseq`, Σ
 * digests and reason, S146).
 */
export type GateDecision = ({ decision: 'allow' } | { decision: 'deny'; reason: string; witnessDigest?: string } | { decision: 'escalate'; reason?: string }) & { reads?: Record<string, number>; record?: Record<string, unknown> };

/** PT9.1 to PT9.4, before M5's policy gate (S118): a decision is a function of the proposal and the snapshot (K6). */
export interface Gate {
  /** S401: `later` is the emitter's latest post-state at an approval's re-proposal, which a policy gate also evaluates. */
  propose(proposal: Proposal, snapshot: Record<string, unknown>, later?: Record<string, unknown>): GateDecision | Promise<GateDecision>;
  /** PT9.4: the observed result of the handler for this proposal, by digest. */
  settle(observed: { ok: boolean; output: string }, proposal: Proposal): SettleResult | Promise<SettleResult>;
}

/** A settle's outcome, with what the gate adds to the ledger (its session and `sseq`, S146). */
export type SettleResult = 'ok' | 'failed' | { result: 'ok' | 'failed'; record?: Record<string, unknown> };

/** S118: the default gate allows every proposal and every settle. */
export const ALLOW_ALL: Gate = { propose: () => ({ decision: 'allow' }), settle: () => 'ok' };

export type EffectHandler = (payload: any, caps: Readonly<Record<string, any>>, ctx: { idempotencyKey: string; instanceId: string; seq: number; attempt: number }) => unknown;

/** A worker given no capability builder passes this: no capability at all. */
const NO_CAPABILITIES: Readonly<Record<string, never>> = Object.freeze({});

/** Deliberately drifting workers, for the runtime CI's PL2401 test only (test/runtime-drift.test.mjs). */
export const WORKER_DRIFTS = ['repropose-after-failure', 'resurrect-dead', 'denied-marked-done', 'retry-permanent'] as const;
export type WorkerDrift = (typeof WORKER_DRIFTS)[number];

export interface WorkerOptions {
  gate?: Gate;
  /** PT9.2: an escalation not approved within this time is denied. */
  escalationTimeoutMs?: number;
  leaseMs?: number;
  batch?: number;
  /** S140: why a completion's data is outside its action's type, or null. */
  outsideType?: (instanceId: string, action: string, data: unknown) => string | null;
  /** How long a row whose transition the machine refused waits before it is tried again (every park has a deadline). */
  faultRetryMs?: number;
  /** Built-in handlers by kind, which run without a host handler (the outcome of an adjudication, PD2.4). */
  builtins?: Record<string, EffectHandler>;
  /** Called with a completion's action id and the handler's result just before the completion is dispatched. */
  beforeCompletion?: (row: OutboxRow, decl: any, result: unknown, suffix?: string) => void;
  afterCompletion?: (row: OutboxRow) => void;
  drift?: WorkerDrift;
  /** PT33.5, for the seeded faults only: the worker does not create an unguarded irreversible intent with bound 1 (unkeyed-retry-unclamped). */
  unclamped?: boolean;
  /** PT33.5, PS23.7, for the seeded fault only: the worker does not end a keyed intent whose window has lapsed (window-lapse-ignored). */
  windowLapseIgnored?: boolean;
  /**
   * S147: whether the allow an intent holds is stale, because a singleton it read has moved on. By default the
   * `reads` of the allow are compared with each instance's current `seq`.
   */
  isStale?: (row: OutboxRow, reads: Record<string, number>) => boolean | Promise<boolean>;
  /** S134, S151: the capabilities a handler receives for one call, from its manifest entry's labels and targets. */
  capabilities?: (row: OutboxRow, decl: any) => Readonly<Record<string, unknown>>;
  /** PT15: called with each intent the gate allowed, after its transaction commits. Observation only. */
  onAllowed?: (row: OutboxRow, proposal: Proposal) => void;
  /** PT25.1: the channel field of a proposal, for a channel's send; null for any other effect. */
  channelOf?: (row: OutboxRow) => Proposal['channel'] | null;
  /** PS8.9, S199: whether the emitting step's innermost mandate excludes this effect; such a proposal is denied before any policy. */
  outsideMandate?: (row: OutboxRow) => boolean;
  /** PS8.9a (S595): whether the intent's kind is outside its instance's grants, narrowed along the spawn chain. */
  outsideGrants?: (row: OutboxRow) => boolean;
  /**
   * PS16.3, S199: the grant check of an effect that uses a credential: a refusal, final whatever a policy says, or the
   * field `credential` and the grant instance's sequence number the allow reads; null for an effect with no `uses`.
   */
  grantCheck?: (row: OutboxRow, decl: any) => { deny: string; reads?: Record<string, number> } | { credential: NonNullable<Proposal['credential']>; reads: Record<string, number> } | null;
  /**
   * PS17.3a, PT10j (S459): the origin check of an effect whose manifest entry names an envelope, before the memory
   * check: a final refusal `envelope-origin`, whatever a policy says, or null.
   */
  envelopeCheck?: (row: OutboxRow, decl: any) => { deny: string } | null;
  /**
   * PS17.4b (S462): the count check of an effect whose manifest entry names a one-item parameter, beside the envelope's
   * origin check: a final refusal `items-count`, whatever a policy says, or null.
   */
  oneCheck?: (row: OutboxRow, decl: any) => { deny: string } | null;
  /** PT10k (S302, S307): the memory check, before the grant check: a final refusal, an escalation, or the proposal's fields. */
  memoryCheck?: (row: OutboxRow, decl: any, approved: boolean) => { deny: string } | { escalate: string; fields: Pick<Proposal, 'taint' | 'items'> } | { fields: Pick<Proposal, 'taint' | 'items'> } | null;
  /**
   * PS18.4, S353: the budget check of a tier's call, before the policy: a refusal (deny or escalate `budget`), final
   * whatever a policy says, or the proposal's fields `route` and `budget` and the reservation to take with the allow;
   * null for any other intent.
   */
  budgetCheck?: (row: OutboxRow, approved: boolean) => import('./routing.js').BudgetCheck | null;
  /** PS18.4: takes the reservation in the allow's transaction; false, with nothing written, when it no longer fits. */
  reserve?: (row: OutboxRow, plan: import('./routing.js').ReservationPlan[]) => Promise<boolean>;
  /** PS18.4: in the transaction of an intent's terminal transition: its reservations settled (SettleOk) or released. */
  onTerminal?: (row: OutboxRow, action: string) => Promise<void> | void;
  /** S593, PT9.2: an abstention escalated: the call's decision event and its budget's settle, in the escalation's transaction. */
  onAbstained?: (row: OutboxRow) => Promise<void> | void;
  /** PS18.2: a routed decision's intent, started, starts its route instead of a provider; true when it did. */
  issueRoute?: (row: OutboxRow, decl: any) => Promise<boolean>;
  /** PS18.2: after each pass, the routes that ended complete their decisions' intents (and after a crash, at the next). */
  sweep?: () => Promise<void>;
  /** S180: the completion's data, marked when a Content in it names no body in the content store. */
  markContent?: (instanceId: string, action: string, data: Record<string, unknown>) => Record<string, unknown>;
  /** PS18.7 (M7.5): the cap of a re-issued attempt is reserved again, in the transaction of its issue; false, with nothing written, when it does not fit. */
  reserveAttempt?: (row: OutboxRow, attempt: number) => Promise<boolean>;
  /** PS18.7: an attempt of a work order ended, by its report (with the usage it gave) or by its deadline (null): its reservation settles for the cap. */
  orderAttemptEnded?: (row: OutboxRow, attempt: number, report: { usage?: unknown } | null) => Promise<void>;
  /** S173: the tool a workflow maps this intent's kind to, when it is a work order; null otherwise. */
  workOrder?: (row: OutboxRow) => { tool: string; target?: string; why: string } | null;
}

/** S173: what a work order's report came to. */
export type OrderReport = { ok: boolean; result?: unknown; error?: string; permanent?: boolean; /** PS18.7: the participant's own count of what the order used, by class. Recorded and reconciled, never trusted. */ usage?: unknown };
export type ReportOutcome = { status: 'settled' | 'retrying' | 'failed' } | { status: 'refused'; reason: string };

/**
 * S173 as amended: each issued attempt has an order id of its own, derived from its intent and its attempt number, so a
 * report names the attempt it was for. Agents treat it as opaque.
 */
export const orderIdOf = (intentId: string, attempt: number): string => `${intentId}#${attempt}`;
export function parseOrderId(orderId: string): { intent: string; attempt: number } | null {
  const i = orderId.lastIndexOf('#');
  const attempt = i > 0 ? Number(orderId.slice(i + 1)) : NaN;
  return Number.isInteger(attempt) && attempt >= 1 ? { intent: orderId.slice(0, i), attempt } : null;
}

/** A worker whose claim was taken over (its lease expired and another pass reclaimed the row) stops quietly. */
export class StaleClaim extends Error {
  constructor(message: string) { super(message); this.name = 'StaleClaim'; }
}

type Fenced = OutboxRow & { fence?: number };

export class RuntimeFault extends Error {
  constructor(message: string) { super(message); this.name = 'RuntimeFault'; }
}

type IntentState = { intent: string; intent_decision?: number | null; intent_approved?: boolean | null; intent_attempts?: number | null; intent_attempt?: number | null; intent_rechecks?: number | null };

const MAX_BACKOFF_MS = 60 * 60_000;

/** Completion data, as polyrun's worker resolves it: the manifest's `data`, then `map` paths over the context, else the fallback. */
function mapCompletion(hook: { data?: Record<string, unknown>; map?: Record<string, string> }, context: Record<string, unknown>, fallback: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(hook.data || {}) };
  if (hook.map && typeof hook.map === 'object') {
    for (const [field, path] of Object.entries(hook.map)) {
      let v: any = context;
      for (const part of String(path).replace(/^\$\.?/, '').split('.').filter(Boolean)) { if (v == null) break; v = v[part]; }
      out[field] = v;
    }
    return out;
  }
  // Review C-F2, S155: the reserved keys are the runtime's to write; a handler's reply never supplies one.
  const { $content: _c, $claims: _k, $lineage: _l, ...rest } = fallback;
  return { ...rest, ...out };
}

export class EffectWorker {
  readonly gate: Gate;
  private readonly escalationTimeoutMs: number;
  private readonly leaseMs: number;
  private readonly batch: number;

  constructor(private readonly kernel: Runtime, private readonly store: LedgerStore, private readonly handlers: Map<string, EffectHandler>, private readonly opts: WorkerOptions = {}) {
    this.gate = opts.gate ?? ALLOW_ALL;
    this.escalationTimeoutMs = opts.escalationTimeoutMs ?? 24 * 60 * 60_000;
    this.leaseMs = opts.leaseMs ?? 60_000;
    this.batch = opts.batch ?? 16;
  }

  private get now(): number { return this.kernel.now(); }
  private decl(row: OutboxRow): any {
    const inst = this.store.db.prepare('SELECT machine_id FROM pr_instance WHERE instance_id = ?').get(row.instance_id);
    if (!inst) return null;
    return this.kernel.machines.get(inst.machine_id)?.manifest?.effects?.[row.kind] ?? null;
  }
  intentId(row: { intent_id: string }): string { return `intent:${row.intent_id}`; }

  /** The intent's state, as the lowered OutboxIntent keeps it (PS9.1b: a tag and its payload fields). */
  async intentState(row: OutboxRow): Promise<IntentState | null> {
    const inst = await this.store.getInstance(this.intentId(row));
    return inst ? inst.state as IntentState : null;
  }

  /** The claim is the fence: a transition or a completion is taken only while the row is still ours (review C2). */
  private checkFence(row: OutboxRow): void {
    const fence = (row as Fenced).fence;
    if (fence === undefined) return;
    const cur = this.store.db.prepare('SELECT status, claimed_until FROM pr_outbox WHERE intent_id = ?').get(row.intent_id);
    if (!cur || cur.status !== 'inflight' || cur.claimed_until !== fence) throw new StaleClaim(`the claim on ${row.intent_id} was taken over`);
  }

  /** One step of the hosted machine, accepted or (in a race the machine settles, review C3) rejected and journaled. */
  private async attempt(row: OutboxRow, action: string): Promise<{ accepted: boolean; reason: string | null; from: string }> {
    const id = this.intentId(row);
    this.checkFence(row);
    const inst = await this.store.getInstance(id);
    if (!inst) throw new RuntimeFault(`no OutboxIntent instance for ${row.intent_id}`);
    // The action id is the transition and the seq it is taken from, so a repeat after a crash dedupes.
    const r = await this.kernel.dispatch(id, action, {}, `${action}@${inst.seq}`);
    return { accepted: r.stepKind === 'accepted', reason: r.rejectReason ?? null, from: (inst.state as IntentState).intent };
  }

  /** One transition of the hosted machine. Inside a transaction when the caller opened one. */
  private async transition(row: OutboxRow, action: string): Promise<void> {
    const r = await this.attempt(row, action);
    if (!r.accepted) throw new RuntimeFault(`the worker took ${action} on intent ${row.intent_id} in state ${r.from}, and OutboxIntent refuses it (rejected${r.reason ? ` "${r.reason}"` : ''}): PL2401 RUNTIME_MODEL_DRIFT`);
  }

  /**
   * Review C1, C2: a terminal transition and the completion it delivers commit in one transaction (K1 extended to
   * the hosted OutboxIntent), behind the claim's fence: neither exists without the other, and a stale holder delivers
   * nothing.
   */
  private async finish(row: OutboxRow, action: string, completion: { hook: any; suffix: string; data: Record<string, unknown> } | null, after: () => Promise<void> | void): Promise<void> {
    await this.store.txn(async () => {
      this.checkFence(row);
      await this.transition(row, action);
      if (completion) await this.dispatchCompletion(row, completion.hook, completion.suffix, completion.data);
      await after();
      await this.opts.onTerminal?.(row, action);
    });
  }

  /** S120, review C8: the bound an intent was created under, from its own machine, whatever the manifest says now. */
  private async boundOf(row: OutboxRow): Promise<number> {
    const inst = await this.store.getInstance(this.intentId(row));
    const m = /^runtime(\d*)\.OutboxIntent$/.exec(inst?.machine_id ?? '');
    if (!m) throw new RuntimeFault(`intent ${row.intent_id} is not an OutboxIntent instance`);
    return m[1] ? Number(m[1]) : 3;
  }

  /** The reason of an intent's latest escalation, from its verdict events. */
  private lastEscalation(row: OutboxRow): string | null {
    const rows = this.store.db.prepare("SELECT event FROM poly_ledger WHERE run = ? AND kind = 'verdict' ORDER BY seq DESC").all(row.instance_id) as { event: string }[];
    for (const r of rows) { const b = JSON.parse(r.event).body; if (b?.intent === row.intent_id && b.outcome === 'escalated') return typeof b.reason === 'string' ? b.reason : null; }
    return null;
  }

  private verdict(row: OutboxRow, body: Record<string, unknown>): void {
    const history = body.outcome === 'settled' ? [] : this.store.decisionHistory(row.instance_id, row.intent_id);
    this.store.appendEvent(row.instance_id, 'verdict', { stage: 'gate', intent: row.intent_id, effectKind: row.kind, ...body, ...(history.length ? { history } : {}) }, this.now);
  }

  private async dispatchCompletion(row: OutboxRow, hook: any, suffix: string, data: Record<string, unknown>): Promise<void> {
    if (!hook || !hook.action) return;
    const why = this.opts.outsideType?.(row.instance_id, hook.action, data);
    if (why) {
      const message = `${hook.action} on ${row.instance_id}: ${why} (PS3.2, S140)`;
      // A success's data comes from the handler, and its settle fails; a failure's cannot be delivered, so it is
      // audited and the intent still takes its terminal transition.
      if (suffix === ':done') throw new InputOutsideType(message, row.instance_id, hook.action);
      await this.store.insertAudit({ at: this.now, instanceId: row.instance_id, action: hook.action, actionId: `${row.intent_id}${suffix}`, rule: 'S140', reason: message });
      return;
    }
    await this.kernel.dispatch(row.instance_id, hook.action, this.opts.markContent ? this.opts.markContent(row.instance_id, hook.action, data) : data, `${row.intent_id}${suffix}`);
  }

  private journaled(row: OutboxRow, suffix: string): boolean {
    return !!this.store.db.prepare('SELECT 1 FROM pr_journal WHERE instance_id = ? AND action_id = ?').get(row.instance_id, `${row.intent_id}${suffix}`);
  }

  private backoff(decl: any, attempts: number): number {
    const base = decl?.retry?.baseMs ?? 500;
    return Math.min(base * 2 ** (attempts - 1), MAX_BACKOFF_MS);
  }

  /** PT9.1: the proposal, and PT9.3: the post-state of the emitting step, never a newer one. */
  async proposalOf(row: OutboxRow, decl: any, approved?: { by: string; ref: string }, rechecks = 0): Promise<{ proposal: Proposal; snapshot: Record<string, unknown> }> {
    const inst = this.store.db.prepare('SELECT machine_id FROM pr_instance WHERE instance_id = ?').get(row.instance_id);
    const snapshot = await this.kernel.getStateAt(row.instance_id, row.seq);
    const proposal: Proposal = {
      kind: 'effect', effectKind: row.kind, labels: decl.labels ?? [], class: decl.class ?? 'none', machine: inst.machine_id,
      instance: row.instance_id, seq: row.seq, idempotencyKey: row.intent_id, payloadDigest: digest(row.payload), stateDigest: digest(snapshot),
      ...(approved ? { approved } : {}),
      ...(rechecks ? { rechecks } : {}),
    };
    const channel = this.opts.channelOf?.(row);
    if (channel) proposal.channel = channel;
    return { proposal, snapshot };
  }

  /**
   * S401, PT9.3: an approved re-proposal also reads the emitter's latest post-state, named in the proposal by its seq and
   * digest. One that cannot be loaded throws, so the intent is held as for an unavailable gate (PT9.5), never evaluated
   * against another state.
   */
  private async laterOf(row: OutboxRow, proposal: Proposal): Promise<Record<string, unknown>> {
    let state: Record<string, unknown>;
    let seq: number;
    try {
      seq = (await this.kernel.getState(row.instance_id)).seq;
      state = await this.kernel.getStateAt(row.instance_id, seq);
    } catch (e) {
      throw new Error(`unavailable: the latest snapshot of ${row.instance_id} cannot be loaded for the approved re-proposal (S401, PT9.3): ${String((e as Error)?.message ?? e)}`);
    }
    proposal.later = { seq, stateDigest: digest(state) };
    return state;
  }

  /** Expired leases (S119): Running is HandlerFailed and counts an attempt; any other state returns to pending. */
  private async recover(now: number): Promise<void> {
    const rows: OutboxRow[] = await this.store.txn(() => this.store.db.prepare(
      `SELECT * FROM pr_outbox WHERE status = 'inflight' AND kind <> 'sendTo' AND claimed_until < ?`).all(now)
      .map((r) => ({ ...r, payload: JSON.parse(r.payload) })));
    for (const row of rows) {
      // Reclaim first, so a worker still running on the old claim is fenced off.
      const fence = now + this.leaseMs;
      const taken = await this.store.txn(() => this.store.db.prepare(`UPDATE pr_outbox SET claimed_until = ? WHERE intent_id = ? AND status = 'inflight' AND claimed_until < ?`).run(fence, row.intent_id, now).changes);
      if (taken !== 1) continue;
      (row as Fenced).fence = fence;
      const st = await this.intentState(row);
      try {
        const decl = this.decl(row);
        // As at a claim: a row whose machine or manifest is unavailable is parked and takes no transition.
        if (decl === null) await this.store.markEffectRetry(row.intent_id, row.attempts, now + 30_000, `parked: machine or manifest unavailable for effect '${row.kind}', not executed`);
        // S173: an issued work order's claim is its deadline, so an expired one is an order nobody reported in time.
        else if (st?.intent === 'Running') {
          // PS18.7: a lapsed attempt spent its cap whatever it did; nothing is released.
          if (this.opts.workOrder?.(row)) await this.store.txn(() => this.opts.orderAttemptEnded?.(row, st.intent_attempt!, null));
          await this.failed(row, decl, st.intent_attempt!, this.opts.workOrder?.(row) ? `the work order was not reported within ${decl.retry?.timeoutMs ?? 30_000} ms` : 'lease expired while running (a crash)', now, 'lost');
        }
        else await this.store.txn(() => this.store.db.prepare(`UPDATE pr_outbox SET status = 'pending', claimed_until = NULL WHERE intent_id = ? AND status = 'inflight'`).run(row.intent_id));
      } catch (e) { if (!(e instanceof StaleClaim)) throw e; }
    }
  }

  /** One pass: recover expired leases, claim due rows, take each as far as it can go now. */
  async tick(now = this.now): Promise<number> {
    await this.recover(now);
    const claimed = await this.store.claimEffects(now, this.batch, this.leaseMs);
    const errors: unknown[] = [];
    for (const row of claimed) {
      (row as Fenced).fence = now + this.leaseMs; // the claimed_until polyrun's claimEffects wrote
      try {
        await this.run(row, now);
      } catch (e) {
        if (e instanceof StaleClaim) continue;
        if (!(e instanceof RuntimeFault)) { errors.push(e); continue; } // review C6: the rest of the batch still runs
        // The worker stops on this intent, the fault recorded, never the refused transition; every park has a deadline.
        await this.store.markEffectRetry(row.intent_id, row.attempts, now + (this.opts.faultRetryMs ?? 60 * 60_000), e.message);
        await this.store.insertAudit({ at: now, instanceId: row.instance_id, action: row.kind, actionId: row.intent_id, rule: 'PL2401', reason: e.message });
      }
    }
    // PS18.2: a route that ended in this pass, or before a crash, completes its decision's intent.
    try { await this.opts.sweep?.(); } catch (e) { errors.push(e); }
    // An unexpected error (a crash of the pass) is reported once the batch is done; its row recovers by its lease.
    if (errors.length) throw errors[0];
    return claimed.length;
  }

  /** PT9.2, PT12.5: a verified, signed approval re-proposes an escalated intent; the runtime checked the record. */
  async approve(intentId: string, approval: { by: string; person: string; record: string; subject: string; at: string }): Promise<void> {
    const row = await this.store.txn(() => this.store.db.prepare('SELECT * FROM pr_outbox WHERE intent_id = ?').get(intentId));
    if (!row) throw new Error(`no intent ${intentId}`);
    const r = { ...row, payload: JSON.parse(row.payload) } as OutboxRow;
    // Review C3: Approve and EscalationTimeout race; whichever commits first wins, and the other is a rejected step.
    // Review C2, PT9.2: the escalation's deadline is the time the worker was set to take EscalationTimeout. An approval
    // after it is refused, whether or not a pass has taken the timeout yet.
    const st = await this.intentState(r);
    if (st?.intent === 'Escalated' && !st.intent_approved && row.next_attempt_at !== null && this.now >= row.next_attempt_at) {
      throw new Error(`intent ${intentId}: the escalation timed out at ${new Date(row.next_attempt_at).toISOString()}, before the approval (PT9.2)`);
    }
    const res = await this.store.txn(async () => {
      const a = await this.attempt(r, 'Approve');
      if (!a.accepted) return a;
      this.verdict(r, { outcome: 'approved', by: approval.by, person: approval.person, record: approval.record, escalation: approval.subject, at: approval.at, signed: true });
      this.store.db.prepare(`UPDATE pr_outbox SET next_attempt_at = ? WHERE intent_id = ? AND status = 'pending'`).run(this.now, intentId);
      return a;
    });
    if (!res.accepted) {
      throw new Error(res.from === 'Denied' ? `intent ${intentId}: the escalation timed out and the intent was denied before the approval (PT9.2)` : `intent ${intentId} is ${res.from}, not waiting for an approval`);
    }
  }

  private async run(row: OutboxRow, now: number): Promise<void> {
    const decl = this.decl(row);
    if (decl === null) {
      await this.store.markEffectRetry(row.intent_id, row.attempts, now + 30_000, `parked: machine or manifest unavailable for effect '${row.kind}', not executed`);
      return;
    }
    const declared = decl.retry?.maxAttempts;
    if (!Number.isInteger(declared)) throw new RuntimeFault(`effect ${row.kind} declares no retry.maxAttempts (S120)`);
    // PT33.5 item 3, PS23.2: an irreversible effect with no key and no nature is created with bound 1, so the target is reached
    // once even if a build got past admission and load. A bound already created keeps its own machine (review C8).
    const bound = decl.class === 'irreversible' && !decl.idempotency && !this.opts.unclamped ? 1 : declared;
    if (!(await this.store.getInstance(this.intentId(row)))) await this.kernel.create(machineOfBound(bound), this.intentId(row));
    // Review C8: the intent keeps the bound it was created under, across a redeploy that changes the manifest's.
    const m = await this.boundOf(row);
    let result: unknown;
    let ran = false;
    // Merge review F2 (PS18.4): how often a lost reservation sent the intent to be read again.
    let reread = 0;
    for (;;) {
      const st = (await this.intentState(row))!;
      switch (st.intent) {
        case 'Pending':
          await this.store.txn(() => this.transition(row, 'Propose'));
          continue;
        case 'Escalated':
          if (st.intent_approved) { await this.store.txn(() => this.transition(row, 'Propose')); continue; }
          {
            // Claimed while waiting: the escalation's time is up (PT9.2), so it is denied, unless an approval committed
            // first, in which case the timeout is a rejected step and the approved intent is proposed again (review C3).
            const won = await this.store.txn(async () => {
              const t = await this.attempt(row, 'EscalationTimeout');
              if (!t.accepted) return false;
              // S593, PT9.2: the timeout of an abstention's escalation delivers the decision's abstained completion.
              if (decl.onAbstain && this.lastEscalation(row) === 'abstained') await this.dispatchCompletion(row, decl.onAbstain, ':abstained', mapCompletion(decl.onAbstain, {}, {}));
              else await this.dispatchCompletion(row, decl.onFailure, ':failed', mapCompletion(decl.onFailure ?? {}, { error: { message: 'escalation-timeout', reason: 'escalation-timeout' } }, { reason: 'escalation-timeout' }));
              this.verdict(row, { outcome: 'denied', reason: 'escalation-timeout' });
              await this.store.markEffectDead(row.intent_id, row.attempts, 'denied: escalation-timeout');
              // Review B3 (M11): a call rechecked while holding its reservation can be escalated; its timeout
              // is a terminal transition too, so the reservation is released here.
              await this.opts.onTerminal?.(row, 'EscalationTimeout');
              return true;
            });
            if (won) return;
            continue;
          }
        case 'Proposed': {
          const d = st.intent_decision!;
          const approval = d === 2 ? this.lastApproval(row) : undefined;
          const { proposal, snapshot } = await this.proposalOf(row, decl, approval, st.intent_rechecks ?? 0);
          // PS17.3a (S459): the envelope's origin is checked before anything else; its refusal is final, fail closed.
          // PS17.4b (S462): and so is a one-item parameter's count, beside it, before the memory check.
          const origin = this.opts.envelopeCheck?.(row, decl) ?? this.opts.oneCheck?.(row, decl) ?? null;
          // PT10k, S302: the memory check comes next: the flow rule and freshness; its refusal is final whatever a policy says.
          // Review B1: an approval lets stale items through only when the escalation it approved was stale-items; after
          // any other, a stale re-proposal escalates, which rule 2 of PT9.7 denies escalate-once.
          const mem = this.opts.memoryCheck?.(row, decl, d === 2 && this.lastEscalation(row) === 'stale-items') ?? null;
          if (mem && 'fields' in mem) Object.assign(proposal, mem.fields);
          // PS18.4, S353: a tier's call, or a budgeted decision's (PS18.4a), is read against its budget next; its refusal
          // is final whatever a policy says.
          // PS8.9a (S595, amendment 1): the grants come before the budget, so a proposal outside them reserves nothing.
          const ungranted = this.opts.outsideGrants?.(row) ?? false;
          const budget = ungranted ? null : this.opts.budgetCheck?.(row, d === 2) ?? null;
          if (budget) { if (budget.route) proposal.route = budget.route; if (budget.budget) proposal.budget = budget.budget; }
          // PS16.3, S199: the grant check comes next, then the mandate's; each refusal is final whatever a policy says.
          const grant = this.opts.grantCheck?.(row, decl) ?? null;
          if (grant && 'credential' in grant) proposal.credential = grant.credential;
          let g: GateDecision;
          try {
            g = ungranted ? { decision: 'deny', reason: 'outside-mandate', record: { gateDecision: 'grants' } } : origin ? { decision: 'deny', reason: origin.deny } : mem && 'deny' in mem ? { decision: 'deny', reason: mem.deny } : mem && 'escalate' in mem ? { decision: 'escalate', reason: String(mem.escalate) }
              : budget && 'refuse' in budget ? (budget.refuse === 'escalate' ? { decision: 'escalate', reason: 'budget' } : { decision: 'deny', reason: 'budget' })
              : grant && 'deny' in grant ? { decision: 'deny', reason: grant.deny, ...(grant.reads ? { reads: grant.reads } : {}) }
              : this.opts.outsideMandate?.(row) ? { decision: 'deny', reason: 'outside-mandate' } : await this.gate.propose(proposal, snapshot, approval ? await this.laterOf(row, proposal) : undefined);
            // PS16.3, S147: the allow reads the grant as it reads a singleton, so a grant that steps makes it stale.
            if (grant && 'reads' in grant && g.decision === 'allow') g = { ...g, reads: { ...(g.reads ?? {}), ...grant.reads } };
            // S401, probe B1: an approved allow read the emitter at later.seq, so the emitter stepping before the start
            // makes the allow stale (S147) and it is rechecked, as an allow that read a singleton is.
            if (proposal.later && g.decision === 'allow') g = { ...g, reads: { ...(g.reads ?? {}), [row.instance_id]: proposal.later.seq } };
          } catch (e) {
            // Review C6: a gate that fails holds only this intent, Proposed with a backoff, and never allows it (PT9.5).
            const held = (e as { record?: Record<string, unknown> })?.record;
            await this.store.txn(async () => {
              this.checkFence(row);
              // S146: an answer the gate could not act on is recorded with its sequence number, as `held`.
              if (held) { const { action: heldAction, ...rest } = held; this.verdict(row, { outcome: 'held', reason: String((e as Error).message), ...rest, gateDecision: 'held', ...(heldAction ? { action: this.store.keep(heldAction) } : {}) }); }
              this.store.db.prepare(`UPDATE pr_outbox SET status = 'pending', claimed_until = NULL, next_attempt_at = ?, last_error = ? WHERE intent_id = ?`).run(now + this.backoff(decl, 1), `gate unavailable: ${String((e as Error)?.message ?? e)}`, row.intent_id);
            });
            return;
          }
          // Rule 2 of PT9.7: an approved re-proposal is allowed or denied, never escalated again.
          // Finding 34: the denial records the escalation it replaces and its reason (`stale-items`, `budget`), which no
          // other event of the intent holds; an engine record, if any, is kept as for every gate verdict (S146).
          let replaced: { gateDecision: 'escalate'; escalatedBy: string | null } | null = null;
          if (d === 2 && g.decision === 'escalate') {
            replaced = { gateDecision: 'escalate', escalatedBy: g.reason ?? null };
            g = { decision: 'deny', reason: 'escalate-once', ...(g.record ? { record: g.record } : {}) };
          }
          // S146: the gate's own record, its action kept by digest, and the gate's decision before rule 2 of PT9.7.
          const { action: gateAction, ...gateRecord } = (g.record ?? {}) as Record<string, unknown>;
          const recorded = { decision: d, proposal: this.store.keep(proposal), snapshot: this.store.keep(snapshot), ...(g.reads ? { reads: g.reads } : {}), ...gateRecord, ...(gateAction ? { action: this.store.keep(gateAction), gateDecision: g.decision } : {}), ...(replaced ?? {}) };
          if (g.decision === 'allow') {
            // PS18.4: the reservation and the allow commit together. A budget another call took first in between aborts
            // the allow, and the intent is read again (merge review F2), so the budget's own on exhausted decides; a
            // reservation lost again and again is denied budget, so a run never spins.
            let reserved = true;
            await this.store.txn(async () => {
              if (budget && 'plan' in budget && !budget.held && budget.plan.length && !(await this.opts.reserve!(row, budget.plan))) { reserved = false; return; }
              await this.transition(row, 'GateAllow');
              this.verdict(row, { outcome: 'allowed', ...recorded });
            });
            if (reserved) { this.opts.onAllowed?.(row, proposal); continue; }
            if (reread++ < 3) continue;
            g = { decision: 'deny', reason: 'budget', ...(g.record ? { record: g.record } : {}) };
          }
          if (g.decision === 'deny') {
            const deny = { reason: g.reason, witnessDigest: g.witnessDigest ?? null };
            await this.finish(row, 'GateDeny', { hook: decl.onFailure, suffix: ':failed', data: mapCompletion(decl.onFailure ?? {}, { error: { message: g.reason, ...deny } }, deny) }, async () => {
              this.verdict(row, { outcome: 'denied', reason: g.reason, witness: g.witnessDigest ?? null, ...recorded });
              if (this.opts.drift === 'denied-marked-done') { await this.store.markEffectDone(row.intent_id); return; }
              await this.store.markEffectDead(row.intent_id, row.attempts, `denied: ${g.reason}`);
            });
            return;
          }
          await this.store.txn(async () => {
            await this.transition(row, 'GateEscalate');
            this.verdict(row, { outcome: 'escalated', reason: g.decision === 'escalate' ? g.reason ?? null : null, ...recorded });
            this.store.db.prepare(`UPDATE pr_outbox SET status = 'pending', claimed_until = NULL, next_attempt_at = ? WHERE intent_id = ?`).run(now + this.escalationTimeoutMs, row.intent_id);
          });
          return;
        }
        case 'Allowed':
          // PS23.7, PT33.5a: a keyed intent starts no attempt once its window has lapsed since its first allow (the first attempt
          // normally starts in the same pass, so the window is the attempts' own; an allow that waited past its window ends too). It is Dead, with the exhausted completion and the observation `lapsed`.
          if (!this.opts.windowLapseIgnored && decl.idempotency?.windowMs && this.lapsed(row, decl.idempotency.windowMs, this.now)) {
            const hook = decl.onExhausted || decl.onFailure;
            await this.finish(row, 'WindowLapsed', { hook, suffix: ':exhausted', data: mapCompletion(hook ?? {}, { error: { message: 'window-lapsed' } }, { reason: 'exhausted' }) }, async () => {
              this.observed(row, st.intent_attempts!, 'lapsed');
              await this.store.markEffectDead(row.intent_id, st.intent_attempts!, 'lapsed: the key window has passed');
            });
            return;
          }
          if (this.opts.drift === 'repropose-after-failure' && st.intent_attempts! > 0) { await this.store.txn(() => this.transition(row, 'Propose')); continue; }
          // S147: no allow outlives the state it read. A stale allow is rechecked, at most twice, and then denied.
          if (await this.stale(row)) {
            if ((st.intent_rechecks ?? 0) < 2) {
              await this.store.txn(async () => { await this.transition(row, 'Recheck'); this.verdict(row, { outcome: 'rechecked', reason: 'stale-allow' }); });
              continue;
            }
            const stale = { reason: 'stale-allow' };
            await this.finish(row, 'Recheck', { hook: decl.onFailure, suffix: ':failed', data: mapCompletion(decl.onFailure ?? {}, { error: { message: 'stale-allow', ...stale } }, stale) }, async () => {
              this.verdict(row, { outcome: 'denied', reason: 'stale-allow' });
              await this.store.markEffectDead(row.intent_id, row.attempts, 'denied: stale-allow');
            });
            return;
          }
          await this.store.txn(() => this.transition(row, 'Start'));
          // PS18.2: a routed decision's intent runs no provider; it starts its route, and waits for the route's end.
          if (await this.opts.issueRoute?.(row, decl)) return;
          // S173: a work order is issued, not executed. The intent stays Running until the agent's report, or until
          // the order's deadline lapses and recovery counts the attempt, as a crash would.
          {
            const tool = this.opts.workOrder?.(row);
            if (tool) { await this.issue(row, decl, (await this.intentState(row))!.intent_attempt!, tool, now); return; }
          }
          ran = false;
          try {
            result = await this.execute(row, decl, (await this.intentState(row))!.intent_attempt!);
            ran = true;
          } catch (e) {
            const n = (await this.intentState(row))!.intent_attempt!;
            const message = String((e as Error)?.message ?? e);
            // S138: a permanent error is final, and a drifting worker that retries it is what PL2401 is about.
            if ((e as { permanent?: boolean })?.permanent && this.opts.drift !== 'retry-permanent') await this.permanent(row, decl, n, message);
            else await this.failed(row, decl, n, message, now, (e as { permanent?: boolean })?.permanent ? 'permanent' : 'failed', m);
            return;
          }
          // S593, PT9.7 rule 6: a decision's provider abstained. Abstain goes to a person while the intent may go back to
          // the gate; at the bound it settles, and the abstained completion is delivered with the call's decision event.
          if (decl.onAbstain && isAbstention(result)) {
            const n = (await this.intentState(row))!.intent_attempt!;
            const abstention = result.$abstained;
            const escalated = await this.store.txn(async () => {
              this.checkFence(row);
              await this.transition(row, 'Abstain');
              this.observed(row, n, 'abstained');
              if ((await this.intentState(row))?.intent !== 'Escalated') return false;
              await this.opts.onAbstained?.(row);
              this.verdict(row, { outcome: 'escalated', reason: 'abstained', abstention });
              this.store.db.prepare(`UPDATE pr_outbox SET status = 'pending', claimed_until = NULL, next_attempt_at = ? WHERE intent_id = ?`).run(now + this.escalationTimeoutMs, row.intent_id);
              return true;
            });
            if (escalated) return;
            await this.settle(row, decl, n, result, now, m, { hook: decl.onAbstain, suffix: ':abstained', data: mapCompletion(decl.onAbstain, {}, {}) });
            return;
          }
          await this.store.txn(async () => { await this.transition(row, 'HandlerOk'); this.observed(row, (await this.intentState(row))!.intent_attempt!, 'ok'); });
          continue;
        case 'Running':
          // Found running at a claim: the previous attempt crashed (S119).
          await this.failed(row, decl, st.intent_attempt!, 'found running at claim (a crash)', now, 'lost', m);
          return;
        case 'Settled': {
          const n = st.intent_attempt!;
          if (!ran) {
            // Recovered: the result is gone. A completion already journaled is done; otherwise the settle failed.
            if (this.journaled(row, ':done')) { await this.settled(row); return; }
            await this.settleFailed(row, decl, n, 'settled before a crash, result lost', now, m);
            return;
          }
          await this.settle(row, decl, n, result, now, m);
          return;
        }
        case 'Done':
          await this.store.markEffectDone(row.intent_id);
          return;
        case 'Denied':
        case 'Dead':
          if (this.opts.drift === 'resurrect-dead') { await this.store.txn(() => this.transition(row, 'Propose')); return; }
          await this.store.markEffectDead(row.intent_id, row.attempts, row.last_error ?? st.intent.toLowerCase());
          return;
        default:
          throw new RuntimeFault(`intent ${row.intent_id} is in ${st.intent}, a state OutboxIntent does not have: PL2401 RUNTIME_MODEL_DRIFT`);
      }
    }
  }

  /** PT9.4: the gate's settle of a handler's result, then SettleOk with the success completion; true when it settled. */
  private async settle(row: OutboxRow, decl: any, n: number, result: unknown, now: number, m: number, completion?: { hook: any; suffix: string; data: Record<string, unknown> }): Promise<boolean> {
    let s: 'ok' | 'failed';
    try {
      const r = await this.gate.settle({ ok: true, output: digest(result ?? null) }, (await this.proposalOf(row, decl)).proposal);
      s = typeof r === 'string' ? r : r.result;
      // S146: the gate's settle is a ledger event, with its session sequence.
      if (typeof r === 'object' && r.record) {
        const { action: settleAction, ...settleRecord } = r.record as Record<string, unknown>;
        await this.store.txn(() => this.verdict(row, { outcome: 'settled', result: s, ...settleRecord, ...(settleAction ? { action: this.store.keep(settleAction) } : {}) }));
      }
    } catch { s = 'failed'; }
    if (s !== 'ok') { await this.settleFailed(row, decl, n, 'the gate refused the settle', now, m); return false; }
    this.opts.beforeCompletion?.(row, decl, result, completion?.suffix ?? ':done');
    try {
      await this.finish(row, 'SettleOk', completion ?? { hook: decl.onSuccess, suffix: ':done', data: mapCompletion(decl.onSuccess ?? {}, { result }, result && typeof result === 'object' ? result as Record<string, unknown> : {}) }, () => this.store.markEffectDone(row.intent_id).then(() => undefined));
    } catch (e) {
      if (!(e instanceof InputOutsideType) && !(e instanceof DecisionWithoutRecord)) throw e;
      // S140, review B2: a completion that cannot be a step (outside its type, or a decision with no record) takes
      // none; the settle failed, and the intent retries or dies.
      const rule = e instanceof InputOutsideType ? 'S140' : 'K10';
      await this.store.insertAudit({ at: now, instanceId: row.instance_id, action: (completion?.hook ?? decl.onSuccess).action, actionId: `${row.intent_id}${completion?.suffix ?? ':done'}`, rule, reason: e.message });
      await this.settleFailed(row, decl, n, rule === 'S140' ? 'the completion is outside its type (S140)' : 'the decision has no record (K10)', now, m);
      return false;
    } finally { this.opts.afterCompletion?.(row); }
    return true;
  }

  /**
   * S173: a work order is issued. The order (its tool, target, reason and arguments) is observed on the run by digest,
   * with its order id, and the row's claim is moved to the order's deadline, the effect's declared timeout, so the
   * order stays open until the agent reports or the deadline lapses. The gate's decision is bound to the intent, once;
   * each attempt is issued under an order id of its own (PF8.5a, S173 as amended).
   */
  private async issue(row: OutboxRow, decl: any, attempt: number, tool: { tool: string; target?: string; why: string }, now: number): Promise<void> {
    const deadline = now + (decl.retry?.timeoutMs ?? 30_000);
    let refused = false;
    await this.store.txn(async () => {
      this.checkFence(row);
      // PS18.7: a re-issued attempt reserves its cap again, here, and is not issued when it does not fit.
      if (attempt >= 2 && this.opts.reserveAttempt && !(await this.opts.reserveAttempt(row, attempt))) { refused = true; return; }
      this.store.appendEvent(row.instance_id, 'observation', { stage: 'work-order', intent: row.intent_id, attempt, orderId: orderIdOf(row.intent_id, attempt), outcome: 'issued', order: this.store.keep({ ...tool, args: row.payload }), deadline }, this.now);
      this.store.db.prepare(`UPDATE pr_outbox SET claimed_until = ? WHERE intent_id = ? AND status = 'inflight'`).run(deadline, row.intent_id);
    });
    if (refused) {
      await this.store.txn(() => { this.checkFence(row); this.verdict(row, { outcome: 'denied', reason: 'budget', attempt }); });
      await this.permanent(row, decl, attempt, 'budget');
    }
  }

  /** S173: whether the order with this id was issued: an order exists only once its issue is in the ledger (polywatch). */
  private issued(row: OutboxRow, orderId: string): boolean {
    return this.store.db.prepare(`SELECT event FROM poly_ledger WHERE run = ? AND kind = 'observation'`).all(row.instance_id)
      .some((r: { event: string }) => { const b = JSON.parse(r.event).body; return b?.stage === 'work-order' && b.outcome === 'issued' && b.orderId === orderId; });
  }

  /** S173: the open work orders: issued, Running at the attempt they were issued for, and within their deadline. */
  async openOrders(instanceId?: string): Promise<{ row: OutboxRow; orderId: string; attempt: number; deadline: number }[]> {
    const rows = (instanceId === undefined
      ? this.store.db.prepare(`SELECT * FROM pr_outbox WHERE status = 'inflight' AND kind <> 'sendTo' ORDER BY seq, intent_id`).all()
      : this.store.db.prepare(`SELECT * FROM pr_outbox WHERE status = 'inflight' AND kind <> 'sendTo' AND instance_id = ? ORDER BY seq, intent_id`).all(instanceId)) as (OutboxRow & { claimed_until: number; payload: string })[];
    const out: { row: OutboxRow; orderId: string; attempt: number; deadline: number }[] = [];
    for (const r of rows) {
      const row = { ...r, payload: JSON.parse(r.payload as unknown as string) } as OutboxRow;
      if (!this.opts.workOrder?.(row) || r.claimed_until <= this.now) continue;
      const st = await this.intentState(row);
      if (st?.intent !== 'Running') continue;
      const orderId = orderIdOf(row.intent_id, st.intent_attempt!);
      if (this.issued(row, orderId)) out.push({ row, orderId, attempt: st.intent_attempt!, deadline: r.claimed_until });
    }
    return out;
  }

  /**
   * S173: the agent's report of a work order is the handler's result. The order id names the attempt, so a report is
   * taken only for the attempt open now, issued and before its deadline; any other report (an unknown order, an order
   * not yet issued, a replaced or lapsed attempt, a second report of one attempt) is refused and audited, so an agent
   * is never credited for an attempt it does not hold (PF8.5a).
   */
  async report(orderId: string, rep: OrderReport): Promise<ReportOutcome> {
    // Two reports of one order taken at once: the second is refused, not raced into the hosted machine.
    if (this.reporting.has(orderId)) {
      await this.store.insertAudit({ at: this.now, instanceId: orderId, action: 'work-order', actionId: `${orderId}:report`, rule: 'S173', reason: `work order ${orderId}: another report of it is being taken` });
      return { status: 'refused', reason: 'another report of this order is being taken' };
    }
    this.reporting.add(orderId);
    try { return await this.takeReport(orderId, rep); } finally { this.reporting.delete(orderId); }
  }

  private readonly reporting = new Set<string>();

  private async takeReport(orderId: string, rep: OrderReport): Promise<ReportOutcome> {
    const now = this.now;
    const parsed = parseOrderId(orderId);
    const raw = parsed ? this.store.db.prepare('SELECT * FROM pr_outbox WHERE intent_id = ?').get(parsed.intent) as (OutboxRow & { claimed_until: number | null; status: string; payload: string }) | undefined : undefined;
    const refuse = async (reason: string): Promise<ReportOutcome> => {
      await this.store.insertAudit({ at: now, instanceId: raw?.instance_id ?? orderId, action: raw?.kind ?? 'work-order', actionId: `${orderId}:report`, rule: 'S173', reason: `work order ${orderId}: ${reason}` });
      return { status: 'refused', reason };
    };
    if (!parsed || !raw) return refuse('no such work order');
    const row = { ...raw, payload: JSON.parse(raw.payload) } as OutboxRow;
    if (!this.opts.workOrder?.(row)) return refuse(`${row.kind} is not a work order`);
    if (!this.issued(row, orderId)) return refuse('no such work order was issued');
    const st = await this.intentState(row);
    if (raw.status !== 'inflight' || st?.intent !== 'Running') return refuse(`it is not awaiting a report (the intent is ${st?.intent ?? 'unknown'})`);
    if (orderId !== orderIdOf(row.intent_id, st.intent_attempt!)) return refuse(`its attempt was replaced; order ${orderIdOf(row.intent_id, st.intent_attempt!)} is open`);
    if (raw.claimed_until === null || now >= raw.claimed_until) return refuse('it lapsed at its deadline');
    (row as Fenced).fence = raw.claimed_until;
    const decl = this.decl(row);
    if (decl === null) return refuse('its machine or manifest is unavailable');
    const n = st.intent_attempt!;
    const m = await this.boundOf(row);
    // PS18.7: the attempt ends with its report, whatever the report says; its reservation settles for the cap and the usage is reconciled.
    await this.store.txn(() => this.opts.orderAttemptEnded?.(row, n, { usage: rep.usage }));
    if (!rep.ok) {
      const message = rep.error || 'the agent reported a failure';
      if (rep.permanent) { await this.permanent(row, decl, n, message); return { status: 'failed' }; }
      await this.failed(row, decl, n, message, now, 'failed', m);
      return { status: n < m ? 'retrying' : 'failed' };
    }
    await this.store.txn(async () => { await this.transition(row, 'HandlerOk'); this.observed(row, n, 'ok'); });
    return (await this.settle(row, decl, n, rep.result ?? {}, now, m)) ? { status: 'settled' } : { status: n < m ? 'retrying' : 'failed' };
  }

  /**
   * PS18.2: the end of a routed decision's route completes the decision's intent: an answer as the handler's result
   * (with the gate's settle and the decision event the caller keeps for the completion), or the failure
   * `route-exhausted`, final. Only an intent Running for its route is completed, once; false otherwise.
   */
  async completeRoute(intentId: string, end: { ok: true; result: unknown } | { ok: false; reason: string }): Promise<boolean> {
    const now = this.now;
    const raw = this.store.db.prepare('SELECT * FROM pr_outbox WHERE intent_id = ?').get(intentId) as (OutboxRow & { claimed_until: number | null; status: string; payload: string }) | undefined;
    // An intent already terminal (done or dead) needs nothing more: its route's end was taken.
    if (!raw || raw.status !== 'inflight') return true;
    const row = { ...raw, payload: JSON.parse(raw.payload) } as OutboxRow;
    const st = await this.intentState(row);
    (row as Fenced).fence = raw.claimed_until ?? undefined;
    const decl = this.decl(row);
    if (decl === null || !st) return false;
    const n = st.intent_attempt!;
    const m = await this.boundOf(row);
    // Review B1 (M11): a crash after HandlerOk and before SettleOk leaves the intent Settled; the route's end is
    // taken again, as run() takes a recovered Settled: done when its completion is journaled, settled again otherwise.
    if (st.intent === 'Settled') {
      if (this.journaled(row, ':done')) await this.settled(row);
      else if (end.ok) await this.settle(row, decl, n, end.result, now, m);
      else await this.settleFailed(row, decl, n, end.reason, now, m);
      return true;
    }
    if (st.intent !== 'Running') return st.intent === 'Done' || st.intent === 'Dead' || st.intent === 'Denied';
    if (!end.ok) { await this.permanent(row, decl, n, end.reason); return true; }
    await this.store.txn(async () => { await this.transition(row, 'HandlerOk'); this.observed(row, n, 'ok'); });
    await this.settle(row, decl, n, end.result, now, m);
    return true;
  }

  /** PS23.7: the window of a key, from the intent's first allow, has passed. */
  private lapsed(row: OutboxRow, windowMs: number, now: number): boolean {
    const r = this.store.db.prepare(`SELECT event FROM poly_ledger WHERE run = ? AND kind = 'verdict' ORDER BY seq ASC`).all(row.instance_id).map((x) => JSON.parse(x.event)).find((e) => e.body?.intent === row.intent_id && e.body?.outcome === 'allowed');
    return !!r && now - r.at > windowMs;
  }

  /** S147: the allow this intent holds read a singleton that has moved on since. */
  private async stale(row: OutboxRow): Promise<boolean> {
    const events = this.store.db.prepare(`SELECT event FROM poly_ledger WHERE run = ? AND kind = 'verdict' ORDER BY seq DESC`).all(row.instance_id).map((r) => JSON.parse(r.event));
    const allowed = events.find((x) => x.body?.intent === row.intent_id && x.body?.outcome === 'allowed');
    const reads: Record<string, number> = allowed?.body?.reads ?? {};
    if (this.opts.isStale) return this.opts.isStale(row, reads);
    for (const [instance, seq] of Object.entries(reads)) {
      const now = this.store.db.prepare('SELECT seq FROM pr_instance WHERE instance_id = ?').get(instance)?.seq;
      if (now !== seq) return true;
    }
    return false;
  }

  private lastApproval(row: OutboxRow): { by: string; ref: string } | undefined {
    const events = this.store.db.prepare(`SELECT event FROM poly_ledger WHERE run = ? AND kind = 'verdict' ORDER BY seq DESC`).all(row.instance_id).map((r) => JSON.parse(r.event));
    const e = events.find((x) => x.body?.intent === row.intent_id && x.body?.outcome === 'approved');
    // The gate sees who approved and the intent it approved (Polyaxion's approved.ref is the escalated call's id).
    return e ? { by: e.body.by, ref: row.intent_id } : undefined;
  }

  private async execute(row: OutboxRow, decl: any, attempt: number): Promise<unknown> {
    const handler = this.handlers.get(row.kind) ?? this.opts.builtins?.[row.kind];
    if (typeof handler !== 'function') throw new Error(`no handler registered for effect '${row.kind}'`);
    const timeoutMs = Math.min(decl.retry?.timeoutMs ?? 30_000, Math.floor(this.leaseMs * 0.8));
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`effect '${row.kind}' timed out after ${timeoutMs}ms`)), timeoutMs); timer.unref?.(); });
    try {
      return await Promise.race([Promise.resolve(handler(row.payload, this.opts.capabilities?.(row, decl) ?? NO_CAPABILITIES, { idempotencyKey: row.intent_id, instanceId: row.instance_id, seq: row.seq, attempt })), timeout]);
    } finally { clearTimeout(timer); }
  }

  /** S138: each handler outcome, observed on the emitting run in the transaction of the transition it leads to. */
  private observed(row: OutboxRow, attempt: number, outcome: 'ok' | 'failed' | 'permanent' | 'lost' | 'lapsed' | 'abstained'): void {
    this.store.appendEvent(row.instance_id, 'observation', { stage: 'handler', intent: row.intent_id, attempt, outcome }, this.now);
  }

  /** S138: HandlerFailedPermanent, Running to Dead, with the failed completion first and no further attempt. */
  private async permanent(row: OutboxRow, decl: any, n: number, message: string): Promise<void> {
    await this.finish(row, 'HandlerFailedPermanent', { hook: decl.onFailure, suffix: ':failed', data: mapCompletion(decl.onFailure ?? {}, { error: { message, permanent: true } }, { reason: message }) }, async () => {
      this.observed(row, n, 'permanent');
      await this.store.markEffectDead(row.intent_id, n, `permanent: ${message}`);
    });
  }

  /** HandlerFailed: back to Allowed with the attempt counted, or Dead at the bound with the exhausted completion first. */
  private async failed(row: OutboxRow, decl: any, n: number, message: string, now: number, outcome: 'failed' | 'lost' | 'permanent' = 'failed', bound?: number): Promise<void> {
    const m = bound ?? await this.boundOf(row);
    if (n < m) {
      await this.store.txn(async () => {
        await this.transition(row, 'HandlerFailed');
        this.observed(row, n, outcome);
        this.store.db.prepare(`UPDATE pr_outbox SET status = 'pending', attempts = ?, next_attempt_at = ?, claimed_until = NULL, last_error = ? WHERE intent_id = ?`).run(n, now + this.backoff(decl, n), message, row.intent_id);
      });
      return;
    }
    const hook = decl.onExhausted || decl.onFailure;
    await this.finish(row, 'HandlerFailed', { hook, suffix: ':exhausted', data: mapCompletion(hook ?? {}, { error: { message } }, { reason: 'exhausted' }) }, async () => {
      this.observed(row, n, outcome);
      await this.store.markEffectDead(row.intent_id, n, message);
    });
  }

  private async settleFailed(row: OutboxRow, decl: any, n: number, message: string, now: number, bound?: number): Promise<void> {
    const m = bound ?? await this.boundOf(row);
    if (n < m) {
      await this.store.txn(async () => {
        await this.transition(row, 'SettleFailed');
        this.store.db.prepare(`UPDATE pr_outbox SET status = 'pending', attempts = ?, next_attempt_at = ?, claimed_until = NULL, last_error = ? WHERE intent_id = ?`).run(n, now + this.backoff(decl, n), message, row.intent_id);
      });
      return;
    }
    const hook = decl.onExhausted || decl.onFailure;
    await this.finish(row, 'SettleFailed', { hook, suffix: ':exhausted', data: mapCompletion(hook ?? {}, { error: { message } }, { reason: 'exhausted' }) }, async () => {
      await this.store.markEffectDead(row.intent_id, n, message);
    });
  }

  private async settled(row: OutboxRow): Promise<void> {
    await this.store.txn(async () => {
      await this.transition(row, 'SettleOk');
      await this.store.markEffectDone(row.intent_id);
    });
  }
}
