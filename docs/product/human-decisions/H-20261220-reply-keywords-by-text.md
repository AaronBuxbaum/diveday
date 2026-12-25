# H-20261220-reply-keywords-by-text: May a texted C cancel a seat?

- **Status:** Implemented
- **Human owner:** Product owner

## Decision or approval needed

**May a diver cancel or ask to move a seat by text, the way WhatsApp already allows?** A `C` over SMS releases a seat and can move money on the word of a phone number, on the same number where CANCEL is a carrier opt-out word.

## Minimum outcome to record

Whether SMS reads `C`, `M` and the confirmation code, and whether CANCEL keeps meaning opt-out.

## Outcome

**Decided 2026-12-20 (Aaron Buxbaum, on issue #5295):** "build it now". A texted `C`, `M` or code takes the same path as on WhatsApp: `C` names the departure and texts a code, only that code from the same phone releases the seat, and `M` goes to the shop. STOP and its synonyms, CANCEL, CANCELAR, START and LATE keep their meaning. Recorded as amendments to ADRs [20260909-reply-keywords](../../architecture/decisions/20260909-reply-keywords.md) and [20261007-sms-stop-and-help](../../architecture/decisions/20261007-sms-stop-and-help.md).

How it is held:

- `parseSmsReply` hands a `C`, `M` or code to `handleSmsKeyword` (`src/features/messages/sms-webhook/keyword-reply.ts`), after the carrier words and LATE, so no opt-out is ever read as a keyword.
- On the shared sender a code goes to the shop where that phone's `C` is pending, and a `C` or `M` to the shop of its soonest held seat, demo shops left out; a phone with neither files nothing.
- `sendStaffReply` texts only DiveDay's own keyword answers; a staffer's words still never go out by SMS (20260907-two-way-inbox, decision 7).
- Every answer by text starts with the shop's name, since all shops share the number.
- The SMS reminder ends with the offer line when it carries the readiness link, within the night-before text's three parts.

## Unblocks / follow-up

Nothing reaches a diver until the toll-free number's two-way setting is on (manual action `sns-sms-account-limits`), the same step STOP and LATE already wait on.

Part of the [human decision log](README.md#decision-register).
