# 20260803-booking-payment-events — Keep a local append-only money trail beside the mutable payment row

- **Status:** Accepted; amended 2026-11-03 (issue #2716): the entries are now the only store, and
  `booking_payments` is a view that folds them. See "Amendment 2026-11-03" below. Amended
  2026-12-23: each entry also names the payment it is about. See "Amendment 2026-12-23". Amended
  2026-12-25: every total and every report is read from those payments. See "Amendment 2026-12-25".
- **Date:** 2026-08-03

## Context

`booking_payments` is **one mutable row per booking**. `setBookingPayment` is a full-row upsert:
a refund overwrites the capture it reverses, a balance overwrites the deposit it completes, a staff
correction overwrites whatever was there before. Afterwards the row says `refunded` and nothing in
this database says money ever arrived, how much, in which currency, or against which Stripe object.

That is finding **DATA-M3** of the 2026-08-02 review ("no local money history"), and it is the
concrete half of open human decision **HD-14**: *invest in the local append-only trail now, or
accept Stripe as sole historical ledger until the first dispute.* This record is the first option,
taken deliberately.

The constraint that makes it cheap is already in place. Every writer of `booking_payments` in the
repo funnels through one function — `setBookingPaymentIfNotFinal` delegates to `setBookingPayment`,
and the checkout cascade, both order cascades, the automated cancellation refund and the staff
roster control all reach one of those two. There is exactly one place to write the trail from, and
it already holds a per-booking lock (`withBookingPaymentLock`) inside a transaction.

## Decision

**`booking_payment_events` records every transition of a booking's payment state, appended inside
the same transaction as the mutation that caused it.**

- One row per transition: `status`, `previous_status`, `amount_cents`, `currency`, `provider`,
  `provider_ref`, `operation`, `note`, `occurred_at`. Shaped like the repo's other append-only
  trails (`roll_call_events`, `activity_events`) — nothing is ever updated in place, the newest row
  restates the current state, and a correction is a further row.
- **Written in `setBookingPayment`, not at call sites.** The one funnel is the point: a future
  writer cannot forget the trail, because there is no way to mutate `booking_payments` without
  passing through it. The append happens under the same lock and in the same transaction as the
  upsert, so the two commit or roll back together.
- **`operation` is a pg enum, never a sentence** (`manual_mark`, `checkout_settled`,
  `order_settled`, `order_refunded`, `cancellation_refund`) — `src/db` returns codes and the UI
  picks the words ([20260731-domain-layer-copy-leaks](20260731-domain-layer-copy-leaks.md)). It
  defaults to `manual_mark`, which is what an unannotated write genuinely is: a staff member
  setting the status by hand. Every machine writer states its own.
- **`currency` carries no default.** An amount whose currency was guessed is not evidence
  ([20260731-shop-currency](20260731-shop-currency.md)); every writer already states it.
- **Transitions, not writes.** A write that changes nothing material appends nothing. The checkout
  webhook cascade deliberately re-runs on every redelivery to self-heal a partial write; without
  this rule the table would become a webhook delivery log rather than a money history. The
  comparison covers status, amount, currency, provider, provider reference and note — so a deposit
  topped up to a full fare *is* a transition even though the status word does not move.
- **Refusals append nothing.** `setBookingPaymentIfNotFinal` swallowing a lesser status over a
  refunded/waived row, or refusing to pay a cancelled booking, mutates nothing; a trail row there
  would claim a transition that never happened. Those refusals already emit `payment.refused_*` log
  lines.
- **Cascade delete on both foreign keys,** unlike `booking_payments`, whose rows the demo reaper
  and demo-schedule reset each clear by hand from their own topologically-sorted lists. A trail row
  describes exactly one booking of one shop and has no meaning once that booking is gone; those two
  hand-maintained lists are precisely where a forgotten child surfaces as an FK violation mid-reap.
- **One index**, `(shop_id, booking_id, occurred_at)`, backing the one query it serves —
  `listBookingPaymentEvents`, one booking's history newest first, shop-scoped so the tenant
  predicate is index-served.

## Alternatives considered

- **Accept Stripe as the sole historical ledger (HD-14's other option)** — free today, and correct
  right up until the first dispute, a Connect disconnection, a shop that switches processors, or a
  refund conversation about a counter-cash payment Stripe never saw. Reconstructing "what did this
  diver actually pay?" would mean a live API call per booking against an account we may no longer
  have a token for. Rejected, but the ADR exists so the trade is recorded rather than assumed.
- **Version `booking_payments` in place (an `is_current` flag, or history-by-insert)** — turns
  every read of the current state into a "newest row" query, and every existing consumer
  (`paymentsByBooking`, readiness gating, the roster) would have to learn it. The current row is
  read on hot paths; the history is not.
- **Write the trail at each call site** — five call sites today, and the sixth is the one that
  forgets. The funnel already exists; using it is strictly safer.
- **Append on every write, including no-op replays** — simpler comparison, but a Stripe webhook
  storm turns a money ledger into a delivery log, and the delivery log already exists
  (`stripe_webhook_events`).
- **A new `checkout_status` value / a separate refusal log** — see
  [20260803-async-payment-failed](20260803-async-payment-failed.md) for the first; the second is
  covered by the existing structured logs.

## Consequences

Makes easy: reconstructing a booking's money history offline, answering a chargeback without a
Stripe round-trip, and auditing what a replayed webhook actually changed. The trail is written
under the same lock that already serializes payment writes, so it inherits their concurrency
guarantees rather than inventing new ones.

Makes harder: one extra `SELECT` and (on a real transition) one extra `INSERT` per payment
mutation, inside a lock that other payment writes queue behind. Both are single-row, primary-key /
unique-index operations on a table with one index.

### What this deliberately did not do

- **It does not surface the trail anywhere in the UI.** No staff page reads
  `listBookingPaymentEvents` yet. The table is evidence first; a diver-record "payment history"
  panel is a separate slice, and shipping the ledger before the screen is the right order — a
  screen can be added over a full history, but history cannot be added retroactively.
- **It does not backfill.** Bookings settled before this migration have no events. Their current
  row is all there is, exactly as before.
- **It did not export.** `src/db/export/index.ts` gained `booking_payment_events.csv` shortly after this
  record, and the several-tables-at-once decision it deferred was made on 2026-08-06 by
  [20260806-export-operational-records](20260806-export-operational-records.md).
- **It does not record refusals, or Stripe-side events that never touched a booking's payment
  state** — a failed async payment, an expired session. Those live in `stripe_webhook_events` and
  the structured logs.
- **It does not make `booking_payments` immutable.** The current row is still a mutable upsert;
  this is a trail beside it, not a replacement for it.
- **It does not decide how long the trail is kept.** That is
  [20260803-append-only-retention](20260803-append-only-retention.md), whose window values are
  HD-11's to set.

### Escape hatch

If the write cost ever shows up on the booking path, the append can move behind the same
`db.transaction` the caller already opens without changing the table (it is already there today) —
or, at the cost of the guarantee this record exists for, become an after-commit write. Dropping the
table entirely is one migration and deleting one function; nothing reads it on a hot path.

## Amendment 2026-11-03: the entries are the store, `booking_payments` is their fold

Issue #2716 (codebase review idea L06-1, Aaron chose "Build all three" for the payments group).

The trail had become the better record of the two: every write already went through the one funnel,
every transition already appended a row, and the newest row already restated the current state. The
mutable row was a second copy that could only drift from it, and a refund still overwrote it in place.

- **`booking_payments` is a view**, `select distinct on (shop_id, booking_id) … from
  booking_payment_events order by shop_id, booking_id, seq desc`, with the old table's name and its
  columns. Its `updated_at` is the newest entry's `occurred_at`, its `created_at` that entry's own. Every reader
  (the roster, readiness's `PAYMENT_CLEARED` gate, Reports, refunds) keeps reading it unchanged, and
  a release still serving during the deploy keeps reading it too. Nothing can write it.
- **`setBookingPayment` only appends.** Under the same per-booking lock it reads the fold, compares,
  and appends one entry when something material changed; it returns the new state, or the unchanged
  one. The comparison now also covers `method` and `recorded_by_person_id`: with no mutable row, a
  change the trail skipped would be a change lost, so the same mark made by another staffer is an
  entry of its own.
- **Newest is the latest `occurred_at`, then the highest `seq`** (a new bigserial). The app clock
  can give two writes in one transaction, or under a pinned `DIVEDAY_CLOCK`, the same instant, and
  the fold must never tie; `seq` alone is not trusted because entries written before it existed
  were numbered in storage order. The index is now `(shop_id, booking_id, occurred_at, seq)`, and
  leading with `shop_id` in the `distinct on` lets a reader's shop predicate reach it.
- **The 7-year prune never takes a booking's newest entry,** since that entry is the booking's
  payment state; an old paid seat must not turn into one that sailed owing.
- **A replay no longer moves `updated_at`.** It used to bump the mutable row on every redelivery;
  now the time is when the state was last really reached, which is what the owed-refunds list and
  the month's report lines meant by it.
- **Erasure scrubs `note` on the entries,** which also scrubs the current state, since the state is
  the newest entry.
- **Export** reads the entries once: `booking_payment_events.csv` in write order, and the bookings
  file's `payment_*` columns from the newest entry per booking.
- **No backfill** (H-20260815-no-legacy): bookings whose state lived only on the dropped table
  read as unpaid.

The rest of #2716 (one `money_entries` table with components and directions, tips, orders and
checkouts as entries, one monthly report grouped by component) is not part of this amendment.

## Amendment 2026-12-23: each entry names its payment and what that payment still holds

A seat can be paid by a deposit, a balance, an invoice and cash at once, but an entry carried only
the running total. Whoever wrote the next entry had to work out what every other payment still held,
and most of December's money faults were that step missing one.

- **Four columns on the entry:** `source_kind` (`checkout`, `order`, `hand`, `dive_package`,
  `trip_credit`, `decision`), `checkout_id` or `order_id` to match, and `source_held_cents`, what
  that payment alone holds for this seat after the entry. Two checks tie them together.
- **It states a level, not a movement.** Repeating a Stripe message changes nothing, and the prune
  keeps the newest entry of each payment where it used to keep the newest of the seat.
- **`decision` starts the seat again.** Waived, unpaid, a blank Paid mark, or everything handed back
  after a cancel: nothing written before it counts as held. A seat's payments are the newest entry of
  each one written since the newest `decision`, added up.
- **One writer, `setSeatSource`** (was `setBookingPayment`). A caller says what its own payment did:
  it `holds` an amount, it `gaveBack` an amount, or it `tookBack` a refund that failed. A receipt is
  named by checkout or order, and the type requires it.
- **A receipt that `holds` an amount writes the seat's total as the sum.** `setSeatSource` adds up the
  seat's sources, the new one included, and ignores the total the caller gives. The sum is stored by
  that one writer, not computed by the `booking_payments` view, so no screen's read got slower.
  Refunds and failed refunds do the same: the source they name goes down or back up, and nothing
  works out what the seat's other payments hold. Hand money, packages and trip credit still write a
  total their caller worked out; the money tests compare it with the sum after every test, except
  where a named fault makes it wrong.
- **A group refund made again after it failed takes the money that came back, not a seat's.** When the
  amount is the one that failed, it uses up that returned money and no seat moves. When the amount
  differs and a seat still holds money, it waits for staff to match it, to a seat or to the refund
  that failed. Matching it to the failed refund uses up the returned money and moves no seat. It
  never falls on a diver because theirs is the only seat holding money.
- **A receipt handed back by hand no longer counts toward the fare.** After such a return and a new
  booking of the seat, a new Stripe payment lands on it instead of waiting for staff. An older refund
  of that receipt that fails later pays nothing toward the new booking: the diver is owed it, and the
  seat stays as it was.
  The same holds when the money went back to the card, in one refund or several: once the seat held
  nothing and was booked again after a cancel, no refund from before then puts money on it
  (`bookings.rebooked_at`). A day change, a move or a corrected name is not a new
  booking for that check. New money is asked separately: after a return by hand, a new Stripe payment
  also lands once the seat has been given a new day, departure or name (`bookings.seat_reopened_at`).
- **A payment that ever waited for staff never pays a seat by itself.** That is asked of the seat's
  own share: one diver's share of a shared checkout waiting for staff holds back no other diver's. Marking it handled settles it
  with the diver, so a repeated message or a later check of the same payment changes no seat.
- **A refund that fails after a cancel marks the seat owed** (`refund_failed`), so it joins the list
  staff already pay from.
- **The columns are nullable, and an older entry has none.** The sum counts money on such an entry as
  nothing. DiveDay has no users yet, so nothing is converted: demo data is seeded again, and any
  other database with older entries needs a reset or a backfill first.
- **DiveDay's own seat refund now locks the seat, then the checkout, before it writes.** Naming the
  checkout takes a share lock on it, and two seats of one party refunded together would deadlock.

## Amendment 2026-12-25: the payments are the only account of the money

The amendment above left three older ways of saying what a seat holds: hand money, packages and trip
credit wrote a total their caller worked out, `manual_held_cents` repeated what the hand payment's own
entry says, and a seat paid both ways had the made-up provider `mixed`. Reports still found a payment
by matching the seat's one Stripe reference.

- **No caller states a total.** `setSeatSource` adds up the seat's payments on every entry. Staff
  marking money by hand state only what the shop holds by hand after the mark.
- **`manual_held_cents` is gone.** The `booking_payments` view reads `hand_held_cents` from the newest
  hand entry since the last `decision`.
- **`mixed` is gone.** `provider` names who took the newest receipt, and the view's `also_by_hand` says
  staff also took or settled money beside it. Screens show the same words as before.
- **Reports takes off a payment's tax and pass-through fee while the seat still holds money from that
  payment.** It asks the payment's own newest entry. Matching the reference missed one of two payments
  whose refunds both failed after cash was taken, so its tax was counted as revenue.
- **Cash stays in the month it was taken.** The money lines count what each hand entry added, at that
  entry's own time. They used the seat's newest entry, so any payment or mark in July moved June's cash
  into July. Cash given back comes off the newest cash first, in the month that cash was taken.
- **An invoice settled at the desk joins a seat paid by card and by hand** as its own payment. It was
  dropped without a word, so the seat read part-paid and Reports were short. A seat with money already
  refunded still misses one; the model tests name that fault.
- **Weather refunds compare each payment with its own previous entry,** and a refund that failed is
  taken off again even when the seat stays partly refunded.
- **A seat paid by hand with no amount** still reads "not recorded", never $0.

This replaces two sentences above: that hand money, packages and trip credit write a total their caller
worked out, and that a receipt is what makes the total a sum.
