# Status

The one record of work in flight (W7, `docs/history/decisions-process.md`). Read it first when resuming. Each open branch has its state and next action; each open item has a destination. Updated last in any multi-step operation (W10).

*Updated 2026-12-23, with v1.8.1 released.*

## Released

- **v1.8.1** is tagged and pushed (2026-12-23), a patch release on v1.8.0: S598 (a used module's price tables), S599 (a step that only sends), S600 (an attached child's price tables in the product check). Release run on the laptop, in a clean worktree at `f374c807`: main group 4,749 of 4,758, after group 206 of 207, the failures S116 and its use in account-independence (this machine's Claude Code is 2.1.354, not the frozen 2.1.287). Notes: `docs/release-notes-v1.8.1.md`.
- **v1.8.0** is tagged and pushed (2026-12-06), at the merge `9931dc79` of `v1.8` into `main`: S591 to S595, the owner's rulings, the review of S591. Release run on the AMD box at `cd2cde80`: main group 4,718 of 4,736, after group 204 of 207, every failure the box's setup or the parallel load. Notes: `docs/release-notes-v1.8.md`. The GitHub release is not made.
- **v1.7.0** is tagged and published on GitHub (2026-11-09): `poly guide`, `poly rules`, the refund-twice example, finding 38. Notes: `docs/release-notes-v1.7.md`.
- **`main` = `origin/main`**, pushed 2026-11-10: S590 (the working practice, `CLAUDE.md` W1 to W11, this file), the old branches settled, the merges of `proposal-extensions` and `v1.4`, the licence files (GitHub now reports the repository as Apache-2.0), and the VS Code grammar's two S586 keywords.
- The v1.7.0 release run was the first on the AMD box (W4). Three M3 files and pii-guard's PG12 need the laptop until the box has Claude Code 2.1.287 and edgepii (see *Open items*).

## Branches not merged into `main`

| Branch | Last commit | What it holds | Next |
|---|---|---|---|
| `agentlab` | `7219ba50`, 2026-11-04 | The Agent Lab demo: P1 and P3 done, P2 step 1 (the gateway adapter's design note). Not deployed. Pushed to GitHub on 2026-11-09 for safekeeping. | Waiting for the owner: P2, P4 and P5. |

The other old branches were settled on 2026-11-09 (`docs/history/decisions-process.md`). Each tip is kept as a tag `archive/<branch>`, pushed to GitHub. `aside-measure-verdicts`, `cleanup`, `archlens` and `public-ready` were deleted; `proposal-extensions` and `v1.4` are merged into `main`. Every local branch merged into `main` was deleted on 2026-11-10, except seven still checked out in sibling worktrees (`poly-demo`, `poly-m4`, `poly-pii`, `poly-ext`, `poly-risk`, `poly-v14`, and `poly-lab` for `agentlab`); removing those worktrees is the owner's call, since `poly-lab` holds uncommitted changes.

## Open items

| Item | Where | Destination |
|---|---|---|
| Signed rules: admission refuses a build that drops or changes a signed machine or configuration rule. | `docs/proposals/signed-rules.md` (owner's answers 2026-11-08) | v2.0. |
| Finding 33, the part left open: the hygiene file's waits are wall-clock, and `(c1)` to `(c3)` can fail under load. | `docs/examples/language-findings.md` | Left open by the owner on 2026-11-01; a margin on `quietMs` and `maxMs` would close it if the owner rules so. |
| Finding 34: a budget-triggered `escalate-once` has no test, for lack of a fixture. | finding 34 | The owner's call: a fixture and a test in a later release, or discarded as covered by the rule's text. |
| Finding 35, not built: a poisoned instance of a service machine; PT9.7's comparison of a non-service machine after an allow; a send verdict's `reads`. Questions: is a service machine that is also the emitter listed under `singletons`; may two instances of a service machine exist. | finding 35 | The owner's call: a ruling on the two questions first, then the tests under rule 7a. |
| The Slack provider id in the concierge's kept journal. | `docs/history/decisions-risk.md` | Ruling: accepted for now (owner, 2026-11-07, `decisions-risk.md`); reopened if a bot posts where a channel names a person. |
| `poly rules` reads `.poly` sources only; embedded `.ts` modules are not listed. `--check` calls a rule changed when only its line moved. | PT14, `poly rules` as built | A later release, if the owner asks. |
| The AMD box lacks Claude Code 2.1.287 (it has 2.1.19) and edgepii. | `C:\Users\jjdub\poly-box-tools\README.md` | Waiting for the owner, an action: installing Claude Code 2.1.287 (`claude install 2.1.287`) and edgepii on the box. Until then the M3 files and PG12 run on the laptop. |
| S595: what a machine holds is narrowed by the spawns that start it, not by its ancestors, so a grant that a spawn with no grants in between makes ineffective checks CLEAN (the runtime denies it). | `docs/history/decisions-v1.8.md`, S595 amendment 1 | Waiting for the owner: keep as specified, or make holds follow ancestors (a later release). |
| A configuration's `leads to` over a detached group counts a member never created as a counterexample; `eventually` does not (PS13.6 as built, poly-ref `config.ts`). Met by S594's writer, who narrowed its antecedents. | `test/fixtures/s594/session.poly`, commit `b86b357f` | A finding to write, then the owner's call; outside v1.8. |
| Polywatch, outside v1.8's scope: an approval inside a report's period whose escalation is before it is not credited to the item (S586's report). | `packages/poly-check/src/report.ts` | A finding to write, then the owner's call. |
| The review of S591 (96c6769b, its box run 868 of 871 with 1 skipped and 2 to-do, none failed): a configuration lists only the never statements it checked; one left to another configuration is not listed there. | `test/s591-review.test.mjs`, PT12.3a | Waiting for the owner: keep, or list it not-run naming the configuration that checks it. |
| RT15 keeps a local copy of the project branch of `recordPolicy` (its fixture returns a hash, not the report). | `test/after/s586-untagged-bytes.test.mjs`, eaaa88a6 | Waiting for the owner: return the report from `test/fixtures/s586/untagged-policies.mjs` and drop the copy, or keep it. |
| `poly journal verify` writes to a kept store. | seen while reading the kept stores of `docs/examples/risk-report/` | A finding to write, then the owner's call on whether a verify may write. |
| PT34.5 of `test/s586-examples.test.mjs` reads every name ending in `.poly` in `examples/airline-desk`, so a build folder `.poly/` left by `poly check` makes it fail (met at `982bead7`, 2026-12-22); a clean checkout passes. | `test/s586-examples.test.mjs` | A later release: the test reads files only. Not changed in v1.8.1, by the owner's word. |
| The branch `exec-digest` (S596, S597, a program digest on an exec target and an external proof verdict) has its specification and rulings; the separate writer's tests and the code wait for the owner's word. It is not in v1.8.1. | `exec-digest`, `docs/history/decisions-v1.9.md` there | Waiting for the owner: rule 7a steps b and c. |
| The demo baseline's kept runs (TypeScript and poly arms on one prompt) are not made. | `demo/baseline/README.md` | Waiting for the owner, an action: the kept runs, in the owner's own terminal (the README says how). |

## Conclusion

Everything shipped is in v1.8.1, tagged on `main` and pushed with it. `agentlab` waits for the owner, and every open item above has a destination or names what it waits for from the owner.
