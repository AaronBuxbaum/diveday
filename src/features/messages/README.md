# messages

Every message in and out: email, SMS and WhatsApp, reminders, the staff inbox and the help
desk.

## Owns

- Sending: `sms-sender.ts`, `reminders.ts`, `reminder-links.ts`, `person-sent-messages.ts`,
  `phone-line-type.ts` (server only), `unsubscribe.ts`, `desk-pings.ts`.
- Receiving: `inbound-email.ts`, `inbound-mail-store.ts`, `email-events/`, `email-bounces.ts`,
  `sms-webhook/`, `sns-webhook/`, `whatsapp-webhook/`, `reply-keywords/`.
- The inbox and help desk: `inbox-page.ts`, `inbox-seats.ts`, `help-requests/`, `help-request-lock.ts`.
- Settings: `staff-email-page.ts`, `whatsapp-settings-page.ts`, `whatsapp-signup/`.

## Does not own

`notify()` and the renderers (`src/lib/messages/notifications/`), the WhatsApp account store
(`src/db/messages/whatsapp-accounts.ts`), and the words (the bundles).

## Invariants

- `notify()` is the one send entrypoint, each kind with a deterministic idempotency key; a
  reserved test domain never reaches SES; a provider rejection fails closed without exposing
  details; a diver's message goes in their recorded locale, then the shop's, never the sender's.
- Attempt history is append-only, an event applies only when newer, and an unknown message id is
  reported without failing.
- SNS and Meta signatures are verified before any event is trusted, Meta's over the raw body; an
  event that names a tenant applies only to it.
- One channel per diver per message: WhatsApp when connected, otherwise SMS, and a WhatsApp
  failure falls back to SMS. WhatsApp connects only through Embedded Signup, and its token
  never reads back out of `src/db/messages/whatsapp-accounts.ts`.

## Every message kind

One row per `notificationSchema` kind (`src/lib/messages/notifications/kinds.ts`);
`messages-map.test.ts` fails until a new kind has its row. Every kind is an email.

- **Texted**: also sent as a text, WhatsApp when the shop connected it, else SMS
  (`sendCourtesyMessage`). A STOP holds every text.
- **Night**: `held` waits for 08:00 to 20:00 shop time (`maySendNow`, `src/lib/messages/send-window.ts`);
  `exempt` is in `QUIET_HOURS_EXEMPT_KINDS` and goes at any hour; blank goes when the act happens.
- **Retried by**: `queue` is the send queue's drain (`notificationIsQueueable`); `pass` is the
  sender's own next pass; blank is not queued.
- **One per**: what the idempotency key names (`notificationIdempotencyKey`).
- **Opt-out**: `link` is the email's unsubscribe link; `setting` is a switch on the staffer's own
  Email settings.

| Kind | To | Texted | Night | Retried by | One per | Opt-out |
| --- | --- | --- | --- | --- | --- | --- |
| `booking_confirmation` | diver | yes | | queue | booking, per confirmation | |
| `waiver_request` | diver | yes | | queue | waiver record | |
| `guardian_release_copy` | guardian | | | | waiver record | |
| `signed_release_copy` | adult signer | | | | waiver record | |
| `readiness_link` | diver | | | queue | booking and link expiry | |
| `booking_handoff` | diver | | | queue | booking and link expiry | |
| `seat_offer` | diver on the waitlist | | | queue | interest and offer | |
| `seat_offer_commercial` | diver on the last-minute list | | | queue | interest and offer | link |
| `trip_reminder_7d` | diver | yes | held | pass | booking | |
| `trip_reminder_24h` | diver | yes | held | pass | booking | |
| `trip_rescheduled` | diver | yes | | queue | booking and trip revision, or seat move | |
| `fly_safe_correction` | diver | | | queue | seat and correction | |
| `trip_recap` | diver | yes | held | pass | booking | link |
| `trip_conditions_hold` | diver | yes | | queue | seat and published hold | |
| `trip_going` | diver | yes | | queue | seat and cleared hold | |
| `trip_back_on` | diver | yes | | queue | seat and return to the schedule | |
| `trip_minimum_not_met` | diver | yes | exempt | queue | booking | |
| `trip_blowout` | diver | yes | exempt | queue | blow-out row per diver | |
| `booking_cancelled` | diver | | | queue | booking and cancellation | |
| `party_payment_receipt` | party lead | | | queue | checkout | |
| `seat_already_held` | diver who holds the seat | | | | held booking, per hour | |
| `party_not_booked` | party lead | | | | departure and attempt | |
| `welcome` | new account | | | queue | account | |
| `address_confirmation` | account, shop contact or shore contact | | | queue (not shore) | token | |
| `password_reset_request` | staff | | | queue | token | |
| `magic_sign_in_request` | staff | | | queue | token | |
| `diver_sign_in_request` | diver | | | queue | token | |
| `password_changed` | staff | | | queue | account and change | |
| `staff_invite` | invited staffer | | | queue | token | |
| `checkout_recovery` | diver who left checkout | | held | queue | checkout | link |
| `operator_alert` | DiveDay | | | queue | event (account, demo, preview, ceiling, setup request, week) | |
| `interest_received` | shop desk | | | queue | date request | |
| `staff_reply` | diver | yes | | queue | reply | |
| `weekly_digest` | staff | | held | queue | person and week | link, setting |
| `work_order_ready` | gear owner | yes | | | notice | |
| `gear_service_due` | gear owner | yes | held | | notice | link |
| `crew_schedule_change` | crew | | | | settled batch | |
| `desk_after_hours` | owners and managers | | | pass | person and batching clock | setting |
| `seat_sold_digest` | owners and managers | | | pass | person and cursor | setting |
| `stripe_payments_restricted` | owners | | | queue | person and restriction | |
| `move_ask_soon` | owners and managers | | | | ask and person | |
| `roll_call_stale` | owners | | | pass | departure and owner | |
| `roll_call_stale_shore` | shore contact | | | pass | departure | link |
| `how_it_went` | owners | | | pass | departure and owner | setting |
| `incident_missing_diver` | owners | | | pass | report and owner | |
| `incident_missing_diver_found` | owners | | | | report and owner | |
| `shore_alert_stopped` | owners | | | queue | owner and stop | |
| `departure_note` | diver | yes | | | note and seat | |
| `lost_item_found` | diver | yes | | | item and tell | |
| `course_certified` | diver | yes | | | card written | |
| `package_gift` | gift recipient | | held | queue | gift | |
| `interest_received_ack` | diver who asked | | | queue | date request | |
| `setup_request_receipt` | shop asking to join | | | | setup request | |
| `group_list` | trip leader, their divers, the boat | | | | list, event, diver and day | |
| `bookkeeper_month_end` | bookkeeper | | | | shop and month | |
| `bookkeeper_confirmation` | bookkeeper | | | | shop and link expiry | |
| `bookkeeper_notice` | owners | | | | shop, owner, event and time | |
