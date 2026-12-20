# H-20261220-bill-held-receipts-later: Does one unconfirmed receipt stop a shop's billing?

- **Status:** Implemented
- **Human owner:** Product owner

## Decision or approval needed

**Should one checkout whose amount isn't confirmed stop the whole month's close?** It did: the close threw, never closed a later month either, and past the meter's window the fee could no longer be sent, so DiveDay quietly stopped billing the shop.

## Minimum outcome to record

Whether the month closes without the unconfirmed receipt, and when its amount is billed.

## Outcome

**Decided 2026-12-19 (Aaron Buxbaum, on issue #5104):** "bill it later". The month closes without a flagged checkout's amount, the statement records it as held, and the amount is billed in the month its review clears.

How it is held:

- `closePricingMonth` lists every incomplete checkout in the window as `held_checkouts` on the statement and closes the month on the rest.
- Once a held checkout’s evidence is recorded, its collection keeps its original receipt date; the next close bills that lot, at that close’s rate, if no statement has billed it. A month holds only checkouts inside its own billable window, and only a checkout an earlier statement held is carried, even after a time-zone change, so money a closed month left free stays free even if the free term later changes.
- A statement past Stripe's meter window that nothing was ever sent for is billed once as a one-off invoice; one with an earlier send attempt is left to a person.
- Settings > Billing says the held receipts' fee is added to the month they're confirmed in.

## Unblocks / follow-up

Steps in [engineering/percentage-billing-setup.md](../../engineering/percentage-billing-setup.md).

Part of the [human decision log](README.md#decision-register).
