# `src/db/schema/bookings.ts`: the long form of its comments

Each section is the reasoning that sat in the comment above the named declaration, moved here so the code reads in one screen. The code keeps the first paragraph and points here. Read a section before you change what it describes; delete one when its code goes.

## lastDivedBand

The diver's own answer to "when did you last dive?", asked on `/ready`
(ADR 20260821-currency-is-what-catches-people). Null is "not said" — a
real state, never a default that reads as a claim.

**On the booking rather than the person**, because currency is a fact with
a date on it: an answer given in March is not evidence about a diver
booking again in November, and a person-level column would quietly become
one. Staff read the answer beside the seat it was given for; "their most
recent answer" is a query over their bookings, not a stored value that
silently goes stale.

**Gates nothing.** No readiness blocker, no admission decision, no filter.
"Last dived 5+ years ago" is a refresher conversation a divemaster has,
not a refusal the software makes.

**Erasure takes it**. It is coarse and it names nobody, so
a case could be made that it describes the departure rather than the
diver — but it is an answer a person gave about themselves, and after an
erasure there is nobody it is about. `dive_intent` and `re_entry_ask`
below are the same kind of value, both cite this column by name for why
they sit on the booking, and both have always been cleared; the
consistency is the point, and no reader's numbers change, because an
aggregate over erased seats would have to exclude them anyway.

## referralSource

The partner whose link sent this diver — the slug the embed generator
wrote into `utm_campaign` (`partnerLinkUrl`, src/lib/public-site/embed-snippets.ts),
carried from the storefront visit to this booking by the short-lived
`diveday_ref` cookie and normalised again on the way in
(`partnerReferralSlug`, src/lib/public-site/referrals.ts). Null is the ordinary case:
most divers arrive without a partner link, and nothing about a booking
depends on this.

**A slug, never a name, and never rendered**. It is a third
party's identity stored against a person's booking, so it is bounded and
character-restricted — and this comment used to go on to call it "the
shop's own label for a link it generated", which is what made an order
page print it. It is not. `partnerLinkUrl` writes no row, so nothing can
tell a hotel's slug from one an anonymous visitor invented by editing the
storefront URL and booking a seat. Every value here is
attacker-influenceable text until a stored partner list exists.

So no surface prints it: the month's report counts these seats and names
none of them, and the order page's "Sent by" line is gone. The column
stays because the arrival is real and a partner list arriving later can
name these seats retroactively; the full-shop export still carries it,
which is a shop's own database handed back to it rather than a page
presenting a stranger's text as a fact.

On the booking rather than the person for the same reason
`lastDivedBand` is: it is a fact about one visit. "Which hotel sends us
divers" is a query over bookings, not a value that silently goes stale on
a person who came back on their own the second time.

## bookingReferrals

**Which diver's link brought this seat** (ADR 20260908-one-hand, decision 6,
lever W: the buddy seat).

The recap's "Bring a buddy next time" is a link to the shop carrying a
non-secret id derived from the recapping diver's own booking
(`src/features/bookings/buddy-links.ts`). When a booking arrives behind one and the id
resolves, this row records it; when it does not, the seat books exactly as an
unreferred one does and nothing is written.

**A count, never a reward.** No discount, no code, no balance — the shop is
told how many seats its divers brought, which is the whole of what the lever
promises. `bookings.referral_source` is the *partner* fact (a hotel's link)
and stays what it is; this is divers, and the two are never summed.

**No personal data, and therefore no retention window of its own** (security review of this
slice): a row is two booking ids and a timestamp.
Both bookings carry their own erasure and their own pruning, so there is
nothing here to age out that the seats either side of it do not already age
out.
