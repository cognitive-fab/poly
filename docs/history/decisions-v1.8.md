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

**Readings the code took, for the owner (2026-12-05).** Three points the text leaves open were read as follows; the owner's rulings follow them.

- **"After its first."** The first gate event of a call carries no `history`, and an empty `history` is not written. So a call whose only earlier gate events are not decision events (a `held` proposal, a `late` engine answer) writes its first decision event with no `history`, as v1.7 did.
- **Events that are not decisions.** A `held` event and a `late` record of the engine are gate events of a call: written after a decision event of the call, each carries the `history` of the decision events before it. A `settled` event carries none, as the amendment says. The writer's tests do not reach `held` or `late` after a decision event.
- **A rechecked call later denied `stale-allow`.** The code read its allows as counting once in its scope. The owner ruled the other way (below).

**The owner's rulings on the readings (2026-12-05).** Readings 1 ("after its first") and 2 (`held` and `late` records carry the history) are accepted. Reading 3 is not: **a call is counted by its final outcome.** A call that ends in a denial, a `stale-allow` denial included, or in a timeout with no approval has no allow in its scope. The same ruling settles S593's timeout reading. PT34.4 states it; the separate writer's expectations change (the S592 desk and RT10 of `test/s586-report.test.mjs` from 3 to 2, the S593 desk from 2 to 1), then the report's code. No kept store under `docs/examples/risk-report/` holds such a call, so the published reports do not move.

## S593 Abstention as an outcome (owner, 2026-12-05)

A model may answer "I cannot decide". Until v1.7 a decision answered one finite type, so a host that wanted the answer's kind read it itself and dispatched a fact (E3's `Metered`, the harness plan's `Read(kind)`), and the checker trusted that reading. The rule is in PS4.4a, PT9.2 and PT9.7 rule 6: a decision that writes `abstained -> A(args)` has an abstention as a typed outcome; the runtime turns a provider's abstention into an escalation with the reason `abstained`, the model's own words kept by digest; the journal records the call, the escalation and its end.

How the text decides what the owner's words leave open:

- **Opt-in.** Only a decision that writes `abstained` has the outcome. Without it a provider's abstention is outside the type and `failed` runs, as before, so no program changes.
- **What a person's approval means.** It has the decision asked again, as an approved re-proposal: the person has read the reason and may have changed what the decision reads. With no approval before the timeout, the machine receives `A`, so it is never left waiting.
- **The bound.** An abstention counts as a `Recheck` (S147): an intent goes back to the gate after an allow at most twice in all. At the bound the abstention is the call's result and `A` is delivered. This adds one action and no state to PT9.7's machine, and changes no field, so an intent kept by v1.7 is still a state of the machine (the additive form `WindowLapsed` took in v1.3). A flag carried through `Allowed` and `Running` would have bounded it to one escalation, at the price of changing the shape of states already kept.
- **Not in v1.8.** A routed decision's tiers do not abstain (`PL6205`). The rest of L1 (an answer as a tagged union with `Content` payloads and the provider's stop reason) is not in v1.8, and `examples/harness` keeps its `Metered` fact.
- **Amendment 1 (2026-12-05, from the separate writer's report on eb1f9703, before any code).** Three corrections. The `abstained` completion is explored over its parameters' check domains, as `failed`'s is; the constants it is written with are what the runtime delivers. A decision that does not write `abstained` keeps v1.7's path exactly (the call fails and ends `exhausted`, wired to `failed`), with no new record. A real intent takes `Abstain` only at bound 1, since a decision is tried once; and a call that abstains twice is one `abstained` escalation in the risk report. An allow of a call a person approved after an abstention is not counted in its scope, by S592's rule.
- **A reading, ruled (2026-12-05).** The writer read a call allowed, escalated by its abstention and denied at the timeout, with no approval, as keeping its allow in its scope. The owner ruled that a call is counted by its final outcome (S592's rulings above): it has no allow in its scope, and the S593 desk's scope count is 1, not 2.
- **The name.** The Polyx advisor's `abstain` (PA, JF7) declines to advise; a decision's abstention declines to answer and goes to a person. The two are different words in the glossary of the release notes.

## S594 A stop that reaches child machines (owner, 2026-12-05)

Until v1.7 a parent's terminal state cancelled its attached children (PT6.4), and its detached children got nothing: a harness that stopped a session had to send `Stop` to each child itself and prove each child handled it (G5). The rule is in PS7.5a and PT6.4: a detached spawn may wire a stop, `on parent terminal -> A`; the runtime sends it to the child when the parent stops, whatever the child is doing; the checker proves that the stop stops the child from every state it can be in (`PL5106`); and the journal records, for each child, whether the stop took effect, read from the child's state after its step.

How the text decides what the owner's words leave open:

- **What stops a machine.** Reaching a terminal state, as for attached children; there is no new operator command.
- **Opt-in.** A detached spawn wires a stop or does not. A detached spawn could not write `on parent terminal` before v1.8, so no program changes.
- **"Took effect".** The record is written after the child's step and says what the step did: `stopped`, `refused`, `not-terminal` or `already-terminal`. The checker's `PL5106` makes `stopped` the only outcome of a `CLEAN` program.
- **Every descendant.** A stopped child stops its own wired children, so the stop reaches the whole tree of wired spawns.
- **Not in v1.8.** Cancelling an effect or a decision in flight (the second half of the harness plan's L5) is not done; its late completion is refused as a step of a terminal instance.
- **Amendment 1 (2026-12-05, from the separate writer's report on b3b66dc5, before any code).** The grammar gains the bare form `on parent terminal -> A` for a detached spawn. Detached families stay `PL0901` (S60): opening them would need their configuration semantics, which v1.8 does not take on, so a stop is wired to single children and `detachedStops` has one entry per wired spawn. The data sent is `{ reason }` to a stop that declares it and `{}` to one with none. The record's `child` is the child's instance id, `reason` is present only for `refused`, a repeat dedupes by action id and by the record a pass finds, and an attached child already terminal is recorded `already-terminal`. The crash resend and the record's transaction are not reachable by a separate writer; the author tests them.

## S595 Narrowed grants at spawn (owner, 2026-12-05)

A subagent must not exceed its parent (harness plan P4, G8), and its model calls must count against the session's budget (G7). Until v1.7 a spawn carried no grants and no budget: a child ran in its own scope with its own policy, a mandate chain came only from the verifier adapter, and budgets had no cap per session or per child. The rule is in PS8.9a, PS18.4b and PT6.4: `spawn detached … with grants { kinds } [budget b cap …]`; the checker refuses a spawn whose grants name a kind its parent does not hold (`PL6848`); at run time the grants are a mandate scope narrowed along the spawn chain, and a proposal outside it is denied `outside-mandate`; a budget given at spawn adds a cap for the child and makes its calls count against the parent's cap per run.

How the text decides what the owner's words leave open:

- **What a grant is.** An effect kind, as the mandate scope of PS8.9 names allowed actions; not a label, a target or a payload value ("spawn syntax only; no other change to grants").
- **What a parent holds.** The kinds of its own effects and decisions, narrowed by the grants it was itself started with. A parent cannot grant a tool it does not declare.
- **Detached only.** An attached child shares its parent's cascade and scope.
- **Amendment 1 (2026-12-05, from the separate writer's report on 646e1e97, before any code).** The grammar admits an empty grants set, which the check refuses (PL1201). The embedded surface gains `grants` and `budget` in `spawn`'s options, and a detached spawn's stop without `complete` (S594 had left the embedded surface out). The grants check comes before the budget check. A spawn cap below one call's reservation, and a spawn budget no child decision uses, are not checked in v1.8. A defect of v1.7 is fixed with S595: a decision's budget is read from its own instance's machine, not from the first machine that declares a decision of that name (PS18.4a). **For the owner:** what a machine holds is narrowed by the spawns that start it, not by its ancestors, so a grant that a spawn with no grants in between makes ineffective checks CLEAN and is denied at run time.
- **The parent's budget.** The parent's address for `b`'s cap per run, and the spawn caps above it: a child's calls count against both, so a session's cap per run bounds its subagents' spend under `b`. Only a spawn that names the budget extends the chain, so no program written before v1.8 reserves anywhere new.

## The full suite at cf295446 (owner's word, 2026-12-05)

The suite on the AMD box found tests that the five items changed and that no item's touched set had run: RT15 of `test/after/s586-untagged-bytes.test.mjs` and IAC10 of `test/after/ex-inbox-invariant.test.mjs` read `poly check`'s text and report, which S591 adds property lines and `properties` to; the catalogue test of `poly-lang` lacked a case for PL6205 and PL6848; and DB3 of the demo baseline found the word refund in S592's example of PT9.2 (renamed in 049354cf). A separate writer brought the three tests to the specification in eaaa88a6. **A departure from rule 7a, marked here:** to find why RT15's report hash moved, that writer read the diffs of the toolchain's sources since v1.7.0 and measured codes with the toolchain, beyond the specification alone; the assertions follow PT12.3a, PT10r and PS8.9a, and the deciding evidence was a measured hash. RT15 now keeps a local copy of the project branch of `recordPolicy` (its fixture returns a hash, not the report), which drifts if that fixture changes; returning the report from `test/fixtures/s586/untagged-policies.mjs` would remove it, and waits for the owner.

## v1.8.1, a patch release (owner, 2026-12-22)

Three fixes, each under rule 7a, found after v1.8.0 by the harnesses built on it (native, agensh) and by a code review. They are recorded here, with the release they patch, as v1.5.1 recorded S585. Nothing of v1.9 or later is in v1.8.1: the exec-target digest and the proof verdict (S596, S597) stay on their own branch. **Numbers.** S598 and S599 close the block S550 to S599; S600 opens the next.

### S598 A used module is checked with its own price tables (bug fix, requested 2026-12-20)

Found by the polyness native harness. When a module uses another, to spawn its machine for example, `poly check` checks the used module with no price tables: `resolveRouting` reads only the files the checked module names, beside its own source. So a priced or budgeted decision in the used module is refused with `PL1001 in module <used>, line N, which this program uses: decision agent: no price table at prices/main.json beside the source`, though the file is there, and the same module checked on its own is CLEAN. The rule is in PT10r, "A used module's files": a used module is checked with its own price tables and maps, resolved beside its own source; a file missing there is the same `PL1001`, naming the used module and its line, at this program's `use`. A program that uses no module, or one that names no file, is unchanged.

**What the separate test writer covers.** A two-module fixture: a parent that uses a child module and spawns its machine, the child declaring a decision priced (`prices "<file>" max input tokens I max tokens N`) and under a budget, with the price table beside the child's source: `poly check` of the parent is CLEAN. The same fixture with the child's table removed: `PL1001`, its message naming the child's module and its line, and `no price table at <path> beside the source`. A guard: the child checked on its own is CLEAN.

**Effect on existing programs.** A program the bug refused now checks as its used modules do alone. No program that checked before changes its verdict.

### S599 A step that only sends is not read as an emission from polyrun's report (bug fix, requested 2026-12-22)

Found by the agensh harness on v1.8.0. `poly check` gave `PL2501 LOWERING_MISMATCH` on a machine with effects and a path property when an accepted step only sends a message and leaves its state unchanged. The cause is in the layer where poly reads polyrun's report, not in polygraph and not in the lowering: polyrun's `check-effects` (vendored, unchanged) reports `identity-accept-emits` for any intent of a state-preserving accepted step, sends included, which is its own rule; poly's lowering correctly writes a send as a mapper intent (S58); and poly-ref, following S33 and S63, does not count the send, so poly's effects stage read the two as disagreeing. The rule is in PT5's "Emit without state change (S33)", "A step that only sends (S599)": a polyrun report at a step that poly-ref confirms as sending only is an agreement, recorded as a note; every other disagreement is still `PL2501`, and a state-preserving step that emits an effect, a timer or a child intent is still `PL4002`, with or without a send beside it.

**What the separate test writer covers.** A machine with an effect and a path property whose accepted step, in some state, only sends and leaves its state unchanged: the check has no `PL2501` and no `PL4002`, the verdict is CLEAN, and the effects stage carries the note. The reverse cases, each a `PL4002` naming its action: a state-preserving accepted step that emits an effect; one that arms a timer; one that spawns a child; and each of these when the same step also sends a message. A guard: a program whose state-preserving steps emit nothing checks as before.

**Effect on existing programs.** A program the bug refused with `PL2501` now checks; no other verdict changes.

### S600 An attached child is lowered for the product check as its own stages lower it (review finding, 2026-12-22)

Found by the code review of S598. The composition stage of `poly check` lowers each attached child machine for polyrun's `check-product` with the program and the sandbox setting only, while the child's own stages also give the lowering the channels and the module's price tables, calibration maps and provider profiles. So a child with a priced or budgeted decision is lowered without its price table: the composition stage reads it as refused at lowering, or with artefacts other than its own check's, though its own check is CLEAN. The rule is in PT7: a child is lowered for the product check with the same inputs as its own stages.

**What the separate test writer covers.** A parent machine that spawns an attached child of its module and has a compose invariant, the child declaring a decision priced (`prices "<file>" max input tokens I max tokens N`) and under a budget, the price table beside the source: the composition stage runs polyrun's check-product and the check is CLEAN, with the child's own stages CLEAN. The same program with a compose invariant the product breaks: a finding of the composition stage, not a refusal. A guard: a parent whose child names no price table checks as before.

**Effect on existing programs.** A program whose attached child names no price table, map or provider is lowered as before. One whose child does is now checked as a product, where it was listed not run.

## Conclusion

v1.8 closes the gaps the harnesses met first, each without breaking a program written for v1.7, and leaves the three larger changes for later. v1.8.1 fixes three defects found in use, each with its own ruling, and changes nothing else.
