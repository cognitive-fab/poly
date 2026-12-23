# poly · Decisions: v1.9

*Cognitive Fab · December 2026 · rulings for the next version*

## S598 A used module is checked with its own price tables (bug fix, requested 2026-12-20)

Found by the polyness native harness. When a module uses another, to spawn its machine for example, `poly check` checks the used module with no price tables: `resolveRouting` reads only the files the checked module names, beside its own source. So a priced or budgeted decision in the used module is refused with `PL1001 in module <used>, line N, which this program uses: decision agent: no price table at prices/main.json beside the source`, though the file is there, and the same module checked on its own is CLEAN. The rule is in PT10r, "A used module's files": a used module is checked with its own price tables and maps, resolved beside its own source; a file missing there is the same `PL1001`, naming the used module and its line, at this program's `use`. A program that uses no module, or one that names no file, is unchanged.

**What the separate test writer covers.** A two-module fixture: a parent that uses a child module and spawns its machine, the child declaring a decision priced (`prices "<file>" max input tokens I max tokens N`) and under a budget, with the price table beside the child's source: `poly check` of the parent is CLEAN. The same fixture with the child's table removed: `PL1001`, its message naming the child's module and its line, and `no price table at <path> beside the source`. A guard: the child checked on its own is CLEAN.

**Effect on existing programs.** A program the bug refused now checks as its used modules do alone. No program that checked before changes its verdict.

## S599 A step that only sends is not read as an emission from polyrun's report (bug fix, requested 2026-12-22)

Found by the agensh harness on v1.8.0. `poly check` gave `PL2501 LOWERING_MISMATCH` on a machine with effects and a path property when an accepted step only sends a message and leaves its state unchanged. The cause is in the layer where poly reads polyrun's report, not in polygraph and not in the lowering: polyrun's `check-effects` (vendored, unchanged) reports `identity-accept-emits` for any intent of a state-preserving accepted step, sends included, which is its own rule; poly's lowering correctly writes a send as a mapper intent (S58); and poly-ref, following S33 and S63, does not count the send, so poly's effects stage read the two as disagreeing. The rule is in PT5's "Emit without state change (S33)", "A step that only sends (S599)": a polyrun report at a step that poly-ref confirms as sending only is an agreement, recorded as a note; every other disagreement is still `PL2501`, and a state-preserving step that emits an effect, a timer or a child intent is still `PL4002`, with or without a send beside it.

**What the separate test writer covers.** A machine with an effect and a path property whose accepted step, in some state, only sends and leaves its state unchanged: the check has no `PL2501` and no `PL4002`, the verdict is CLEAN, and the effects stage carries the note. The reverse cases, each a `PL4002` naming its action: a state-preserving accepted step that emits an effect; one that arms a timer; one that spawns a child; and each of these when the same step also sends a message. A guard: a program whose state-preserving steps emit nothing checks as before.

**Effect on existing programs.** A program the bug refused with `PL2501` now checks; no other verdict changes.

## S600 An attached child is lowered for the product check as its own stages lower it (review finding, 2026-12-22)

Found by the code review of S598. The composition stage of `poly check` lowers each attached child machine for polyrun's `check-product` with the program and the sandbox setting only, while the child's own stages also give the lowering the channels and the module's price tables, calibration maps and provider profiles. So a child with a priced or budgeted decision is lowered without its price table: the composition stage reads it as refused at lowering, or with artefacts other than its own check's, though its own check is CLEAN. The rule is in PT7: a child is lowered for the product check with the same inputs as its own stages.

**What the separate test writer covers.** A parent machine that spawns an attached child of its module and has a compose invariant, the child declaring a decision priced (`prices "<file>" max input tokens I max tokens N`) and under a budget, the price table beside the source: the composition stage runs polyrun's check-product and the check is CLEAN, with the child's own stages CLEAN. The same program with a compose invariant the product breaks: a finding of the composition stage, not a refusal. A guard: a parent whose child names no price table checks as before.

**Effect on existing programs.** A program whose attached child names no price table, map or provider is lowered as before. One whose child does is now checked as a product, where it was listed not run.

## Conclusion

S598 makes a used module check as it does on its own: its price tables are read beside its own source. S599 reads polyrun's report through S63, so a step that only sends is no longer a toolchain disagreement. S600 lowers an attached child for the product check as its own stages lower it.
