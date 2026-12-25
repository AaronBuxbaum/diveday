# Domain Docs

How the engineering skills should consume this repo's domain documentation when exploring the codebase.

This is a **single-context** repo — one glossary, one ADR log. The glossary is
`docs/product/glossary/`, one file per domain, whose index `node scripts/check-glossary.mjs --index` prints.

## Before exploring, read these

- **`docs/architecture/decisions/`** — this repo's ADR log (not the docs/adr directory other projects default to; see [docs/README.md](../README.md) for the full documentation index and the project's own `adr` skill). Read ADRs that touch the area you're about to work in.
- **`AGENTS.md`** — the canonical map of routes, modules, and hard rules for this repo. It is kept current and is the first stop, not a fallback.

## File structure

```
/
├── AGENTS.md                          ← canonical route map + hard rules (read first)
├── docs/
│   ├── README.md                      ← documentation index
│   ├── product/glossary/              ← the glossary, one file per domain
│   └── architecture/decisions/        ← ADRs, YYYYMMDD-short-slug ids
└── src/
```

## Use the glossary's vocabulary

When your output names a domain concept (in an issue title, a refactor proposal, a hypothesis, a test name), use the term as defined in the glossary or `AGENTS.md`. Don't drift to synonyms the docs explicitly avoid.

If the concept you need isn't documented yet, that's a signal — either you're inventing language the project doesn't use (reconsider) or there's a real gap (note it for `/domain-modeling`).

## Flag ADR conflicts

If your output contradicts an existing ADR under `docs/architecture/decisions/`, surface it explicitly rather than silently overriding:

> _Contradicts ADR 20260804-boat-resource-model — but worth reopening because…_

New ADR ids in this repo use the collision-resistant `YYYYMMDD-short-slug` format, per `AGENTS.md`'s "Parallel work" section — never allocate the next integer.
