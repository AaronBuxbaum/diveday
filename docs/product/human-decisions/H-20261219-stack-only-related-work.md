# H-20261219-stack-only-related-work: Does every branch stack, related or not?

- **Status:** Implemented
- **Human owner:** Product owner

## Decision or approval needed

**Does every branch stack on the newest open one, related or not?** Stacking unrelated work tied finished changes to whichever layer was stuck, and a lower layer's passing `CI result` read as tested when nothing ran.

## Minimum outcome to record

Whether unrelated work may leave the stack, and what a lower layer's `CI result` says.

## Outcome

**Decided 2026-12-19 (Aaron Buxbaum, on issue #5131):** "stack only related work". Dependent work keeps stacking; work whose files `node scripts/stack-map.mjs` shows disjoint from the open stack may be cut from `main`. A lower layer's `CI result` says it is covered by the top pull request, not a plain success. Recorded as an amendment to ADR [20261105-ci-runs-on-the-top-of-the-stack](../../architecture/decisions/20261105-ci-runs-on-the-top-of-the-stack.md).

How it is held:

- A branch cut from `main` is in no stack, so `stack-gate` (`Top of the stack?`) already runs its CI in full; nothing changed there.
- `stack-gate` outputs `covered_by`, the top's number, for a layer it skips. The `CI result` job keeps its success and titles its own check run (`job.check_run_id`, `checks: write`) "Covered by #<top>" through `node scripts/ci-stack-gate.mjs --cover`. An API refusal leaves the check untitled and the run summary still names the top.
- Rejected: a neutral check, or skipping `ci-result` for a check the gate posts. A skipped required check did not satisfy a merge (2026-11-20, #4848), a stack merge needs every lower layer's `CI result` to pass, and two check runs named `CI result` on one commit leave to GitHub which one counts.

## Unblocks / follow-up

Amends H-20261105-ci-on-the-stack-top. In doubt, stack.

Part of the [human decision log](README.md#decision-register).
