---
name: dependency-maintenance
description: Upgrade, add or pin a dependency. Use when a change edits package.json versions.
---

# Update a dependency with bounded evidence

**Release policy (Aaron, 2026-11-10): stable releases only; drizzle-orm and drizzle-kit are the
sole prerelease exception.** Migrate a pinned prerelease when a compatible stable release is
available. The durable decision is
[H-20261025-ga-migration-budget-pre](../../../docs/product/human-decisions/H-20261025-ga-migration-budget-pre.md).

**Exact pins are deliberate.** Every dependency takes a caret range except the ones in
`EXACT_PINS` (`scripts/check-adrs.mjs`), each naming the decision that pins it: `fast-check`
(a recorded property-test seed must keep replaying) and `drizzle-orm`/`drizzle-kit` (the
prerelease exception). An upgrade of one of them writes the new exact version; `pnpm check:repo adrs`
refuses a range.

1. Identify direct users with `rg` and read the installed package's changelog/docs for the target version. Confirm the Node and package-manager pins first.
2. Change the smallest compatible dependency group. New runtime dependencies need an ADR; upgrades must explain breaking API or configuration changes.
3. Use the existing package manager to update the lockfile; never read the generated lockfile whole or hand-edit resolutions.
4. Run affected contract tests and the repository verification gate. Framework upgrades also require build and browser evidence for affected routes.
5. Capture versions, commands, failures and remaining CI runs in the task state. Avoid mixing unrelated cleanup into dependency fixes.
