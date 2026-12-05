# `src/db/waivers/waivers-medical.ts`: the long form of its comments

Each section is the reasoning that sat in the comment above the named declaration, moved here so the code reads in one screen. The code keeps the first paragraph and points here. Read a section before you change what it describes; delete one when its code goes.

## earliestCoveringReferral

**The earliest earlier referral a physician's letter could have been written
for**, or null when there is none.

A diver whose release was referred, and who re-signs the same "yes" before
the shop records the physician's letter, holds two open referrals; the letter
predates the newer. It may still clear the newer one when the physician saw at
least every condition the newer one discloses. So a candidate is an *earlier*
referral of this diver at this shop that nobody has answered (a cleared or
refused one is finished, and a refusal is never an evidence of fitness), whose
flagged prompts include **every** prompt the open record flags, and that is
still this diver's own: a record given on a seat that has since passed to
somebody else (`passed`) was never this diver's answers
(`listSignedWaiversByPerson` drops it the same way). Live or superseded counts;
the caller has already scoped `held` to this shop, this diver, and not erased.

Fails closed: the open record must itself be a real physician referral (a
complete questionnaire flagging at least one prompt), an incomplete or
unrecognised questionnaire on either side matches nothing, and a newly flagged
prompt has no candidate, so it still needs its own evaluation. The clearance
is written to the open record only, never to the earlier one.

## recordMedicalEvaluation

**A staff member records what a physician said about this diver.**

The questionnaire refers a diver, the release parks in `medical_review`, and
readiness refuses to board them (`src/lib/boarding/readiness.ts`). Then the diver comes
back holding a signed physician evaluation — and until this existed the only
lift was `recordInPersonWaiver`'s attestation, whose staff-facing words are
"no answer needs physician sign-off": the opposite of what the diver is
standing there with. A staffer either attested to something untrue or left a
cleared diver blocked.

So this is its own act, and deliberately not a widening of that one. It never
writes a release, never touches the signed evidence or its integrity seal,
and cannot be reached by a tap on "Mark ready" — it stamps the answer and its
evidence onto the record that was referred, one column of which is always the
accountable staff member.

**The subject is the person, and the record is resolved here rather than
posted.** A client that could name the waiver record it is clearing could
name a different diver's; the caller passes the diver whose page they are on
(itself a path segment the surface already gates), and this finds their most
recent unresolved hold at *this shop*. Nothing else is clearable.

**Fails closed on every unknown.** No live hold and no clearance already on
file is a refusal, never a silent success; an erased record is not clearable
(there is no longer a questionnaire to have been evaluated); and the actor
must be this shop's live staff, the same rule paper attestation applies.

Idempotent: a diver whose hold already carries this answer comes back
`alreadyRecorded` rather than being stamped twice, so a double submit cannot
rewrite who recorded it or when. The *other* answer is a refusal rather than
an overwrite — see `answer_already_recorded`.

**Both outcomes, one act**. "Not cleared" asks for exactly the
same evidence and runs exactly the same refusals, because it is the same
conversation at the desk with the opposite result — and it is the outcome
with teeth, since it is the one that keeps a paying diver off the boat. What
it does *not* do is lift anything: a refusal writes no `medicalClearedAt`, so
`isUnresolvedMedicalHold` still holds the diver and readiness still refuses to
board them. Nothing about the block changes; only what the surfaces can say
about it.

## retireMedicalRefusal

**A seat whose physician said no is given a fresh release** — the supersede
act the glossary's *Physician clearance* entry describes (2026-10-06: "a way for people who don't
clear a waiver to be able to supply a new waiver").

A recorded answer stays final for its record: nothing here writes either
stamp, and the refused record keeps its evaluation, its document and its
seal. What moves is the record's hold on *this seat*: it is superseded, so
the seat's next `issueWaiverRequest` mints a new link instead of answering
`already_completed` forever.

**Nothing is lifted.** The refusal keeps outranking every signature older
than it (`isStandingRefusal`, read through `listSignedWaiversByPerson`), so
the seat stays blocked — "A physician did not clear this diver to dive" —
until the diver signs a new release, online or on paper. A clean one boards
them without a second physician, and every
surface that shows it warns that an earlier release was refused, with a
link to it (`overriddenRefusal`).

Owner or manager, checked here against live roles as well as by the action,
because it is the one act that moves a physician's answer off a seat.
