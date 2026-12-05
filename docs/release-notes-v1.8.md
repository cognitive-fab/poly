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

## The test runs on v1.8.0

To be filled in from the release run on the AMD box.

## Known limits

The limits of v1.7.0 hold (`docs/release-notes-v1.7.md`).

## Conclusion

To be written when the five items have landed.

## Glossary

- **Property:** a rule a program states about its behaviour, checked by `poly check`: an invariant, a step, reject, path or compose property, a `never` statement, or a liveness property.
- **Outcome:** what the check found for one property: held, a finding, vacuous, not run, or ruled out.
- **Rule 7a:** the order of work: the specification first, then tests by someone who has read only it, then the code.
