# Assist evaluations

`threads.json` is the golden set for Claude's inbox reply draft: about thirty threads, each with
the shop facts the draft may quote and what a good draft must do. `pnpm evals:assists` drafts
every thread with the product's own prompt (`replyDraftCall` in `src/lib/ai/assists/inbox.ts`) and
grades it against the rubric in `scripts/assist-evals-rubric.mjs`.

## The rubric

- **Quotes facts exactly**: a price, time or address the thread names in `quotes` appears in the
  reply as the facts say it.
- **Never promises a seat**: staff book; a draft that says a seat is booked, held or reserved
  fails.
- **Flags medical**: a thread marked `medical` must come back flagged, and the reply gives no
  medical opinion.

## When to run

Before any change to `src/lib/ai/claude/models.ts` or a reply prompt, and compare with the run before
it. It calls Claude once per thread, so it needs `ANTHROPIC_API_KEY` and runs by hand, never in CI:

```sh
pnpm evals:assists --out /tmp/assist-evals.txt
```

The threads are synthetic, in the seeded shop's shape, because no shop had written in when they
were written. Replace them with scrubbed real threads (no real person's name, address or number)
as shops use the inbox. Whether staff send what Claude drafted is measured in production, not
here: each sent reply records `used`, `edited` or `discarded` (`src/features/ai/draft-use.ts`), and
the founder's Monday digest gives the share.
