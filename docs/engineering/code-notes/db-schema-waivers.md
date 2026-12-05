# `src/db/schema/waivers.ts`: the long form of its comments

Each section is the reasoning that sat in the comment above the named declaration, moved here so the code reads in one screen. The code keeps the first paragraph and points here. Read a section before you change what it describes; delete one when its code goes.

## medicalClearedAt

**A physician cleared this diver to dive, and a staff member recorded it.**

The questionnaire refers a diver for physician evaluation and the record
parks in `medical_review`, which fails closed (`src/lib/boarding/readiness.ts`).
What happens next in a real shop is that the diver comes back holding a
signed physician evaluation — and until this existed there was nowhere to
put that. The only path that lifted the block was a paper attestation
whose staff-facing words are "no answer needs physician sign-off", the
opposite of what the diver is standing there with, so a staffer either
attested to something untrue or left a cleared diver blocked.

Deliberately **not** a widening of that attestation, and deliberately not
implicit in a tap on "Mark ready": clearing a referral is a different act
with a different evidence trail, and conflating the two would make the
record unable to say which one happened.

It clears *this record* and nothing else, which is what binds it to one
questionnaire version: the answers that were referred are on this row
(`medical_answers`), so a later disclosure signs a new record and parks
again with this clearance untouched. Fails closed on absence — null is
every record that has not been cleared, including every record that never
needed to be.

Outside the signature's seal, because a clearance is a later act by the
shop rather than part of what the diver agreed to. It carries no seal of
its own: the stamp names who recorded it and when, and that record counts.

## medicalClearanceDeclinedAt

**The physician answered, and the answer was no**.

The RSTC Physician's Evaluation Form has two outcomes and DiveDay only
modelled one. A diver who came back disapproved left the record parked in
`medical_review` — safe, and correctly fail-closed, but indistinguishable
from *we are still waiting*. So the shop kept chasing a diver whose answer
had already arrived, Today kept surfacing the row as outstanding work, and
the crew never learned that the answer was no.

**Deliberately not `medical_cleared_at` carrying a second meaning.** That
column is the pivot every constraint and every consumer keys off:
`isCleanCompletion` reads it as a signed release, `isCompletedWaiverCurrent`
shortens the currency window on it, and readiness lifts the hold on it.
Recording a refusal there would read as *cleared* to all three — the exact
inversion of the safety property — so a refusal gets its own column and the
two are mutually exclusive by check constraint.

**The block stands.** This is not a second kind of clearance; it is the
absence of one, recorded. `isUnresolvedMedicalHold` still holds the diver
off the boat, and the only thing that changes is that the surfaces can stop
saying "waiting" and the shop can stop chasing.

**Final for this record.** A refusal is never overwritten by a later
clearance: a physician who re-evaluates a diver is answering a fresh
disclosure, which signs a new record and parks a new hold. Letting a
clearance land on top of a refusal would make a recorded "no" erasable by
whoever is at the desk next.

## guardianName

**The guardian's half of a minor's release** (ADR
20260907-guardian-co-signature). A diver under the age of majority on
the day they sign (`src/lib/people/guardian.ts`, over `people.date_of_birth`)
has a parent or legal guardian sign the same release, on the same page,
with the same typed-consent evidence the diver's own signature takes —
so these five columns are the diver's `signed_name` /
`signature_method` / `consented_at` / `signed_at` block a second time,
plus who the co-signer is to the diver (a code, `GuardianRelationship`)
and how to reach them.

All null on every record a guardian never touched: an adult's, a
diver's with no date of birth on file (the rule fails open, as H-20260724-certification-levels-agency-rules's
does), and every record signed before this shipped. **Null on a minor's
record is the block**: `guardianSignatureMissing` raises
`guardian_signature_missing` in readiness, and the issue path refuses to
treat that record as standing so a fresh link can collect both
signatures. The guardian is *not* a `people` row — they are a party to
one document, not a customer, and giving them a record would invent a
diver the shop never met.

Inside the integrity seal (`src/lib/waivers/waiver-integrity.ts`, v1), because a
guardian's signature removed after the fact is the tampering the seal
exists to catch. `guardian_name` and `guardian_email` are personal data
of a third party and go with the diver's own under erasure
(`src/features/records/anonymize.ts`); the fact and date of the co-signature survive,
exactly as the diver's `signed_at` does.

## waiverDeliveries

What we know about each *way* a waiver link was handed over — one row per
record per channel, holding the current state of that channel.

It sits beside `waiver_records.delivery_*` rather than replacing it: the
record's own columns are the **latest attempt on this link, whichever
channel it used** — what the
webhook keys on and what `getDiverWaiverRequestStatus` answers "has this
diver been reached at all?" from — while these rows are **per channel**, and
exist because the two questions have different answers the moment a shop
emails a diver and then texts them. Without the split, tapping Text erases
everything we knew about the email.

That is not a nicety: the diver record offers email, text, and link as four
peers, and each button wears its own last outcome. A single latest-attempt
column can only ever light one of them.

Deliberately out of the export bundle (`src/db/export/index.test.ts`): the outcome
a destination system could use is already on `waiver_records.csv`; this is
the per-channel mechanics behind it.

ADR 20260820-waiver-delivery-is-per-channel.
