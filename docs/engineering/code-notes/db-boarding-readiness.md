# `src/db/boarding/readiness/`: the long form of its comments

Each section is the reasoning that sat in the comment above the named declaration, moved here so the code reads in one screen. The code keeps the first paragraph and points here. Read a section before you change what it describes; delete one when its code goes.

## issueShopCard

**This shop's own instructor records a specialty or nitrox class they just taught** — and the row
lands `pending`, clearing nothing.

A level card lands `verified` on this same tap, because for a level card the instructor *is* the evidence
(ADR 20260824-shop-issued-certification-is-verified). This one does not, and
the difference is the point rather than an oversight:

- This table's own precedent is stricter and was set deliberately. Even an
  **imported** specialty row — which the codebase trusts enough to clear a
  *level* gate on arrival — is held back from clearing its own gate until a
  staffer confirms it by hand ("a spreadsheet cell is not a card sighting",
  ADR 20260725-import-specialty-cards).
- A specialty is a yes/no gate on a materially riskier dive, and the nitrox
  card authorizes a gas fill, which is the highest-consequence failure in
  this app.

So what the tap buys is that the **record exists**: the diver who finished a
Deep class on Saturday is no longer invisible to their own shop on Sunday,
and the confirm is one tap away on their record instead of a card nobody
knows to look for. What it does not buy is the gate. Promoting the row asks
for the agency and the number off the physical card, exactly as an unsighted
self-declaration's confirm does (`needsCardSighting`).

For every kind the person row is
locked first so two concurrent taps serialize, the trip must be a live
course session of this shop, the diver must hold a live booking on it, and a
specialty the diver already holds is refused rather than duplicated. That
last check matters: a numberless row is invisible to the
unique index (nulls never collide), so nothing else would stop a second tap
minting a second live row.

The level is the instructor's pick at the tap. `courses.certifies_level` only pre-selects it, and
`courses.minimumCertificationLevel` is the course's prerequisite, never its outcome: reading it here
would mint an Advanced graduate an Open Water card.

`null` on every refusal — the caller has one thing to say either way, and
there is no partial success to report.
