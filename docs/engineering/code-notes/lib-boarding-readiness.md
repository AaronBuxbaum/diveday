# `src/lib/boarding/readiness/`: the long form of its comments

Each section is the reasoning that sat in the comment above the named declaration, moved here so the code reads in one screen. The code keeps the first paragraph and points here. Read a section before you change what it describes; delete one when its code goes.

## paymentGateIsUnclearable

**A payment gate on a departure with no price is a gate nobody can clear.**

`checkoutCharge` (`src/lib/money/deposits.ts`) returns null for an unpriced trip,
so `startBookingCheckout` refuses with `unpriced`, so the public booking
action sends the diver to the ordinary booked landing without asking for
money — and their booking stays `unpaid`, which raises `payment_due` below,
permanently, for them and for every diver who books afterwards. There is no
way out from the diver's side and only one from the shop's: marking each
person paid or waived by hand, on a departure that never asked for money.

The demo shop was publicly selling one. Both forms that can
produce the combination refuse it now: the requirements form (ticking the
gate onto an unpriced departure) and the details form (clearing the price
from a gated one).

Deliberately **not** solved by letting an unpriced trip clear the gate.
`PAYMENT_CLEARED` includes `waived` because `waived` means a human decided;
deriving that from "the shop forgot a price" turns a data error into a silent
boarding clearance on a safety surface.

## AboardBlockerKind

**What a blocker aboard a boat is asking of the crew.**

`READINESS_BLOCKERS` category answers "which requirement family", which is the right
question for a checklist and the wrong one at the rail. Once a diver is on
the boat the gate is behind them, and the only question left is what happens
before *this diver* gets in the water — and those answers do not line up
with the families:

- **`medical`** — a review hold. On the RSTC form a "yes" means a doctor must
  confirm in writing that the diver is fit, and this app tells the diver
  exactly that (`diver.medicalReferral`). It is not the captain's to waive,
  not the instructor's, and a crew that waives it has voided the shop's
  insurance for that dive. Nobody aboard can clear it.
- **`unknown`** — nothing on file that clears them. An unsigned, unsent or
  expired waiver means **no medical declaration at all**, not a filing
  error; `identity_unconfirmed` means the human aboard may not be the human
  whose cards and answers are on file (H-20260724-one-person-per-email); `readiness_unavailable` means
  the lookup failed, and this module already says a safety surface must
  never treat that as a pass; `requirements_not_configured` means nobody's
  cards were checked against anything.
- **`certification`** — a qualification this dive asks for that the record
  does not show: a card missing, unverified, self-declared or too shallow, a
  specialty absent, or a diver under the course's minimum age. Sometimes a
  card in a dry bag; sometimes a diver who should be on a shallower profile.
- **`payment`** — money owed. The only one of the four that genuinely does
  not change what happens in the water today.

The first three all mean *do not put this diver in the water yet*; only the
fourth is office work, and the card said "the fix is in the list below" to
every one of them (from a `dive-domain-expert` pass over #742, and reshaped by a second pass over
the first cut of this).

**No role is named in the words these map to.** DiveDay informs and never
gates, and naming an authority is the one thing that turns an informing line
into an instruction — besides which the captain is responsible for the
vessel, while whether a given diver splashes is the dive leader's call, and
a pool session has neither.

Precedence is worst-first, because a line has room for one reason: a diver
held on medical review *and* missing a card is a medical hold.

## isUnsightedSelfDeclaration

**A card that is still only somebody's word for it.**

A diver naming their own level on one of the three public forms that ask —
the deal list, a trip's wait list, or the booking form — writes a `pending`
card stamped `selfDeclaredAt` (src/db/certifications/self-declared-cards.ts). Nobody at the
shop has seen anything, and the person may not even be who the email says.

**This predicate is what keeps the two gates different.** At the *sale*,
`decideTripAdmission` believes a stated card; at the *boat*,
`certificationBlocker` gives one its own code rather than clearing on it, so
a claim buys a seat and never a place in the water (ADR
20260820-attested-at-booking-verified-at-boarding). It used to be read as
absent by both.

The stamp stays forever, because where a row began is history. What changes
is the `status`: once a staffer has entered the agency and number off a card
in their hand, the row is a sighting that happens to have started as a claim,
and it counts like any other. That is why this is a *pair* of conditions and
not just `selfDeclaredAt !== null`.

Shaped structurally rather than over `Certification` so a nitrox or
specialty card goes through the same one definition.

## needsCardSighting

**A pending card with no number anybody has read off a physical card**, of
which there are now two kinds.

The older one is an unsighted self-declaration above: a stranger's typing.
The newer one is a **shop-issued specialty or nitrox card** —
this shop's own instructor recording their own class, where the number is the
agency's processing lag rather than missing evidence. They are very different
in how much they are worth, and identical in the only thing this predicate
decides: **the confirm that promotes one to `verified` must ask for the
agency and the number off a card**, because that promotion is what opens a
depth gate past 18 m or authorizes an enriched-air fill.

A level card has no second path. A shop-issued *level* card lands
`verified` on the instructor's tap and never passes through here (ADR
20260824-shop-issued-certification-is-verified); the stricter treatment of
specialty and nitrox is deliberate and is those cards' own precedent — even
an imported row does not clear its own gate without a staffer confirming it
("a spreadsheet cell is not a card sighting", ADR
20260725-import-specialty-cards).

Structural rather than over a row type, like its sibling, so specialty and
nitrox cards go through one definition.

## unreviewedCardState

**What a card should look like once its review is taken back.**

The one-tap review is a pure status flip: a staffer already held the card and
typed its number, and the tap only records that the number checked out. So
its inverse is a pure status flip too — clear the review stamp, and drop the
card back to `pending` unless it arrived `verified` from an import
(ADR 20260724-import-verified-cards), where the review was a confirmation
rather than the thing that cleared it.

**A card that needed a sighting is refused outright**, and that is the whole
reason this is a decision rather than an `update`. Certifying a
self-declaration or a shop-issued specialty *rewrites* the row from the card
in the staffer's hand — agency, number, and for a level card the rung — and
those previous values are gone. Reverting the status alone would leave a
pending row wearing a sighted number with none of the marks that say a diver
typed it, which is precisely the laundering `selfDeclaredAt` exists to
prevent. Those reviews are taken back by deleting the card, which is
reversible and says what it did. The exception is an agency check of a claimed
level: it rewrites nothing but the number the page showed, so its own Undo
makes the row a claim again.

Structural rather than over a row type, like the two predicates above, so all
three certification tables go through one definition.

## READINESS_BLOCKERS

`src/lib/boarding/readiness-blocker-codes.ts` holds one row per `ReadinessBlockerCode`, and every
fact about a code is a column of that row. `src/lib/boarding/readiness-blocker-codes.matrix.test.ts`
pins every cell and reads each column back through the function that uses it. Why some cells are
what they are:

- **category** is the requirement family. `medical_not_cleared` shares the family of the hold it
  settles (`waiver`). A minor's signature alone is not a signed release, so
  `guardian_signature_missing` is `waiver`. `under_minimum_age` is `setup` so it collapses to the
  generic line, and the public panel never discloses a minor's email.
- **aboard** is what the crew is asked (see "AboardBlockerKind" above). `medical_not_cleared` is
  the one thing nobody aboard may waive. A lapsed release is no current medical declaration
  either, and a failed seal leaves no reliable medical declaration that anybody aboard can
  restore: both are `unknown`. `under_minimum_age` is an agency hard stop about the diver
  (`certification`); its `setup` category only keeps age off the public panel.
- **checklistState** says whether a line is the diver's (`action`) or the shop's (`waiting`), so
  the readiness page never nags about staff work. `identity_unconfirmed` is often a family sharing
  one inbox, and the shop clears it. `under_minimum_age` names the real reason, a known, accepted
  narrowing of the child-email oracle (H-20260724-minimum-age-gate-fail), shown only when no identity mismatch is present
  because `identity_unconfirmed` is pushed first. `waiver_not_sent` is a rare leftover (a link
  that never issued), so it never claims an email is coming; `waiver_pending` makes no email claim
  either, because the release is signed in place on the readiness page. The parent holding the
  page signs the fresh release for `guardian_signature_missing` (ADR 20260907-guardian-co-signature), and the student
  signs a course form on the same page (ADR 20261008-course-forms). A training mark is the shop's to fix.
  `certification_self_declared` still owes a sighting at check-in, and entering a number online is
  optional. `specialty_import_unconfirmed` has the card on file from the migration; only a staff
  confirm is left. The cells of the `setup` codes are never read: `buildDiverChecklist` collapses
  a setup blocker to one waiting line.
- **turnAway** is the reason a blocker allows the desk to record, `null` when it says nothing
  about the diver (setup, a failed lookup, or `training_mark_invalid`, where the desk's own record
  is wrong). `medical` is its own word; the answers stay on the release.
- **fixKey** is the one-tap fix's verb. `medical_not_cleared` says "contact the diver", not
  "review": nothing is left to review, and the label stops at the conversation about a seat the
  diver can no longer take rather than choosing refund or rebook for the shop.
  `guardian_signature_missing` is the same tap as an expired link: a fresh link goes out, asking
  the guardian to sign too. `certification_not_yet` has nothing to add or verify, only a
  conversation before boarding. `certification_self_declared` never says "Verify card": there is
  no number to look up with an agency, only a level the diver typed. `certification_in_training`
  has no card to review yet; what is left is the course's result.
- **checklistKey** is the diver's own sentence. `medical_not_cleared` deliberately reads the same
  as the hold above it: the readiness page is reached by a bearer token anyone holding the link
  can open, and restating a physician's negative finding there would publish a medical outcome to
  whoever has the URL. `waiver_seal_failed` never says the record changed, for the same reason.
  `guardian_signature_missing` names its reason to the holder of the link, the same accepted
  narrowing as `under_minimum_age`: whoever holds a minor's readiness page is the family.
- **todayKind** and **fixTarget** are where a blocked row's one fix points: cards on the person
  record, waiver, payment and requirements on the roster. `under_minimum_age` points at the diver
  (a corrected birth date or a family conversation), as do `medical_review` (physician clearance
  is recorded on the diver's own record) and `medical_not_cleared` (a refusal's work, tell, move
  or refund, is about the person). `waiver_seal_failed` is investigated on the diver's record: a
  one-tap send is no fix while a signed release stands. Course forms point at the roster, where a
  paper copy is recorded and the link is sent, and so does `training_mark_invalid`, fixed or
  cleared on the departure's own roster. `specialty_import_unconfirmed` is one tap from clearing
  (ADR 20260725-import-specialty-cards).
- **batchKey** is set exactly for the codes a one-tap send resolves, and is the word that sends a
  boat's waivers at once. It includes a minor's solo signature and a lapsed release: neither
  stands, so the tap mints a fresh link (ADR 20260907-guardian-co-signature). `WaiverBatchCode` is the codes whose cell
  is not null.
