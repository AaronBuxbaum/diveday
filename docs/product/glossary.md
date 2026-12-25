# Dive-domain glossary

Domain terms agents must use correctly — in code, UI copy, and data models. When you introduce a
new domain concept, define it in the same PR, in the domain file it belongs to under
[glossary/](glossary/): one entry per term, starting `- **Term** —`.

The index (the settled words from `config/vocabulary.mjs`, then every term under its domain file)
is printed from those sources, not stored:

```sh
node scripts/check-glossary.mjs --index               # everything
node scripts/check-glossary.mjs --index "roll call"   # which file holds the terms containing it
```
