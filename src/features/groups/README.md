# groups

The group list: a trip leader's free page for getting a dive club or a group of friends ready for
someone else's boat, with no shop account behind it.

## Owns

- The diver status rule: `diver-status.ts` (Ready, Halfway, Needs a card, Not started, and what is
  still missing) and the figures the boat reads.
- What the forms accept: `group-forms.ts`.
- The door: `group-list/` (start a list, the leader's page, the shared join link, a diver's own
  answers, the boat's list) and its links (`group-list/links.ts`).

## Does not own

The tables (`src/db/schema/group-lists.ts`; their reads and writes are `group-list/store.ts`), the emails' words
(`src/lib/messages/notifications/group-list-emails.ts`), the purge (`src/features/records/retention/`)
and the pages (`src/app/groups/`, and `group/`, `join/`, `answers/` and `boat-list/` under
`src/app/(token)/`).

## Invariants

- No shop is involved. Every link is a platform capability tied to one list or one diver.
- Divers never see each other. The shared link shows the trip and the leader, and an address
  that already has answers opens only from that diver's inbox. The page that types an address is
  handed a lesser link than the one mailed to it (it ends a day sooner), and it stops opening once
  answers are saved through the mailed one (`mintJoinedDiverLinks`, `closeLesserDiverLinks`).
- The leader sees one status word and what is missing, never a diver's answers. The boat sees
  every answer.
- A list and every answer on it are purged 30 days after the trip; the boat's link dies 14 days
  after it.
- No waiver, no medical, no payment, no seat. Booking a seat is a shop's flow, not this one.
