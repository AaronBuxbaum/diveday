# `src/db/certifications/self-declared-cards.ts`: the long form of its comments

Each section is the reasoning that sat in the comment above the named declaration, moved here so the code reads in one screen. The code keeps the first paragraph and points here. Read a section before you change what it describes; delete one when its code goes.

## SelfDeclarationOutcome

**The anti-displacement rule, and why it is this strict.**

The anonymous list-action callers use forms that resolve a person by shop +
email. A poster who guesses (or simply knows) an existing diver's address
reaches that diver's real `people` row — `findOrCreatePerson` matches on
shop + email — and would otherwise write certification data onto a stranger's
safety record.

So: **a real card always wins, and a claim never touches one.** If this
person already has any live card that is not itself a self-declaration —
staff-captured or CSV-imported, `pending` or `verified`, current or overdue —
nothing is written at all. Not a second row beside it, either: a "claims
Instructor" row sitting next to a verified Open Water card is a downgrade of
the shop's own record by presentation, and the panels that read this would
have to arbitrate between them at exactly the moment nobody wants ambiguity.

A diver who has only ever declared, and declares again, updates their own
earlier statement. That is not a new exposure: the row was anonymous-writable
when it was created and says only what somebody typed.

## clearNoCertificationDeclaration

**A staffer saying this diver never told us that** — the eraser for a stamp
`recordNoCertification` wrote from an anonymous list action or the booked
diver's capability-bound `/ready` step.

The list actions resolve a person by shop + email, so for a diver the shop
holds no card for, anybody holding a name and an email address off any
manifest can mark them *"Not certified yet — unverified"* on the send lists
and in every CSV the shop exports from then on. The `/ready` path is instead
bound to its booking's diver. Until this existed the only thing that cleared
the stamp was owner-only erasure of the whole record.

**It supersedes rather than deletes** (`people.no_certification_cleared_at`),
for the reason the ADR gives about `self_declared_at`: where a record began is
history, and an eraser that destroyed the evidence of its own subject leaves a
shop unable to answer whether the diver ever said it.

**It cannot launder a claim into evidence, structurally.** Its only effect is
to move this person from a *stated* absence of a card to *no statement at
all* — the silence of somebody nobody asked. Evidence lives in
`cards` (kind = level, specialty or nitrox), and this function touches none
of it; nothing it writes can raise a level, add
a card, or move a row toward `verified`. That is the whole reason it is safe
to open to every staff role, which is what capturing a card already is —
H-20260814-may-sight-card is the open question about who may *sight* one, and this deliberately
does not pre-empt it by inventing a narrower gate for a weaker act.

Shop-scoped like every writer here, so a staffer holding a foreign person id
still reaches nothing. Returns false when there was no stamp to clear, so the
surface can tell "corrected" from "nothing to correct" rather than reporting
a no-op as an act.

## CertificationSummary

**What one list joiner can dive, as far as anybody here knows** — the row the
staff last-minute-deal and wait-list panels put beside a name so nobody mails
an Open Water diver a discount on a deep wreck.

`selfDeclared` is the whole point of the shape. A shop's own record wins when
it has one: a verified card renders as a plain level, and a claim, or a card
a staffer typed that nobody has verified (`verifiedLevel`, `nitroxVerified`), carries the mark.
That ordering also means the mark can never be
*missing* from a claim — the alternative reading, where an unmarked level
might be either, is exactly the laundering this feature was written to avoid.

`null` for a person nothing is known about, which the panels state as "not
said" rather than leaving blank.

**Named for what it is, after one rename.** It was `DeclaredDiveProfile`
until 2026-08-15, and to a diver a *dive profile* is the depth/time curve of
a dive that already happened — the opposite end of the sport from "what may
this person dive". Nothing user-visible ever carried the phrase, so this is
naming rather than copy; it is corrected because the next careless heading
would have made it a real credibility error in front of an instructor.

## noCertificationDeclared

True when this person said on a public opt-in that they hold no card at all
(`people.no_certification_declared_at`) **and nothing the shop holds
contradicts it**.

The stamp is ignored rather than deleted (ADR 20260814-self-declared-cards),
and *ignored* is decided here, on the same every-kind test the writer
applies: any live card that is not itself a still-unsighted claim — a
level, a nitrox card, or a specialty — supersedes it. A reader that
suppressed the stamp on a *level* alone would put "Not certified yet —
unverified" beside a verified nitrox card, which is a sentence no
instructor would write and which the writer's own guard already refuses to
create (found in the 2026-08-15 `dive-domain-expert` review).

A *claim* does not supersede it: a person who declared "no card" and later
declared a rung keeps both flags, and the phrase renders the rung — the
later, more specific statement.

False too once a staffer has cleared it
(`clearNoCertificationDeclaration`): that is not a fact this reader is
choosing to ignore, it is a fact the shop has said was never stated.
