# H-20261224-late-removal-refund: Is a paid diver refunded when the shop removes them after the deadline?

- **Status:** Implemented
- **Human owner:** Product owner

## Decision or approval needed

**A shop removes a paid diver after the cancellation deadline. Does the diver's money go back?** The deadline is a promise about the diver's own cancellation, but the shop's removal was judged by it too, so the payment was kept without anybody deciding to keep it (issue #5578).

## Minimum outcome to record

What happens by default, and who may say otherwise.

## Outcome

**Decided 2026-12-24 (Aaron Buxbaum, on issue #5578): "Ask staff, refund by default."**

- **Past the deadline, Remove asks whoever may refund**: refund, already chosen, or keep the payment. A removal that says neither refunds.
- **A card payment goes back in full**; a counter payment goes on Orders to be given back by hand.
- **Keeping it is recorded** against the staffer who chose it (`seat_payment_kept` in the shop's activity).
- **Somebody who may not refund is not asked.** The seat goes on Orders for an owner or manager, as before.
- **A diver's own late cancellation is unchanged**: the shop's stated policy still decides it. So are a dive package and a trip credit.

## Unblocks / follow-up

Nothing waits on this.

Part of the [human decision log](README.md#decision-register).
