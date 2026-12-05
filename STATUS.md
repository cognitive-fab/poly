# Status

The one record of work in flight (W7, `docs/history/decisions-process.md`). Read it first when resuming. Each open branch has its state and next action; each open item has a destination. Updated last in any multi-step operation (W10).

*Updated 2026-12-05, with S592 landed on `v1.8`.*

## Released

- **v1.7.0** is tagged and published on GitHub (2026-11-09): `poly guide`, `poly rules`, the refund-twice example, finding 38. Notes: `docs/release-notes-v1.7.md`.
- **`main` = `origin/main`**, pushed 2026-11-10: S590 (the working practice, `CLAUDE.md` W1 to W11, this file), the old branches settled, the merges of `proposal-extensions` and `v1.4`, the licence files (GitHub now reports the repository as Apache-2.0), and the VS Code grammar's two S586 keywords.
- The v1.7.0 release run was the first on the AMD box (W4). Three M3 files and pii-guard's PG12 need the laptop until the box has Claude Code 2.1.287 and edgepii (see *Open items*).

## Branches not merged into `main`

| Branch | Last commit | What it holds | Next |
|---|---|---|---|
| `v1.8` | `S592` landed, 2026-12-05 | The owner's v1.8 scope (`docs/history/decisions-v1.8.md`), five items under rule 7a: S591 (every property by name) and S592 (one decision per approved call) landed; S593 (abstention), S594 (a stop that reaches child machines) and S595 (narrowed grants at spawn) to come. Release notes draft: `docs/release-notes-v1.8.md`. Not pushed, not tagged. | S593's specification. The full suite and the tag wait for the owner's word. |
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
| S592's three readings ("after its first", `held` and `late` records after a decision, a rechecked call denied `stale-allow`). | `docs/history/decisions-v1.8.md`, S592 | Waiting for the owner: a word on each reading. No kept report moves either way. |
| `poly journal verify` writes to a kept store. | seen while reading the kept stores of `docs/examples/risk-report/` | A finding to write, then the owner's call on whether a verify may write. |
| The demo baseline's kept runs (TypeScript and poly arms on one prompt) are not made. | `demo/baseline/README.md` | Waiting for the owner, an action: the kept runs, in the owner's own terminal (the README says how). |

## Conclusion

Everything shipped is in v1.7.0, and `main`, pushed, holds the working practice, the merged branches and the licence. `v1.8` is in progress on its own branch, `agentlab` waits for the owner, and every open item above has a destination or names what it waits for from the owner.
