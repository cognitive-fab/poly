# poly v1.8.0 · Release notes (what the agent harnesses needed first)

Not tagged. This document is the draft, updated as each item lands; the tag waits for the owner and the release run.

## What v1.8.0 is

polyness rebuilt six agent harnesses on poly v1.7 and found gaps. The owner approved five changes for v1.8 (`docs/history/decisions-v1.8.md`, S591 to S595), each one that breaks no existing program. Typed shell commands, file tools confined to a workspace and the proof of "allowed only after a person's approval" are not in v1.8.

**How it is built.** On branch `v1.8`, from `main` after v1.7.0. Each item follows rule 7a: the specification amended and committed alone, then failing tests by a separate writer on the session's model given only the amendment, then the code. Departures are marked where they occur.

## Every property by name (S591, PT12.3a)

A verdict now lists every property it checked, by name, kind and outcome, so a `CLEAN` says what it covers.

- **Which.** For a machine: its invariants, step, reject, path and compose properties, `never` statements and liveness properties. For a configuration: its own properties, then each instance's `never` statements as `<instance>.<never>`. For a trust scope: its policy `never` statements as `<policy>.<never>`.
- **Outcomes.** `held`, `finding` (with its code), `vacuous`, `not-run` (with its reason) and `ruled-out`. A property no stage checks (a `compose` invariant of a machine with no attached child) is listed `not-run`, with the reason `the machine has no attached child`.
- **Where.** One line per property under its unit's stage line, `  property  <name>  <kind>  <outcome>`, and an array `properties` on each machine, configuration and scope of the JSON report, stated in `schemas/check.output.json`.
- **What does not change.** No verdict, exit code, diagnostic, witness or certificate. The listing changes no verdict (amendment 2): a program `CLEAN` under v1.7 is `CLEAN` under v1.8, with its property lines added.
- **Commits.** Specification `07c611ab`, amendments `b247d83f` and `8e4b883a`; the writer's tests `7000abdb`, `22f36dd2`, `2cf7c359`; code `138565b3`.
- **Tested.** The writer's tests pass, 15 of 15. With the files the change touches (the registry and MCP schemas, the report readers, the example READMEs, the cache, the stage verdicts, the examples sweep and the language package's tests), 251 of 251 pass on the AMD box at `138565b3`.

## One decision per approved call (S592, PT9.2, PT34.4)

An escalated call that a person approves is one decision with its history, not three records counted twice.

- **The journal.** The journal stays append-only and keeps every gate event. Every gate event of a call after its first carries `history`: the call's earlier decision events in order (escalated, approved, allowed, rechecked, denied), each `{ outcome, at }`, with the `reason` its event records for an escalation, a recheck or a denial and the approver's key id `by` for an approval. The allow of an approved re-proposal holds the whole path. A settle is no decision event. A direct allow or deny is one event with no `history`, as in v1.7.
- **The risk report.** `poly report risks` counts decisions. A rechecked call allowed again counts once in its scope, and an allow of a call a person approved is counted under its item only, never again in its scope. A journal written before v1.8 has no `history` and is counted the same way, by grouping each call's events.
- **What changes for a reader.** The kept risk reports count fewer allows in their scope, by the approved calls they counted twice: `airline_desk` 5 to 3, `concierge` 24 to 23, `pii` 21 to 20. Their stores are unchanged. No program changes, and no journal is rewritten.
- **Commits.** Specification `342eb509`, amendment `b64e22f0`; the writer's tests `08222f41`, `e725d2f1`; code `8d5c77e4` and `63e1badb` (a `late` engine record carries the history too).
- **Tested.** The writer's tests pass, 9 of 9. With the files the change touches (the risk report and its kept examples, the gate, approvals, rechecks, escalate-once, budgets, sends, revocation, session replay and lineage), 235 of 235 pass on the AMD box at `63e1badb`. `poly check` on airline-desk and pii-guard is `CLEAN`, as before: S592 changes the runtime and the report, not the checker.
- **Ruled by the owner.** A call's first gate event carries no history; `held` and `late` records after a decision carry it; and a call is counted by its final outcome, so one that ends in a denial (`stale-allow` included) has no allow in its scope (`docs/history/decisions-v1.8.md`, S592). No kept report moves.

## Abstention as an outcome (S593, PS4.4a, PT9.2, PT9.7 rule 6)

A model may answer "I cannot decide", and a decision may say so in its type, so a host no longer reads the answer's kind itself.

- **The language.** `abstained -> A(args)` in a decision, once, beside `ok` and `failed`; `abstained('A', args)` in the embedded surface. Check explores `A` as it explores `failed`. A routed decision may not write it (`PL6205 ABSTENTION_ON_ROUTED_DECISION`).
- **At run time.** A provider answers `{ abstain: { reason } }`; the recorded provider replays an entry `abstain: "<reason>"`. The runtime escalates the call with the reason `abstained`, and keeps the model's words in the store by digest, never in the journal. The call's `decision` event records `abstained: true` with its cost. A person's approval has the decision asked again; with no approval before the timeout, the machine receives `A`. An intent goes back to the gate at most twice in all, by a recheck or an abstention; at that bound the abstention is the call's result and `A` is delivered.
- **The intent machine.** `OutboxIntent` gains the action `Abstain`. It adds transitions and no state, and changes no field, so an intent kept by v1.7 is still a state of it.
- **What does not change.** A decision that does not write `abstained` is read as in v1.7. No program changes.
- **The risk report.** An abstention is an escalation by the runtime, reason `abstained`, counted once per call.
- **Commits.** Specification `ab1bceb4`, amendment `a66e8887`; the writer's tests `eb1f9703`, `348f2634`; code `82d3ea3a`.
- **Tested.** With the files the change touches (the language and both surfaces, the decisions, budgets and routes, the intent machine and its conformance, translation validation and the toolchain faults, the evidence scripts, the risk report and S592's files), 1,278 of 1,279 pass on the AMD box at `82d3ea3a`, one skipped by its own condition and none failed. `poly check` gives the verdicts it gave before on hello, refunds, refunds-unguarded, airline-desk and pii-guard.
- **Ruled by the owner.** A call is counted by its final outcome: one that abstains and is denied at its timeout has no allow in its scope.

## A stop that reaches child machines (S594, PS7.5a, PT6.4)

Stopping a machine stops the machines it started, and the journal says whether each stop took effect.

- **The language.** A detached spawn may wire a stop: `spawn detached M as k -> C(args) on parent terminal -> A`. `A` takes `(reason: string check { "parent-terminal" })` or nothing, and has a handler. Detached families stay unsupported (S60).
- **The check.** `PL5106 STOP_WITHOUT_EFFECT`, a finding: a stop that, in a reachable state that is not terminal, is rejected or leaves the child active, with the path to that state and the stop as its witness. In a configuration, the parent's terminal step sends the stop as a message.
- **At run time.** When an instance stops, the runtime sends each wired stop to its active child under the action id `stop:<P>`, whatever the child is doing, and a child it stops stops its own. Each stop is recorded on the parent's run after the child's step: `stopped`, `refused` (with the reason), `not-terminal` or `already-terminal`. An attached child's parent-terminal cancel is recorded the same way. An effect or a decision in flight is not cancelled; its late completion is refused as a step of a terminal instance.
- **What does not change.** A spawn that wires no stop, and a store made before v1.8: its runs that ended before are marked done, so nothing is sent or recorded for them.
- **Commits.** Specification `ea9b7251`, amendment `e403ed99`; the writer's tests `b3b66dc5`, `d52e1af1`, `b86b357f`; code `c114d0a8`.
- **Tested.** The writer's tests pass, 17 of 17. With the 117 files the change touches (children, detached spawns and configurations, channels, the runtime and its journal, the toolchain faults, the decisions and budgets, and S592's and S593's files), 1,947 of 1,953 pass on the AMD box at `b86b357f`, 2 skipped, 3 to-do, and 1 failed: RB3 test 8 of `test/s588-refund-twice.test.mjs`, which holds the README's status line to the newest release with notes in `docs/`. This draft is that file, so the README names v1.8.0 when it is tagged.

## Narrowed grants at spawn (S595, PS8.9a, PS18.4b, PT6.4)

A child machine starts with no more than its parent may do, and its model calls count against its parent's budget.

- **The language.** `spawn detached M as k -> C(args) with grants { "k1", … } [budget b cap <currency> <amount>]`, beside an `on parent terminal` stop; in the embedded surface, `grants` and `budget` in `spawn`'s options. A grant is an effect kind, or `decision.<d>`.
- **The check.** `PL6848 GRANTS_WIDENED`, refused: a spawn that grants a kind its parent does not hold. A machine holds its own effects' and decisions' kinds, narrowed by the grants it is started with. `PL1201`, `PL1001` and `PL6844` for a malformed clause, an unknown budget or another currency.
- **At run time.** The grants are a mandate scope narrowed along the spawn chain: a proposal outside them is denied `outside-mandate` (its verdict records `gateDecision: "grants"`) before the budget and any policy, so it reserves nothing. A spawn budget adds the address `budget:b:spawn:<child>`, and the child's calls, and its descendants', count against it and against the parent's cap per run.
- **A v1.7 defect, fixed.** When two machines declared a decision of one name, one under a budget and one without, a call of the budgeted one could be released with no cost: the runtime read the budget of the first machine declaring the kind. Each call now reads its own machine's budget (PS18.4a).
- **What does not change.** A spawn with no `with grants`: nothing is narrowed and no new address is reserved.
- **Commits.** Specification `64ca59d0`, amendment `a82e1890`; the writer's tests `646e1e97`, `5c82cad7`; code `a98805e9`.
- **Tested.** The writer's tests pass, 19 of 19. With the 120 files the change touches (S594's set, S595's file, the mandates of PD6 and the work-order budgets), 1,991 of 1,997 pass on the AMD box at `a98805e9`, 2 skipped, 3 to-do, and 1 failed: RB3 test 8, the README status line, as for S594.

## The test runs on v1.8.0

The release run is the second full suite on the AMD box, at `cd2cde80`, the head of `v1.8` (2026-12-06). A first run at `cf295446` found tests the five items changed and no item's touched set had run (RT15, IAC10, the catalogue test of `poly-lang`, DB3); they were brought to the specification in `049354cf` and `eaaa88a6`, and the review of S591 followed in `96c6769b` (`docs/history/decisions-v1.8.md`).

- **The main group:** 4,736 tests, 4,718 pass, 3 fail, 11 skipped, 4 to-do (`M4c` and its siblings, waiting on E1). No failure is v1.8's.
  - S116 of `test/m3-environment.test.mjs` holds that the machine is the one the M3 freeze was taken on, Claude Code 2.1.287; the box has 2.1.19, as for v1.7.0.
  - DB10.8 of `test/demo-baseline-toolchain.test.mjs` found a temporary folder of the smoke test still present under the parallel load, as on the v1.7.0 run: `test/demo-baseline-runtime.test.mjs` runs the smoke test at the same time. Run alone on the box at `eaaa88a6`, the file passes.
  - RB3 test 8 of `test/s588-refund-twice.test.mjs` holds the README's status line to the newest release with notes in `docs/`; it passes once the README names v1.8.0.
- **The serial after group:** 207 tests, 204 pass, 2 fail, 1 skipped. No failure is v1.8's.
  - The skip is PG12, pii-guard's real adapter: edgepii is not installed on the box.
  - `test/after/account-independence.test.mjs` and `test/after/m3-isolation.test.mjs` run the claude CLI, and fail with the box's 2.1.19 for the reason S116 does, as for v1.7.0.

## Known limits

The limits of v1.7.0 hold (`docs/release-notes-v1.7.md`).

## Conclusion

The five items the harnesses needed first have landed, each as rule 7a orders it: a verdict names every property it checked; an approved call is one decision, and a call is counted by its final outcome; a model may abstain, typed, and a person decides what follows; a stop reaches the machines a parent started, and the journal says whether each took effect; and a child starts with no more than its parent may do, its model calls counted against its parent's budget. No program written for v1.7 changes its verdict or its behaviour. The release run on the AMD box, at the owner's word, fills in the test runs above, and the README names v1.8.0 at the tag.

## Glossary

- **Property:** a rule a program states about its behaviour, checked by `poly check`: an invariant, a step, reject, path or compose property, a `never` statement, or a liveness property.
- **Outcome:** what the check found for one property: held, a finding, vacuous, not run, or ruled out.
- **Abstention:** a decision's answer that it cannot decide, typed as the decision's `abstained` outcome and sent to a person. It is not the `abstain` of the Polyx advisor, which declines to advise and decides nothing.
- **Grant:** an effect kind a spawn lets its child propose; the child's allowed kinds are the grants of every spawn above it, intersected.
- **Stop:** the action a detached spawn wires for its child, sent when the parent reaches a terminal state.
- **Decision:** the gate's answer on one call, whatever path it takes: allowed or denied at once, or escalated, then approved and decided again, timed out, or still open.
- **History:** the earlier decision events of a call, carried by each later gate event of the same call.
- **Rule 7a:** the order of work: the specification first, then tests by someone who has read only it, then the code.
