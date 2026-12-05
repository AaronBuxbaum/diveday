# `src/db/schema/core.ts`: the long form of its comments

Each section is the reasoning that sat in the comment above the named declaration, moved here so the code reads in one screen. The code keeps the first paragraph and points here. Read a section before you change what it describes; delete one when its code goes.

## noCertificationDeclaredAt

**When this person said, on a public opt-in, that they hold no
certification at all** — Discover Scuba and Try Scuba customers,
snorkellers, the non-diving half of a couple, somebody booked onto a
course they have not started. Null means they never said it.

It is a column on the *person* and deliberately **not** a row in
`certifications`, which is the whole point of it (ADR 20260814-self-declared-cards). A
Discover Scuba
experience is not a certification, every other row in that table asserts
that a card exists, and a row asserting the opposite would have to be
special-cased by readiness, admission, the CSV export, the incident
document and the importer — five readers, of which the one that misses it
turns "no card" into a card. For the same reason there is no `none` rung
on `certification_level`: that enum is a ladder `certificationRank`
orders, and a rank-0 member would eventually be compared as a level.

Three things hang off it, and none of them is a gate:

- It is written only by `recordSelfDeclaredCards`, under the same
  anti-displacement rule a declared *level* gets: if this person holds any
  live card that is not itself a still-unsighted claim, nothing is written
  at all. The forms are unauthenticated.
- It is **ignored, not deleted**, once a level lands beside it — where a
  record began is history, exactly as `certifications.self_declared_at`
  is kept after a sighting.
- It renders in the one staff phrase a level renders in ("Not certified
  yet — unverified"), so a staffer scanning a send list can tell this
  answer from the silence of somebody who skipped the question.

## noCertificationClearedAt

**When a staffer said this diver never gave that answer** — the eraser
for a stamp above that a stranger typed.

The forms that write `no_certification_declared_at` are unauthenticated
and resolve a person by shop + email, so for a diver the shop holds no
card for, anybody who knows a name and an email address can mark them
*"Not certified yet — unverified"* on the send lists and in every CSV
the shop exports from then on. Until this column there was exactly one
way back, and it was owner-only erasure of the whole record.

**A second column rather than nulling the first**, for the reason the ADR
gives about `self_declared_at`: where a record began is history, and an
eraser that removed the evidence of its own subject would leave a shop
unable to answer "did this diver ever tell us that?". Set, the stamp is
*superseded* — every reader treats the person as having said nothing,
which is the silence of somebody nobody asked, never a card.

That direction is the whole safety argument: this control can only move a
record from a stated absence to no statement at all. Evidence lives in
the three card tables and nothing here touches them, so clearing can
never turn a claim into a card (ADR 20260814-self-declared-cards).

A later public declaration clears this again (`recordSelfDeclaredCards`)
— otherwise one correction would silently swallow every answer the diver
gave afterwards, which is a gate nobody chose. Structural rather than a
comparison of the two timestamps, because the e2e fleet freezes the clock
outright and two instants recorded under it are equal.

## crewPublicConsentAt

**When this staff member agreed to be named to divers** -- null until they say so, which is
every row.

The public trip page has always been able to say *"we speak German"*
(`tripCrewSpokenLanguages`): an anonymous claim about the
shop's capability, deliberately naming nobody. Saying *"Marcus, your
divemaster, speaks German"* is a different act on a page anyone on the
internet can read, and it is not the shop's to decide.

So this is the person's own switch and nobody else's.
`saveStaffLanguagesAction` is behind the team-management gate, because
which languages a shop can field is an operational fact a manager
curates; publishing somebody's name is not, and a consent a manager
recorded on their behalf would not be one. The action that writes this
refuses any `personId` but the caller's, and the team page draws the
control on the reader's own row alone.

A timestamp rather than a boolean, like `consentedAt` and
`unsubscribedAt`: for a consent record, *when* is half of what makes it
a record. Withdrawing sets it back to null -- the fact worth keeping is
the standing answer, and a shop holding a former employee's revoked
consent date serves nobody.

## certificationAgency

The agencies a diver's card can be recorded under.

Advisory and recording only, never gating: nothing in `src/lib/boarding/readiness.ts`,
`trip-admission.ts`, or the nitrox gate reads the agency — a card clears on
its *level* and its verification state, both of which are agency-independent
by design, because a CMAS two-star and a PADI Advanced Open Water diver are
the same diver at the rail. Widening this list therefore admits no one it did
not already admit; it only ends the alternative, which was recording an
honest card as "other" (DOM-L1, review 20260802).

`bsac` is a national governing body with a full ISO-aligned ladder (Ocean
Diver / Sports Diver / Dive Leader / Advanced Diver / First Class Diver) and
the most common non-listed card on a Florida or Caribbean boat, on UK visitor
traffic alone — it was the omission the first widening still left in place
(`dive-domain-expert` review of DOM-L1).

The cave-diving bodies `nss_cds` and `nacd`, and the technical agency
`iantd`, are common issuers of Florida Cavern cards, and Cavern is a gating
specialty. Recording them
under their own name is still recording only: no cave rating is a tier here,
and a cave card is never read as a Cavern card (ADR 20260718-specialty-site-cert-requirements).

Still absent, ranked by how often a shop meets one: SEI, ANDI, ACUC, PSAI,
NASE. The list is deliberately not exhaustive — see
docs/product/glossary.md, "Other agency", for why the honest fix is a
free-text companion to `other` rather than an ever-longer enum.

`other` stays last for the reader's sake, not the database's — the cert forms
render `AGENCY_KEYS` in declaration order, so it is the picker's final option
rather than something buried mid-list.

`courses.agency` is a **different** field: free text a shop types, and the one
`src/lib/training/course-ratios.ts` reads for the PADI-only entry-level ratio cap. This
enum does not reach it.
