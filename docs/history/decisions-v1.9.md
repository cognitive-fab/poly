# poly · Decisions: v1.9

*Cognitive Fab · December 2026 · rulings for the next version*

## S598 A used module is checked with its own price tables (bug fix, requested 2026-12-20)

Found by the polyness native harness. When a module uses another, to spawn its machine for example, `poly check` checks the used module with no price tables: `resolveRouting` reads only the files the checked module names, beside its own source. So a priced or budgeted decision in the used module is refused with `PL1001 in module <used>, line N, which this program uses: decision agent: no price table at prices/main.json beside the source`, though the file is there, and the same module checked on its own is CLEAN. The rule is in PT10r, "A used module's files": a used module is checked with its own price tables and maps, resolved beside its own source; a file missing there is the same `PL1001`, naming the used module and its line, at this program's `use`. A program that uses no module, or one that names no file, is unchanged.

**What the separate test writer covers.** A two-module fixture: a parent that uses a child module and spawns its machine, the child declaring a decision priced (`prices "<file>" max input tokens I max tokens N`) and under a budget, with the price table beside the child's source: `poly check` of the parent is CLEAN. The same fixture with the child's table removed: `PL1001`, its message naming the child's module and its line, and `no price table at <path> beside the source`. A guard: the child checked on its own is CLEAN.

**Effect on existing programs.** A program the bug refused now checks as its used modules do alone. No program that checked before changes its verdict.

## Conclusion

S598 makes a used module check as it does on its own: its price tables are read beside its own source.
