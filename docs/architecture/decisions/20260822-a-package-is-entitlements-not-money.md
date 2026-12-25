# 20260822-a-package-is-entitlements-not-money — A prepaid dive package counts dives, never a balance

- **Status:** Accepted
- **Date:** 2026-08-22
- **Issue:** [706](https://github.com/AaronBuxbaum/diveday/issues/706)

## Context

After a two-tank morning, a prepaid dive package is the product a warm-water shop sells most. "Ten
dives, valid this season." It is how a shop turns a two-day tourist into a six-day one, it is the
whole economics of a resort operation, and DiveDay cannot sell one: grep for `punch card` and there
is nothing, and `package` outside `package.json` is two unrelated comments.

A shop that runs packages today either takes the money outside the app — which breaks the single
money story, the owner report, the export and the entire switching pitch — or writes a shop-wide
promo code with a redemption cap and hopes.

The roadmap holds two adjacent entries and this is neither of them:

- **Gift cards** are stored *value*, redeemable against anything, carrying jurisdictional
  unclaimed-balance rules. Deferred for good reasons of its own.
- The brainstorm's **credit ledger** is framed throughout as *compensation* — a blow-out
  alternative, a buddy referral credit.

A package is a **sales product**: a fixed unit, a count, usually an expiry, usually a restriction to
a class of departure.

## Decision

**A package is a count of entitlements, not a balance.** One `dive_package_entitlements` row is one
dive a diver has already paid for and not yet taken.

Modelling it as stored value gets the arithmetic wrong the moment two departures have different
prices, which is the normal case: a diver who buys "ten dives" for $900 and takes a $180 wreck
charter has used **one dive**, not $90 of $900. Every shop that sells packages sells them precisely
so the diver stops thinking about the per-dive price, and a stored-value model quietly reintroduces
it — most sharply on the expensive departure, where the diver discovers their ten dives were seven.

Three consequences follow, and each is the reason a later reader will find this file:

**Consumption settles through the payment gate that already exists.** A booking covered by an
entitlement reaches `setBookingPayment` like every other paid booking. There is deliberately no
second path to "paid": `PAYMENT_CLEARED` is what readiness, the manifest and the counter all consult,
and a package that wrote its own status would be a fourth spelling of a fact three surfaces already
agree on.

**An entitlement is consumed, never spent.** It carries the booking it was used for, so returning it
on a cancellation is undoing a link rather than crediting an amount — which means a cancelled
booking cannot round, cannot drift, and cannot return more than it took.

**Scope is a property of the package, not of the checkout.** "Fun dives only" is what the shop sold;
resolving it at booking time against the departure is a read, and the answer never depends on when
the diver books.

## Amendment, 2026-08-22: the unit and lifecycle defaults

A `dive-domain-expert` and a `security-reviewer` pass over the first implementation found that this
decision, as written, answered several product questions **silently** — and that the first of them
is the one that sends the schema back.

**The unit is one tank.** Every warm-water shop sells
"ten dives" meaning ten *tanks*. Ten dives is five two-tank mornings. The first implementation spent
one entitlement per **booking**, which makes a ten-pack buy ten two-tank charters — twenty tanks for
the price of ten. `trips.plannedDives` is the count. A diver holding one dive who books a two-tank
charter gets one tank covered and pays for the other; partial coverage is allowed.

Six more were answered by omission rather than by decision, and each will be contested by a real
shop:

- **Does a package cover instruction?** The `scope` column defaults to `fun_dives`; `all` is the
  deliberate, unusual choice that covers course sessions.
- **When exactly does a package lapse?** The package stores a fixed inclusive `validUntil` calendar
  date. It is not rolling purchase-time arithmetic, so a package bought at 14:32 remains valid for
  the whole stated date and does not drift across daylight-saving changes.
- **Does a shop-cancelled departure give the dive back?** Yes. The entitlement is released and the
  seat has its own `dive_returned` money story rather than entering the owed-cash-refund queue. This
  happens at once, whoever calls the boat off. Reinstating the departure spends the dives again for
  every seat still held, also when the seat's extras were refunded meanwhile.
- **Does a package pay for a seat that already holds money?** Only when that money is for extras
  alone. Then it stays, and the seat reads paid once the dives cover the day. A seat whose fare holds
  money, or was waived, spends nothing.
- **Does refunding the extras unpay the seat?** No. While the dives spent on the seat still cover the
  day, giving back the last money on it leaves it paid by its package, with the refund on the trail
  and the dives still spent. If that refund fails, the seat holds the extras money again. Once the
  dives go back, the seat is unpaid, whatever the extras hold.
- **Does a no-show forfeit the dive?** Answered *yes*, by omission.
- **Are packages transferable?** Answered *yes*, by omission: a seat claim re-points the booking's
  person and leaves the entitlement on the buyer.
- **Does a diver hold dives before paying the invoice?** No. Entitlements are granted only when the
  order reaches `paid`, including when a later Stripe webhook settles an initially open invoice.
- **Does a refund or a chargeback take the dives back?** A full refund and a lost card dispute both
  take back the dives not yet spent; a partial refund leaves them, and the desk decides what it
  meant. Nothing is deleted: an entitlement is spendable only while its order is `paid` or
  `partly_refunded` and no dispute on it was lost (`packageOrderStillBacks` in
  `src/db/money/dive-packages.ts`), and Reports' "dives owed" asks the same question. Dives already spent
  stay spent.

**Nothing above changes the core decision** — entitlements rather than a balance, consumption
through `setBookingPayment`, a link undone rather than an amount credited. Both reviewers said so
explicitly. What it changes is that the feature does not reach `bookSpot` until the unit is settled,
because every surface above it has to agree about what it is counting.

The tables shipped ahead of that answer and are unused: no production path grants an entitlement, so
changing the unit costs a migration and nothing else (H-20260815-no-legacy, pre-pilot).

## Amendment, 2026-10-09: divers buy a package online

The owner approved selling packages on the shop's public pages. `/s/<shop>/packages` lists every
package still on sale (`packageOnSale`: not deleted, and its end date not passed) and earns a
Packages tab in the public nav only while there is one. A diver picks one, gives a name and an
email, and is sent to Stripe's hosted invoice page.

The purchase is an ordinary order on the shop's connected account, raised by
`createDiverPackageOrder` in `src/db/money/orders/packages.ts`, so `invoice.paid` grants the dives through the
same `grantPackageEntitlementsForPaidOrder` a staff-raised invoice uses. Nothing about the grant is
new. Because no staff member raises it, the function makes its own guarantees in place of the role
check: the price is the package row's, the only line is one `dive_package` at quantity one, Stripe
does not email the invoice (a public form must not make the shop's account write to an address
somebody typed), and the Stripe customer carries the name typed on the form rather than the name
the shop has on file for that email. The action is rate limited per IP and per shop and email.

Anyone can type any email, so the address alone never attaches the order to the person who holds
it. It attaches only when the typed name matches the one on file and that person holds no staff
role; otherwise the order goes to a fresh diver record under the typed name with no email (the
shop already has a record at that address), and the desk merges the two if they are one person.
A refused attempt (not on sale, no payments, tax with no address to work it out from) leaves no
person row. When Stripe refuses the invoice afterwards, the emailless record made for a mismatched
name is taken back, since no lookup can reach it; a fresh record carrying the typed email stays,
because a second click may already have matched it. The order records how it came to exist in `orders.source` (`public`
here, `staff` everywhere else); the diver stands as its own creator because
`orders.created_by_person_id` is required, and the order page and both exports read `source`, so
it says "bought online" rather than "by <their name>" whatever roles anyone holds later.

`/ready/<token>` now says how many package dives a diver has left, on the Pay step, counted as
`countSpendableDives` counts them.

## Amendment, 2026-10-14: one dive is one tank, said where it is bought and spent

[H-20261014-package-dive-is-a](../../product/human-decisions/H-20261014-package-dive-is-a.md) (fourth UX review, item 9)
keeps the 2026-08-22 unit and makes it something a diver reads, not only something the ledger
knows. The packages card says "One dive is one tank, so a two-tank trip uses two". The booking's
money block on `/ready` says "Uses 2 of your 5 package dives, one per tank"
(`countDivesSpentOnBooking`, `src/db/money/dive-packages.ts`). The demo's packages are priced as a deal
against the single-tank fare: $200 for five, $375 for ten.

## Amendment, 2026-11-16: a package can be a gift

Aaron decided (issue #4629, option A) how a diver gives a package. "This is a gift" on
`/s/<shop>/packages` asks for the recipient's name and email and a date to send it, today by
default in the shop's zone. The buyer is still the order's person: they pay on Stripe's page and
keep the receipt. A `package_gifts` row names the recipient, the person at the typed email (made
under the typed name when there is none), and `grantPackageEntitlementsForPaidOrder` grants the
dives to that person when the order is paid. There is no claim step and no code: the recipient
books like any diver with dives waiting.

The gift email goes out from the shop tick on the chosen date, inside the shop's send window, once
the order is paid. The unit, the backing rule and the refund rule are unchanged: a full refund or a
lost dispute takes back the recipient's unspent dives as it would the buyer's, and before the send
date it also means no email. A package the shop stops selling before that date still sends it,
because the dives were bought and granted already.

## Amendment, 2026-11-21: which dives are left, on request

Issue #4309. The compact "N package dives left" on `/ready`'s Pay step stays the line. Under it,
when the diver holds two kinds of dive to tell apart or an end date the line does not say, the Pay
step opens on the dives by cover and end date: "3 dives · Courses not included · Use by Dec 30,
2026", soonest to end first, which is the order `entitlementToSpend` spends them in, and one
sentence saying so and that a dive is one tank. Beside a pay button or a balance it stays behind its
own disclosure. `packageDiveGroups` (`src/lib/money/dive-packages.ts`) builds the rows from the same
spendable entitlements `countSpendableDives` counts, so a refunded or lost-dispute order's dives
leave the breakdown with the balance, and the rows always add up to it. Each row names its own
cover, so no total reads as covering a course, and nothing says a seat is held. Expiry, the
redemption order and the backing rule are unchanged.

## What this decision does not settle

Two questions in the originating issue are **not** engineering calls and are deliberately left open
rather than defaulted quietly:

- **Revenue recognition.** Whether a package's money is recognised at purchase or as it is consumed
  is an owner and accountant call, and it differs by jurisdiction. Until it is answered, the order
  is recorded at purchase exactly like any other order, and the entitlement rows carry their own
  `consumed_at` — so whichever answer arrives, the evidence to report it either way is already on
  disk. Nothing in this decision has to change to support the other choice.
- **Expiry.** What a lapsed package does to unused prepaid dives is policy, and an expiry that
  silently eats them is the thing that generates the complaint. The column exists and is nullable;
  a package with no expiry never lapses, which is the behaviour that cannot surprise anyone.

## Alternatives considered

**Stored value — a balance in minor units.** The shape gift cards will need, and the reason it is
wrong here is arithmetic rather than taste: a diver who buys ten dives for $900 and takes a $180
charter has used one dive, and a balance says they have used two. It also drags in the
unclaimed-balance rules that are exactly why gift cards are not scheduled, for a product that does
not need them.

**A promo code with a redemption cap.** Nearly possible today, and the wrong shape for the same
reason a discount is not a purchase: `shop_promo_codes` computes a reduction at payment time and
holds none of the diver's money. It also cannot answer "how many dives do I have left", which is the
question a diver asks on day three.

**Decrementing a counter on the person, rather than rows.** Cheaper, and it loses the two facts that
make refunds and reporting tractable: which booking consumed which dive, and when. A counter cannot
be handed back precisely on a cancellation, and it cannot support consumption-based revenue
recognition at all — so it would decide the open question above by accident, in the direction that
is harder to reverse.

**A new payment status for "covered by a package".** Rejected outright. `PAYMENT_CLEARED` is what
readiness, the manifest and the check-in counter all consult, and a fourth spelling of "this seat is
paid for" is how three surfaces come to disagree about one fact.

## Consequences

- A shop with no packages sees no change anywhere. The tables are empty, every read short-circuits,
  and no surface renders — the same opt-in-by-presence shape the gear register uses
  (ADR 20260815-minimal-gear-register).
- `bookSpot`'s capacity transaction gains a consumption step. It is safety-critical and already
  serialised; the entitlement claim happens inside the same transaction, so two concurrent bookings
  cannot spend one dive twice.
- Unlimited and subscription packages are explicitly out of scope. "Unlimited shore diving for a
  week" is a real product and a harder one; an entitlement with a count is the tractable ninety
  percent.
