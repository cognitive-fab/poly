# poly · Decisions: v1.8

*Cognitive Fab · December 2026 · rulings for v1.8, on branch `v1.8`*

## The scope of v1.8 (owner, 2026-12-05)

polyness rebuilt six agent harnesses on poly v1.7 (`~/code/polyness`, branch `worktree-harness-plan`, plan in `docs/harness-plan.md`) and found gaps. The owner approved five changes for v1.8. Each breaks no existing program, and each is its own step of rule 7a: the specification amended and committed alone, then failing tests by a separate writer on the session's model given only the amendment, then the code. They are taken smallest first.

| Ruling | Item | Gap in the harness plan |
|---|---|---|
| S591 | Property names in a report: a verdict lists every property it checked, by name, in text and in JSON. | none named; from the harness work |
| S592 | One decision per approved call: an escalated call that a person approves is one decision with its history. | none named; from the harness work |
| S593 | Abstention as an outcome: a model answer may be "I cannot decide", typed as such, and the gate escalates it with its reason. | G4, in part (L1's `abstain`) |
| S594 | A stop that reaches child machines, and a journal that records each stop taking effect. | G5, in part (L5's stop) |
| S595 | Narrowed grants at spawn, checked as a subset of the parent's, with a model-call budget that counts against the parent's. | G8 (L6) and G7 (L2) for child machines |

Not in v1.8, by the owner's word: typed shell commands (G2, L3), file tools confined to a workspace (G15, L9), and the proof of "allowed only after a person's approval" (G3, L4). Nothing of them is started.

**Numbers.** S591 to S595 follow S590 in sequence, as S586 to S590 did, inside the block S550 to S599 that E3's plan reserved and left unused past its own rulings.

## S591 Every property by name (owner, 2026-12-05)

A report says which properties it checked. Until v1.7 a `CLEAN` verdict printed its instance and its stages, and listed by name only the properties that failed, were vacuous or were not run, so a reader could not tell from a `CLEAN` which properties it covered. The rule is in PT12.3a: every verdict lists every property it checked, by name, kind and outcome, in the text and in the JSON report. It adds lines and fields and changes no verdict.

## S592 One decision per approved call (owner, 2026-12-05)

An escalated call that a person approves wrote three gate events (escalated, approved, then the re-proposal's allow), and the risk report counted it twice: under its item as escalated and approved, and again as an allow in its scope. The rule is in PT9.2: a call is one decision with its history. The journal stays append-only and keeps every event; the event that ends a decision of several events carries its `history`, and every count of the gate's work (PT34.4) counts decisions. A journal written before v1.8 is read by grouping each intent's events, so no journal is rewritten and no program changes. The kept risk reports change where they counted an approved call twice.

**Amendment 1 (2026-12-05, from the separate writer's report on 08222f41, before any code).** The first text gave `history` to the event that ends a decision of several events, and then listed only three such events; a recheck makes others. Now every gate event of a call after its first carries `history`, so the rule needs no list. `settled` is not a decision event. `at` is the event's time and `reason` its recorded reason. An allow of an approved call is never counted in its scope, whatever follows.

**Readings the code took, for the owner (2026-12-05).** Three points the text leaves open were read as follows, and wait for the owner's word.

- **"After its first."** The first gate event of a call carries no `history`, and an empty `history` is not written. So a call whose only earlier gate events are not decision events (a `held` proposal, a `late` engine answer) writes its first decision event with no `history`, as v1.7 did.
- **Events that are not decisions.** A `held` event and a `late` record of the engine are gate events of a call: written after a decision event of the call, each carries the `history` of the decision events before it. A `settled` event carries none, as the amendment says. The writer's tests do not reach `held` or `late` after a decision event.
- **A rechecked call later denied `stale-allow`.** Its allows count once in its scope, and its denial is also the runtime's refusal `stale-allow`. The other reading (a call that ends in a denial has no allow) gives one fewer allow in the desk of `test/s592-one-decision.test.mjs` (3 to 2) and in RT10 of `test/s586-report.test.mjs` (3 to 2). No kept store under `docs/examples/risk-report/` holds a recheck or a `stale-allow` denial, so either reading leaves the published reports as they are.

## Conclusion

v1.8 closes the gaps the harnesses met first, each without breaking a program written for v1.7, and leaves the three larger changes for later.
