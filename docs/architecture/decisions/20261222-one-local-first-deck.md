# 20261222-one-local-first-deck — One Deck, and every tap is on the phone first

- **Status:** Accepted — Aaron chose the local-first Deck on 2026-12-19 ([issue #5005](https://github.com/AaronBuxbaum/diveday/issues/5005))
- **Date:** 2026-12-22
- **Amends:** [20260718-offline-manifest-snapshots](20260718-offline-manifest-snapshots.md), the
  live-first write; [20261114-trip-folio-and-individual-deck](20261114-trip-folio-and-individual-deck.md),
  how the live page draws and records the Deck

## Context

The live manifest and the saved copy each drew their own roll-call rows, buttons, undo, exception
and conflict screens, and each wrote a tap its own way. The same safety rule had to be built and
fixed twice. The live page also sent first and wrote to the phone only after the request failed, so
a phone that closed or froze while waiting lost the tap.

## Decision

There is one Deck, a client component in `src/features/boarding/manifest-deck/`. The saved copy
gives it the encrypted snapshot. The live page gives it the rows the server just read, plus what
only the server can draw: photos, gear, notes, today's trail and the missing-diver alert.

Every live tap is written to the phone's encrypted queue first and then sent, once, under the same
`client_event_id`. DiveDay stays the authority:

- **Accepted:** the receipt says "Sent" and the queued event is marked applied.
- **Refused:** the queued event is withdrawn, and the crew stays on the person with the reason.
- **No answer in six seconds, or a lost connection:** the receipt says "On this phone", the tap stays
  queued and the background sync sends it. A refusal that arrives later raises the safety toast.
- **Earlier taps still waiting:** the receipt says "On this phone" at once, and all of them go in the
  order they were made.

A tap still being answered is never drawn as standing. A phone that holds no copy, or cannot store
one, still records live, and says it failed when DiveDay does not answer. Taking back another
phone's mark is the one tap that is never queued, because only DiveDay can say what it names.

The paper packet keeps its own server-drawn rows. Paper has no controls.

## Alternatives considered

- **Keep two Decks behind shared helpers** — the screens still drift, and drift here is a miscount
- **Draw the tap at once and correct it later** — a green row for a diver DiveDay refused is a false
  statement about a person
- **Always wait for DiveDay** — a hanging marina connection stops the count
- **Phones that trade marks with no signal** — one phone runs the roll call for now (Aaron, issue
  #5016)

## Consequences

One set of rows, tests and copy covers both surfaces. The live page now loads the Deck's client code
and carries its rows as data. The server action and the sync route must keep treating a repeated
`client_event_id` as one event; if either stops, a tap could count twice. Leaving means giving the
live page its own server-drawn rows again, about the size of the code this removed.
