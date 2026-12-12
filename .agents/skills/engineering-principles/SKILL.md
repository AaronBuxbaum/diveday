---
name: engineering-principles
description: How to shape a change and encode a lesson. Use before a non-trivial change, before a second fix for one failure, and when a mistake has happened twice.
---

# Engineering principles

Six rules for shaping a change, then the order for encoding a lesson. Name the principle that
changed a decision in the pull request's `## How`.

## Shaping a change

1. **Smallest change that solves it.** Bias to deletion. A new abstraction, layer or option needs
   a second caller that exists today.
2. **Remove before adding.** Delete the dead path, the redundant check and the stub first, then
   build on what is left.
3. **Fix the root cause.** Trace the symptom to the first place the state went wrong and fix it
   there. A guard clause is a fix only when the state it handles is legitimate.
4. **Question the premise after two failed fixes.** When two fixes that share one assumption fail
   the same check, write the assumption down and test it directly before writing a third.
5. **Build the tool.** Work done more than a few times by hand becomes a codemod, script or
   generator, committed so a reviewer can rerun it.
6. **Pin behaviour before moving structure.** A refactor starts with a test that passes before the
   move and after it, through the interface callers use (**codebase-design**'s seam).
7. **Prove it on the real thing.** Run the feature and read the actual value. A passing compile, a
   proxy or a subagent's report is not proof.

## Encoding a lesson

A mistake that has happened twice is a class. Fix the class at the highest level that works, and
say in `## How` why a higher level did not.

1. **Structure.** Change the code so the mistake cannot be written: one owner for each piece of
   state, one supported way to do each task, internals that the wrong import cannot reach, one
   source of truth in place of two lists kept in step. Delete the old way an agent would copy.
2. **Types.** Make the bad state fail to compile.
3. **A lint rule or guard.** Only when bad code still compiles. Its message names the file, type
   or function to use instead, because that message is the only guidance an agent reads at the
   moment it goes wrong. Prove the check fails on a real past instance.
4. **A test** of the behavior a person can observe.
5. **Prose, last.** A rule in `AGENTS.md`, `.claude/rules/` or a skill only for a judgment call
   that nothing can check. Nothing fails when an agent skips it.

A guard is retired in the change that makes its mistake impossible. A written rule that restates
a guard, a type or the code is deleted.
