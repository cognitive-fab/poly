# poly v1.8.1: a used module's price tables, a step that only sends, and a child's price tables in the product check

Not tagged. This document is the draft; the tag waits for the release run.

v1.8.1 is a patch release on v1.8.0. It fixes three defects found after v1.8.0, two by the agent harnesses built on it (the native harness and agensh) and one by a code review, each under rule 7a: the specification first, then tests by a separate writer who had read only it, then the code. It holds only these fixes: no new syntax, format or command. The rulings are in `docs/history/decisions-v1.8.md`, "v1.8.1, a patch release".

## A used module is checked with its own price tables (S598, PT10r)

Found by the native harness. A module that uses another, to spawn its machine for example, had the used module checked with no price tables, so a priced or budgeted decision there was refused `PL1001 ... no price table at <path> beside the source` though the file was there, and the same module checked on its own was CLEAN.

- **The fix.** A used module is checked with its own price tables and calibration maps, read beside its own source. A table missing there is the same `PL1001`, reported at this program's `use`, naming the used module and its line.
- **Commits.** Specification `a6623ba6`; the writer's tests `ff35431b`; code `5e829f78`.
- **Tested.** The writer's tests pass, 6 of 6 (4 failed before the fix). The check pipeline's files (`use`, `decision-budget`, `routing-decl`, `routing-rulings`, `detached`, `stage-verdicts`, `check-cache`) pass, 120 of 120.

## A step that only sends is not a toolchain disagreement (S599, PT5)

Found by agensh. `poly check` gave `PL2501 LOWERING_MISMATCH` on a machine with effects and a path property when an accepted step only sent a message and left its state unchanged. polyrun's `check-effects` reports `identity-accept-emits` for any intent of such a step, a send included, by its own rule; poly-ref, by S33 and S63, does not count a send; and the effects stage read the two as disagreeing. The cause was in the layer where poly reads polyrun's report: polyrun is unchanged.

- **The fix.** When poly-ref confirms that polyrun's example ends in a step that is accepted, keeps its state and produces sends alone, the engines agree: the effects stage records a note, and adds no diagnostic. Every other disagreement is still `PL2501`, and a state-preserving step that emits an effect, a timer or a child intent is still `PL4002`, with or without a send beside it.
- **Commits.** Specification `b7a902f1`; the writer's tests `471c24a0`; code `d6ae2d6e`.
- **Tested.** The writer's tests pass, 9 of 9 (2 failed before the fix; the 7 guards, the reverse cases among them, passed before and after). `effects`, `sends`, `checkout`, `s526-impact`, `s588-refund-twice` and `stage-verdicts` pass, 78 of 78.

## A child's price tables in the product check (S600, PT7)

Found by the code review of S598. The composition stage lowered each attached child for polyrun's `check-product` with the program and the sandbox setting only, so a child with a priced or budgeted decision was lowered without its price table and the check stopped with an error, though the child's own stages were CLEAN.

- **The fix.** A child is lowered for the product check with the same inputs as its own stages: the program, the sandbox setting, the channels, and the module's providers, price tables and maps.
- **Commits.** Specification `da0159ca`; the writer's tests `8ad1dfc2`; code `3048ca95`.
- **Tested.** The writer's tests pass, 3 of 3 (2 failed before the fix). The composition files (`children`, `families`, `oms`, `records`, `review-m1`, `review-m4-checker`, `s589-rules`, `s591-properties`, `stage-verdicts`, `decision-budget`) pass, 141 of 141.

## Effect on existing programs

None that checked before changes its verdict. A program refused by one of the three defects now checks as its parts do alone: a used module or an attached child with a price table, or a step that only sends. A program with none of these is checked as in v1.8.0.

## The test runs on v1.8.1

To be filled in from the release run.

## Known limits

The limits of v1.8.0 hold (`docs/release-notes-v1.8.md`).

## Conclusion

To be written after the release run.

## Glossary

- **Used module:** a module this program names with `use`, to spawn its machine or for its types.
- **Price table:** the file a priced decision names, giving its provider's prices per million tokens (PS18.3).
- **Product check:** polyrun's `check-product`, which checks a parent machine with its attached children as one joint machine (PT7).
- **Rule 7a:** the order of work: the specification first, then tests from someone who has read only it, then the code.
