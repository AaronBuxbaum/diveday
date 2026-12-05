# `src/db/schema/notifications.ts`: the long form of its comments

Each section is the reasoning that sat in the comment above the named declaration, moved here so the code reads in one screen. The code keeps the first paragraph and points here. Read a section before you change what it describes; delete one when its code goes.

## recipientEmail

Six auxiliary columns, lifted out of the payload because it is sealed and
no `->>` can reach inside it. Legal erasure matches on them:
`scrub` (src/features/records/anonymize.ts) drops a person's queued mail by
`recipient_email`, `subject_email` and `booking_id`, and the merge sweep by
`recipient_person_id`. As typed columns those matches cannot silently miss
a row whose payload shape drifted. All nullable, because a kind may carry
none of them. None is indexed: the address matches are `lower(...)`, and an
erasure is rare enough that a sequential scan of one shop's queue is the
right cost.

`recipient_person_id` and `recipient_trip_id` are the person and trip the
row was bound to when queued; the drain checks them against the payload
before it sends.

None is a new disclosure: each is an address or number this tenant already
stores in a plaintext column (`people`, `shops`, `interests`). The payload
held raw bearer tokens that exist nowhere else un-hashed.

**Cleared on finish, kept while a row is parked.** The finished writes
(`sent`, `failed` with `switched_off`, `opted_out`, `stale_recipient`,
`missing_payload` or `retry_subject_unbound`, and the park that spends a
row's last recovery attempt) null the payload and all six columns, so a
done row holds no personal data and the 90-day prune can take it
(`RETENTION_DAYS.notification_send_queue`). `retry_subject_unbound` means
the row's binding no longer matches its payload; the drain refuses to
infer identity, and nothing re-offers the code, so it is finished too.

One `failed` path keeps them: `sealed_payload_unreadable` is parked for a
restored key. The drain re-offers it on each daily pass until
`recovery_attempts` reaches `UNREADABLE_RETRY_MAX_ATTEMPTS`
(`drainableStatus`). The final park clears everything.

`booking_id` deliberately carries no foreign key: it is a match handle
for a sweep, not a relationship, and a real reference would make an
erasure's delete order depend on this queue.

**`subject_email` and `subject_phone` are the person the message is
*about***, when that is not the person it is addressed to, and null when
the two are the same. Most kinds are like that. Two are not:
`interest_received` mails the shop's front desk about a diver who used the
public composer, with their name, address, phone and message; and the
`new_account` operator alert mails DiveDay about a shop owner.

Two handles, not one, because an interest may carry a phone number and no
address. The phone match has the same accepted over-reach as the
date-interest phone sweep.

Both are written from `notificationSubjectEmail`/`notificationSubjectPhone`
(`src/lib/messages/notifications/kinds.ts`). `kinds.test.ts` fails on a kind that
declares a contact handle either function has forgotten.

## inboundMessages

A message a diver sent *to* the shop — a reply to a booking confirmation, a
WhatsApp "running late", a question from an address nobody has on file (ADR
20260907-two-way-inbox). Every DiveDay message used to be one-way; divers
replied anyway and the reply landed in a mailbox nobody read at the counter.

Attribution is by address: the receiving route resolves the shop first (the
reply-to token for email, the WhatsApp Business Account for WhatsApp) and
only then matches `from_address` to a person **inside that shop** — email
against `people.email`, a phone against the digits of `people.phone`. No
match leaves `person_id` null and the row reads as an unknown sender; it
is never guessed across shops.

`provider_message_id` is unique per channel, which is what makes a redelivered
webhook a no-op rather than a duplicate row. `in_reply_to_delivery_id` is set
when a header names the outbound message (email `In-Reply-To`) and that
message was one of the tracked kinds; it goes null, not missing, when the
delivery trail is pruned.

Soft-deleted like everything else (ADR 20260820-every-delete-is-soft): the
word on screen is Delete, the row stays. `answered_at` is the inbox's one
state — a reply from the record sets it, so does a staffer saying it was
handled by phone.
