# Papercuts

A papercut is a guard, hook or command that cost a session time: a confusing refusal, a misleading
tool failure, a config gotcha. It is not a bug in the product's code, and not something a skill or
another `docs/agents/` file already explains.

A papercut is a `needs-triage` issue labelled `papercut`, so it is counted and triaged with the
rest of the inbox. File one with:

```sh
node scripts/file-follow-up.mjs --papercut <slug> --touches <path> --symptom "<text>" --fix "<text>"
```

It composes a body `pnpm check:follow-ups` accepts, names the guard or script in `--touches`, and
refuses a second open issue with the same title: comment on that one instead. The per-prompt line
(`scripts/session-context.mjs`) hands you the command, slug and path filled in, when one hook
refused the same rule three or more times this week.

Before spending time on a tooling failure that looks unrelated to the task, search the open and
closed `papercut` issues for the symptom: the fix may already be recorded.
