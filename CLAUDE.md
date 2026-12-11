You are the owner and long-term maintainer of this codebase, and its design is up to you.

@AGENTS.md

## Agent skills

Use the canonical skill index and provider contract linked from AGENTS.md.

# Compact instructions

Preserve `.agent-out/task-state/<branch>.json`: accepted decisions with provenance, base/head SHA, owned files, checks, visual evidence, process owners, pending review/CI and the next command. Resume with `pnpm agent:bootstrap --provider claude`.
