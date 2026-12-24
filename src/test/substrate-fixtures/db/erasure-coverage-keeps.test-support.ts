/**
 * Person-reachable tables the erasure deliberately leaves alone, and why.
 *
 * Reasons invite review of each decision. Three arguments apply throughout:
 *
 * - **A current staff member is never erased** (`anonymizeDiver` refuses anyone
 *   holding a staff role; a former one can be, and their own notes are cleared),
 *   so a table whose only person column is the staffer who acted is not about
 *   the diver at all. Their name on the record is the shop's
 *   accountability trail, which the ADR keeps on purpose.
 * - **A pointer is not a disclosure.** A row that names a diver only by
 *   `person_id` says nothing once that person's row is erased, and the name
 *   joined at read now resolves to the anonymized one. Keeping the id is also
 *   what lets a replayed erasure reach the same rows.
 * - **An id-only row about a shop object** — which seat, which unit, which
 *   departure — is the shop's record of its own day.
 */
export const ERASURE_KEEPS: Record<string, string> = {
  trip_credit_entries:
    "Promotional value and its economic journal retain anonymous beneficiary ids; erasure removes personal data from the person record, never changes outstanding balances (ADR 20261116-promotional-trip-credit-ledger).",
  roll_call_deck_counts:
    "the captain's head count at a checkpoint: a number and the staffer who recorded it, with no diver column and no free text; the staffer is never erased",
  dive_participation_notes:
    "that a seat dived or sat out one dive, by seat and dive number: a code and a time, no words. Its one person column is the staffer who recorded it, a pointer joined at read; the diver is reached through the seat, which the erasure scrubs",
  package_gifts:
    "which order was a gift, which person got the dives and the date the mail went out, by id only; the recipient's name and email live on the person row, which the erasure clears, and the dives themselves follow the package entitlement rules (ADR 20260822-a-package-is-entitlements-not-money)",
  // --- staff prose that may mention a diver: not their data, so not swept ----
  // Erasure removes a person's own data only. The person is
  // reached by a pointer, and a mention of them in words somebody else wrote is
  // not redacted.
  trip_change_events:
    "staff-typed plan values for one departure (meeting point, conditions, sites); the person is reached only by the actor pointer, and a mention of an erased diver in a value is not redacted",
  pre_departure_check_events:
    "a crew member's checklist ticks and notes; a note that mentions an erased diver is staff prose and is not redacted (the erasure epoch still discards a stale offline note)",
  incident_reports:
    "the shop's liability record: the narrative is staff prose and is kept verbatim; the diver is unlinked through the seat and the erased name (ADR 20261012-incident-reports, H-20261013-incident-report-erasure)",
  incident_report_addenda:
    "dated staff additions to a filed report; kept verbatim for the same reason as the report",
  incident_alert_recipients:
    "which owners the missing-diver alarm reached, by id and time; part of the same liability record, and it holds no name or address",
  // --- the diver is named only by a pointer, or not at all -----------------
  buddy_team_members:
    "which seats dived together, by id; the team's words live in `buddy_team_events`, which the erasure does redact",
  booking_checkout_bookings:
    "how one checkout's money split across the seats it paid for — five amounts and two ids",
  boarding_observations:
    "a dock sighting: which seat on which departure, when, and the staffers who recorded or dismissed it, with no diver column and no free text; the diver is reached only through the seat, and an erased diver's open sighting stops holding a place (#4474)",
  booking_arrival_events:
    "the arrival ledger for a seat: a status, a source and the staffer who recorded it, with no diver column and no free text",
  dive_package_entitlements:
    "ids, a consumption timestamp and an expiry — how many dives of a package are left, which is the shop’s own balance",
  disruption_recovery_events:
    "the shop’s cancellation follow-up, codes, timestamps and object ids only; booking/person pointers reach anonymized records and actor names resolve live, never stored prose",
  trip_blowout_divers:
    "who was offered a re-book when a departure blew out, by id, plus whether the message left. The address it went to lives on the notification rows, which are redacted",
  trip_invitations:
    "that an invitation was sent for a seat, by id. Its risk is not disclosure but #1616, where the foreign key aborts the erasure transaction outright",
  trip_read_marks: "how far a staff member has read a trip’s desk lines",
  today_read_marks: "a staff member’s Today catch-up state",
  today_read_mark_events: "IDs cascading with marks or desk lines",
  stripe_refund_failures:
    "a refund Stripe reported failed or canceled: an amount, Stripe's status and reason codes (the reason narrowed at the webhook to Stripe's documented words by `refundFailureReasonOf`, anything else `unknown`), and the order, checkout or seat it reverses, by id, with no name, address or free text; the diver is reached through that order or checkout, which the erasure redacts (issue #2291)",
  payment_disputes:
    "a card dispute's amount, status and evidence deadline, pointing at its order or checkout by id with no name, address or free text; the diver is reached through that order or checkout, which the erasure redacts (ADR 20261009-stripe-reversals-reach-diveday)",
  booking_referrals:
    "that one seat arrived from another seat's recap link — two booking ids and a timestamp, and nothing else. Both bookings carry their own erasure, so the diver either side of the link is erased where they are stored",
  date_request_offer_bookings:
    "which date-request offer answered which booking, by two ids only. The linked booking is scrubbed by erasure, and the request's identifying fields are blanked; keeping the link prevents the same offer from holding capacity twice",
  trip_sightings:
    "what a crew tapped at a site: a species slug from DiveDay’s own catalog, a count, and the site’s name as it stood. Its two person columns are the crew member who tapped and the one who undid it, pointers joined at read the way the catch-up strip's desk lines are",
  trip_help_requests:
    "that someone at a seat asked for help and when it was handled; a kind and a status, no words. The helper and recorder are staff pointers joined at read, so an erased person resolves to the anonymized name",
  work_order_items:
    "which of a diver's pieces one service ticket covered — two ids. Both ends are erased where they are stored: the piece's note and serial clear, the ticket's words are redacted",
  work_order_care:
    "a ticket's Work done record: which check, passed or failed, the day performed and the next due date — a care code, two dates and a boolean about equipment, no words",
  work_order_events:
    "a ticket's status trail: which status it moved to, when, and the staffer who moved it. No diver column and no free text",
  payment_operation_intents:
    'a Stripe object id and a status word. Every writer passes a status or a fixed sentence — `session.status`, `result.status`, "booking already has an active checkout attempt" — so `error_message` never carries provider prose about a person',
  processor_erasure_obligations:
    "kept deliberately by ADR 20260803-processor-erasure-obligations: it names the erased person and whoever discharged the obligation, which is how an unfinished erasure stays visible",
  account_step_ups:
    "cleared by ON DELETE CASCADE from the account_sessions rows the erasure deletes; user_accounts is retained with its identity redacted and disabled",
  trip_series_crew:
    "who sails with a repeating departure on every new date — a staff roster row, like `trip_assignments`",
  customer_gear_notices:
    "that a ready message or a service reminder went to a diver, on which channel and how it went — a kind, a status and a date. Never the address or the words",
  customer_gear_reminder_settings:
    "whether a piece's service reminders are off — a timestamp on a piece whose note and serial the erasure clears",
  work_order_bills:
    "which order billed which ticket — two ids. The order keeps its own erasure answer, and the ticket's words are redacted",
  crew_away_acknowledgements:
    "that a staffer said an away crew member is working a departure anyway, and who took it back — four ids and two dates. Only crew are its subject, and it holds ids and dates, no words",
  crew_notices:
    "that a crew member was put on, taken off, or answered about a departure — a change code, two ids and two dates. Only crew are its subject, and it holds ids and dates, no words",
  weekly_digest_sends:
    "that a staff member's Monday email went out for a week — a date and a delivery status. Only staff receive it, and it holds a date and a status, no words",

  // --- the shop's own objects, holding nobody ------------------------------
  // The teaching-note author brings trips and these departure-only children
  // into the person-key closure. It is a staff actor, not a diver subject.
  trips:
    "the shop's departure: schedule, price, conditions, arrival notes and private teaching focus. Its person key names the staff note author, not a diver; a mention in staff prose stays (owner, 2026-11-01)",
  trip_requirements:
    "the gates one departure asks of every diver (waiver, level, specialties, nitrox, payment): the shop's rule, never a diver's data",
  trip_schedule_days: "the meeting windows of one departure: timestamps only, no person",
  departure_boat_safety_snapshots:
    "the hull's papers, radio and notices as they stood when the boat left: the boat's record, no diver",
  offline_manifest_snapshot_revisions:
    "a revision counter per departure that tells an offline manifest it is stale; it holds no manifest and no person",
  trip_conservation:
    "measured actions from a departure: kind, quantity, place and staff prose, attributed to the shop. Its only person key names the staff recorder; a mention of an erased diver in staff prose stays (owner, 2026-11-01)",
  trip_dives: "the dives inside a departure, by site and order",
  trip_recap_photos:
    "the shop’s photographs of a departure, uploaded by a staff member and attached to the trip rather than to anyone on it. A photo *of* a diver is `recap_photos`, which the erasure deletes and queues for blob deletion",
  dive_sites: "a place, its briefing and its conditions",
  dive_site_creatures: "which catalog species a site lists",
  dive_packages: "the shop’s price list of multi-dive packages",
  pre_departure_checklist_items: "the shop’s own checklist lines",
  gear_items: "the shop’s own units: a serial number, a size, a service note about the unit",
  deals:
    "a discount the shop published: a shop-wide code's window and ceiling, or a last-minute deal on a departure and how many people it reached. The addresses it reached are on the interest rows, which the erasure redacts",
  course_form_versions:
    "the wording of a course form as the shop saved it, and the staffer who saved it. The signed copy is `course_form_records`, which the erasure redacts",
  waiver_materiality_decisions:
    "an owner's ruling on whether a template change was material — a decision about the shop’s text, not about any signer",
  // --- the staffer who acted is the only person on the row -----------------
  crew_assignment_requests: "a crew member asking for a departure, and the answer",
  executed_dives:
    "what the crew recorded about a dive that ran — depth, time, conditions, and why the plan changed",
  gear_service_events: "a technician's record of servicing a unit",
  boat_snags:
    "a crew member's note about a problem on a boat, and who later found it still there or fixed",
  course_elearning_codes:
    "the shop's own ledger of codes it bought, kept as spent when the student holding one is erased",
  trip_stage_events: "the crew moving a departure through its stages",
  dive_not_made_events: "the crew recording a planned dive not made, and undoing it",
  safety_drills: "a drill the shop held, for its insurer",
  safety_drill_participants: "a crew member who took part in a drill",
  recovery_activities:
    "non-diving activity arrangements; staff names resolve live to anonymized people",
  recovery_activity_offers:
    "immutable nonpersonal prepared facts and source IDs; no contact payload or recipient name",
  recovery_activity_participants:
    "id-only allocation evidence; anonymized subjects cannot be newly confirmed; promised places remain held until explicit cancellation",
  recovery_activity_events:
    "immutable id-only transitions and staff attribution; names resolve live",
  trip_blowouts: "who called a departure off, and when",
  marine_life_requests: "a staff member’s search for a species DiveDay does not carry",
  integration_oauth_states:
    "a single-use OAuth handshake bound to the staff member who started it and expiring in minutes",
  departure_notes:
    "an operational note a staffer sent to everyone on a departure — the parking, the meeting point — and who sent it. It is addressed to a departure, not to a diver: no recipient is stored, and its one person column is the staff sender",
};
