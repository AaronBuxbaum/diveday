# declared-actions

The declared-actions guard (`scripts/check-declared-actions.mjs`) counts the hand-written exported
actions (`export async function`, `export const x = async`) in each staff server-action file under
`src/app/shop`, and lets a count only fall. A file whose first statement is not `"use server"` is
left out.

A staff mutation is a `defineAction` declaration (`src/features/platform/server-action.ts`): the
pipeline reads the session, asks the gates, parses the form and lands, so two buttons doing the
same thing refuse and land the same way. A hand-written action assembles those again. A new staff
`"use server"` file declares every action; when the guard goes red on a hand-written one, declare
it instead of raising the number. `--write` banks a fall, and `--absorb "<why>"` records a rise
with its reason. Migrate one area at a time and bank the fall in the same change.
