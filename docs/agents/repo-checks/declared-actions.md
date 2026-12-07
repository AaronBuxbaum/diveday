# declared-actions

The declared-actions guard (`scripts/check-declared-actions.mjs`) counts the hand-written exported
actions (`export async function`, `export const x = async`) in each server-action file under
`src/app/shop` (staff), `src/app/(token)` (a diver's links) and `src/app/s` (a shop's public pages),
and lets a count only fall. A file whose first statement is not `"use server"` is
left out.

A staff mutation is a `defineAction` declaration (`src/features/platform/server-action.ts`): the
pipeline reads the session, asks the gates, reads the value the page binds (`bound`, a 404 when it
does not parse), parses the form and lands, so two buttons doing the same thing refuse and land the
same way. An action that answers in place (`useActionState`, a tap that settles a card) is a
`defineAnswer` declaration on the same pipeline: `run` returns the answer and names stale pages
with `ctx.revalidate`. A hand-written action assembles those again. A new staff
`"use server"` file declares every action; when the guard goes red on a hand-written one, declare
it instead of raising the number.

A page a bearer opens without a staff session declares its actions with `defineTokenAction` or
`defineTokenAnswer` (`src/features/platform/token-action.ts`). There is no session to start from, so
the pipeline starts from the value the page binds — the token in the link, or the shop a public
page names — and a **door** that opens it: throttles, verifies, reads the booking. Every action on
one kind of link shares its door (`ready/[token]/ready-doors.ts`), so a throttled or dead link is
refused the same way by each. A landing (`go(to, { revalidate })`) names the pages it revalidates:
a refusal revalidates nothing, and a checkout hand-off lands off-site. `--write` banks a fall, and `--absorb "<why>"` records a rise
with its reason. Migrate one area at a time and bank the fall in the same change.
