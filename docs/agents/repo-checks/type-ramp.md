# type-ramp

The type-ramp one (`scripts/check-type-ramp.mjs`) refuses a **bare heading spelling** — a
`text-lg`/`xl`/`2xl`/`3xl`/`4xl` beside a `font-semibold`/`font-bold` — anywhere under `src/app` or
`src/components`. Headings take a named level from `src/components/ui/typography.ts` instead.

ADR 20260827-clearwater-surface-language decision 3 closed the ramp to seven levels. A grep on
2026-09-01 found **fourteen spellings** still typed at the call site: `text-lg font-semibold` 62
times, `text-3xl font-semibold` 27, and twelve more down to a single use. Two constants existed
(`SHELL_TITLE_CLASS`, `SectionCard`'s private `TITLE_CLASS`) and everything else picked its own
size, which is how `text-xl` and `text-2xl` section headings drifted in beside the `text-lg` the ADR
names.

Reading the fourteen is what shaped the guard. They were not fourteen drifting levels of one ramp —
they were **two ramps**, and the ADR excludes one of them from itself ("the marketing, legal and
error surfaces are also outside every recomposition here"). That second ramp was already uniform:
the marketing section heading was byte-identical at twenty-odd call sites. Unnamed, not broken. So
`typography.ts` names both, and this guard covers both, because a guard that stopped at the app's
half would leave the larger and more repetitive half of the drift surface unwatched.

Two details worth knowing when it goes red. It matches **either order** with up to forty characters
between the two classes, so `text-3xl tracking-tight font-semibold` cannot slip past a fixed-order
grep — that alone found six figures the issue's own grep had missed, including three the ADR
explicitly calls figures. And a `sm:`/`dark:`/`group-hover:` prefix is *not* a bare spelling: a call
site pairs a ramp constant with its own breakpoint step (`` `${BANNER_TITLE_CLASS} sm:text-4xl` ``),
which is where that decision belongs.

Ratcheted per file (`scripts/ratchets.json`'s `type-ramp` section) exactly like `check:copy` — `--write` banks
a fall and refuses a rise, `--absorb` records growth arriving from a merge, `--report` prints the
per-file table. It lands at zero, so it behaves as a full gate today; the ratchet is there for the
branch cut before the sweep, whose spellings are pre-existing debt rather than new drift. A heading
that genuinely is not on the ramp — a rendered email, an `ImageResponse` card Tailwind never reaches
— says `diveday:allow-type-ramp: <why>` on the line or the line above.
