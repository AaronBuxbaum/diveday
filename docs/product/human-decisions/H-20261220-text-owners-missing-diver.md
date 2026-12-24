# H-20261220-text-owners-missing-diver: Does a missing-diver alarm ring the owners' phones?

- **Status:** Implemented
- **Human owner:** Product owner

## Decision or approval needed

**Does a missing-diver alarm text the owners, or stay email only?** A crew member files "diver not back aboard", and the owner at home finds out when they next look at their inbox, unless that phone happened to press "Wake this phone" on that one departure (issue #5025, audit notifications-05). H-20261016-missing-diver-report-alerts and H-20261014-stale-roll-call-recipients had both chosen email only, so this reverses that default for one message.

## Minimum outcome to record

Who is texted, for which messages, over which channel, and whether quiet hours hold it.

## Outcome

**Decided 2026-12-19 (Aaron Buxbaum, on issue #5025):** "text every owner (and the shore contact when it has a consented phone) for `incident_missing_diver` and `incident_missing_diver_found`, over SMS, keeping the email. The stale or open roll-call alarm stays email only."

How it is held (`src/db/boarding/missing-diver-alerts.ts`):

- **Every owner with a textable phone**: their own person row's phone, in international form (`smsRecipient`), on an active owner login (`ownerLogins`). A number on the STOP list is never texted (`stopListedSmsProvider`), and an untextable or missing phone is skipped; the email still goes to each of them.
- **SMS, never WhatsApp, not held by quiet hours.** A shop's WhatsApp needs a template, and an alarm that waits for morning is not an alarm. The words come from the staff bundle (`manifest.missingDiverAlert.text`): the shop, the departure and the report's link behind the staff sign-in. No name, no severity, nothing the report says.
- **Email stays what "told" means.** A text, like the push, is an extra and never counts: a retry still re-emails only the owners not reached, and `missing_alert_sent_at` still waits for every owner's email.
- **At most one alarm text per owner per report, whether or not their email went.** Each owner's `incident_alert_recipients` row is stamped `alarm_text_claimed_at` before the send, by a conditional write, and never taken out, so a retry, a second pass or a crash cannot text anyone twice. The cost is that a text whose send failed is not tried again, as a push is not. A text goes only for a diver who may be missing now: raised or filed within six hours of the incident, the push's rule without its fifteen-minute window.
- **The all-clear by text goes to the owners texted**, once each (`all_clear_text_claimed_at`, claimed the same way), with how many are still reported missing on the departure. It does not wait on the all-clear email. An owner whose alarm text was tried but failed may still get it: the safe side, as an email whose send never reported back.
- **Never for a rehearsal, a cancelled departure, a demo shop, a draft or a discarded report**: the alarm's own filters, unchanged.
- **The shore contact is not texted.** It has a consented email (`shops.shore_alert_email`) and no phone anywhere in the schema; `emergencyReference.shoreContact` is free text with no consent. Texting it waits on a structured, consented shore phone (H-20261014-stale-roll-call-recipients' open follow-up); no consent is assumed.
- **The stale roll-call alarm is unchanged**: email only.

## Unblocks / follow-up

Amends H-20261016-missing-diver-report-alerts ("no SMS"). Still open: a consented shore contact phone, then its text.

Part of the [human decision log](README.md#decision-register).
