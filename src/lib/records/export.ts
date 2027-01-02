/**
 * Full-shop export bundle: RFC-4180 CSV serialization and ZIP assembly
 * (ADR 20260722-full-shop-export). Framework-free — the data arrives as plain
 * tables from src/db/export/index.ts and leaves as bytes the route can stream. The
 * CSV column sets written here are the documented contract the planned
 * importer, scheduled backups, and read API reuse; change them deliberately.
 */

import { createHash } from "node:crypto";
import { strToU8, zipSync } from "fflate";
import { buildCsv, type CsvValue } from "@/lib/platform/csv";
import { abortAfter } from "@/lib/platform/deadline";

export { buildCsv, type CsvValue, csvCell } from "@/lib/platform/csv";

import { type Environment, liveEnvironment } from "@/lib/platform/env";
import {
  isManagedStorageUrl,
  mediaStorageConfigFromEnvironment,
  readS3Object,
} from "@/lib/platform/storage";
import { cachedFormatter } from "@/lib/time/intl-cache";

export type ExportTable = {
  /** File name inside the bundle, e.g. "people.csv". */
  file: string;
  header: string[];
  rows: CsvValue[][];
  /** One line for the bundle README describing what the file holds. */
  note: string;
};

export type ExportFile = { name: string; content: string | Uint8Array };

/**
 * The bundle's file list and README notes, in bundle order. One definition so
 * the loader, the counts query behind the settings page, and the README can
 * never drift apart (a sync test enforces it).
 */
export const EXPORT_FILE_NOTES = {
  "shop.csv": "The shop profile, packing checklist, rental catalog, and rental prices.",
  "boats.csv":
    "The shop's boats: how many people each takes, crew included (capacity), the passenger limit on its certificate, the total-persons limit there (crew included), each when the shop recorded it, the dates its certificate expires, its next safety inspection is due and its registration and insurance expire, and its radio identity: the call sign, upper case, and the nine-digit MMSI the emergency card prints for departures on that boat. Every date is a calendar day the shop typed; an empty one was never recorded. A boat with a deleted_at is one the shop deleted, kept because old departures name it.",
  "trip_lenses.csv":
    "The shop's trip tags, as they appear on its public schedule. trips.csv points at one by lens_id.",
  "contacts.csv":
    "One flat row per person, shaped for another system's import wizard: names pre-split, the best certification record (current before expired, verified before pending, expiry included so the destination can enforce it), Nitrox status, rental sizes, and the most recent live signed waiver (accepted/date/source, medical_review holds excluded on purpose). The normalized files stay authoritative — this file exists so leaving never means hand-merging CSVs. Certifications imported from it should land unverified in the destination until its staff re-check the record; a waiver_accepted row should land trusted-and-marked-imported the same way this shop's own importer treats one. no_certification_declared_at is the date this diver said on a public form that they hold no certification at all — a Discover Scuba customer, a snorkeler, somebody yet to start a course. It is their own word and never a certification, level, or evidence. Blank means only that nobody has that answer on file, which is not the same as a diver who said no. It is also blank once the shop holds any certification for them, or once staff cleared it as never said; people.csv carries the raw stamp and its clearance separately.",
  "people.csv":
    "Everyone the shop knows — divers and staff — with their roles. no_certification_declared_at is the date the person said on a public form that they hold no certification at all; it is their own word and never a certification. Read it with the two columns beside it: no_certification_cleared_at set means staff said the person never gave that answer, and it is superseded. A blank no_certification_cleared_at with no_certification_cleared_by_person_id set is not a contradiction — it means staff corrected it once and the person has stated it again since, so the answer stands and that column records who disagreed. contacts.csv resolves all three into one cell. drysuit_experience_seen_at is when a staff member recorded seeing the person dive dry, and drysuit_experience_seen_by_person_id who, with drysuit_experience_seen_note saying what they saw; it is staff-observed, never a drysuit card. last_dive_on is the last dive anywhere as a staff member recorded it; their dives with the shop are in bookings.csv, and the later of the two is their last known dive.",
  "cards.csv":
    "Every card the shop holds on file, one row each: kind says whether it is a level, specialty (deep, wreck, night, drysuit) or nitrox (EANx) card, level, or specialty names which, and status says whether staff verified it. imported_at, self_declared_at and issued_by_shop_at say where a card came from: a prior system's file, the diver's own word on a public form, or this shop's own instructor. A row with deleted_at set is off the diver's record: deletion_kind staff means a staffer deleted it, system that DiveDay set it aside for other evidence.",
  "certification_junior_reviews.csv":
    "Staff sightings of junior or full card status, including corrections.",
  "trips.csv":
    "Every trip ever scheduled, including canceled ones, with predicted conditions; its sites are in trip_dives.csv.",
  "recovery_activities.csv":
    "Complimentary classroom arrangements, never trip or course completion.",
  "recovery_activity_offers.csv": "Prepared offers only; no delivery or acceptance implied.",
  "recovery_activity_participants.csv":
    "Classroom place allocation; canceled activities have no active places.",
  "recovery_activity_events.csv":
    "Immutable classroom recovery transitions; no payment or training evidence.",
  "disruption_recovery_events.csv":
    "Staff recovery follow-up for canceled departures, oldest first. Original and replacement booking ids link to bookings.csv. Outcomes record follow-up only, independently of notification delivery, refunds, or boarding readiness. Corrections append; actor ids resolve through people.csv.",
  "trip_change_events.csv":
    "The public-safe change ledger for departures: what meeting point or conditions snapshot changed, the before and after values, broad source, and timestamp. No readiness, waiver, contact, or capability state is included.",
  "trip_stage_events.csv":
    "Where each departure was, in the crew's own word, with the time they said it and who said it. Five stages, appended and never edited, oldest first; the newest row is what the shop's website and each diver's link showed. not_counted, on a home row only, is how many people the last after-dive count had not accounted for when the crew said Home anyway. No position of any kind is recorded.",
  "safety_drills.csv":
    "The drill log: each safety drill the shop held (emergency oxygen, missing diver, person overboard, fire), the date, a note, and who logged it. A deleted drill carries its deleted_at and who deleted it (deleted_by_person_id).",
  "safety_drill_participants.csv":
    "Who took part in each drill in safety_drills.csv, one row per person.",
  "trip_series.csv":
    "Recurring-trip cadences; every materialized instance is its own row in trips.csv carrying series_id. A blank ends_on means the trip simply keeps repeating.",
  "trip_series_crew.csv":
    "Each recurring trip's standing crew: who sails with every new date as it opens, and the job each does. A run with no rows here has no standing crew.",
  "trip_series_skips.csv":
    "Dates removed from a recurring trip. One row per date staff deleted outright, so it is never put back on the board.",
  "trip_schedule_days.csv":
    "The meeting windows for each trip day; multi-day courses can have different times on each day.",
  "trip_dives.csv": "The ordered dives within each trip, with their sites.",
  "trip_requirements.csv":
    "Each trip's own boarding gates: waiver, minimum level, specialties, nitrox, payment. minimum_certification_is_default is true when the level is the Open Water every new departure starts with and nobody has changed it since; a marked training dive may then lower it where the site sets a level. Not the whole gate — the effective requirement also composes in each visited dive site's gate (stricter minimum level wins, specialties union, nitrox if either says so); apply that composition in any system enforcing boarding from this export.",
  "trip_assignments.csv":
    "Which staff crewed each trip. cover_asked_at is when that person said they can't make it; they stay on the crew until the shop swaps them.",
  "staff_shifts.csv":
    "Dated staff availability windows; trip assignments remain the authoritative crew list.",
  "crew_availability_blocks.csv":
    "Days each crew member told the shop they were away. Informs, never gates: it refuses that person's own request for a departure it covers and warns on an assignment that overlaps it, and it never removed anybody from a boat.",
  "crew_away_acknowledgements.csv":
    "Each time a staffer said a crew member who was away was working a departure anyway, and when it was taken back: deleted_at with no cleared_by is the person coming off the crew or the departure's dates moving. Informs, never gates.",
  "crew_assignment_requests.csv":
    "Which crew member asked to work which departure, and what the shop answered. An approval is a decision, not an assignment; trip_assignments.csv remains the authoritative crew list.",
  "staff_credentials.csv":
    "Staff-owned ratings, insurance, and safety credentials, including their review status, and renewal dates.",
  "staff_credential_history.csv":
    "Recorded credential states and their recording times. A baseline marks where history begins; it does not establish earlier evidence.",
  "bookings.csv":
    "Every booking with its trip, diver, and payment state. wants_nitrox is a request, never a fill authorization — honor it only against a verified Nitrox card, checked at fill time. status no_show is a released seat: with turned_away_at set, the desk saw the diver and turned them away, for the reason in turned_away_reason (medical, waiver, card, age, identity, or payment — the category only, never the answers or card details; blank after the diver's erasure); with turned_away_at blank, the diver did not arrive. A removed seat with turned_away_at set was turned away, then removed: the diver did not cancel it.",
  "trip_help_requests.csv":
    "One non-medical day-of help request per booking, with its visible hand-off status and timestamps. The request is retained with the trip history; resolved staff identity is included when available.",
  "interests.csv":
    "Everyone who wanted a seat, one row each, with a scope: departure (a wait-list entry or an offer for one trip, with party_size and offered_at), date (a day that was not on the board, with the contact the person left), anytime (the last-minute list, with the dates they are around). asked_by says whether the diver asked or the shop reached out; parent_interest_id names the row an offer was copied from. A lead never consumed a seat and never appears on a manifest. A date interest's person_id is filled in only where its address exactly matched a diver the shop already had at the time; otherwise it stays an unlinked name, email and phone, and was never back-filled.",
  "date_request_offer_bookings.csv":
    "Each explicitly linked booking seat and the exact anonymous date-request departure offer it answers. One row represents one seat; canceled, no-show, and moved bookings remain in history, while only a live booking still on that offered departure reduces the offer's remaining party count.",
  "trip_last_minute_promos.csv":
    "Discount blasts sent on under-capacity trips: the discount percent, the code, when it expires, how many redemptions it allows, and how many divers it went to; who it went to is in interests.csv, the departure rows with that promo_id. Stripe coupon/promotion-code ids are excluded — provider linkage, useless outside this Stripe account.",
  "booking_payment_events.csv":
    "Every recorded change to a booking's payment state, oldest first — what it moved to, what it moved from, the amount, and currency at that moment, and which operation caused it (a checkout settling, a staff mark, a refund). source_kind, with checkout_id or order_id, names the payment the change was about, and source_held_cents says what that payment alone still holds for the seat. bookings.csv carries only where each booking's money stands *now*, and a refund overwrites that in place, so this is the file that says how it got there. It records transitions, not writes: a webhook redelivered twice appends nothing the second time, and a refused write appends nothing at all — so a row here always means the state genuinely changed. Read operation for what caused a row. recorded_by_person_id is the staffer who marked the hand-taken money, and it stays on a later card settlement of a seat that still holds that money; blank means no staffer was recorded.",
  "booking_checkouts.csv":
    "Every checkout attempt this shop started, settled or not: a seat's fare (purpose fare) or a post-trip tip (purpose tip, also listed in tips.csv) — the amount asked, the discount applied and where it came from, and how the attempt ended (completed, expired, or a bank payment that failed after the fact). bookings.csv and orders.csv say what the shop was *paid*; this file is what it *asked for*, including the asks nobody finished. Read it that way: only a row with a completed_at is money, and an abandoned row is a diver who got as far as the payment page. The Stripe account id is excluded (provider linkage, useless outside this Stripe account) and so is the checkout link, which stopped working when the session expired.",
  "booking_checkout_bookings.csv":
    "Which seats each checkout was paying for, one row per seat, with the rental gear charged on that seat and how much of it was refunded to that seat (refunded_to_seat_cents). A checkout covers a whole party, so a single attempt in booking_checkouts.csv can carry several rows here — and the per-seat gear figure lives nowhere else, since the checkout total has it already folded in. A tip's row (purpose tip in booking_checkouts.csv) links the one booking it was left on and carries no trip or gear figure: it pays for no seat.",
  "executed_dives.csv":
    "What each dive actually recorded after the boat left: site, times, depth, observed conditions, and fields explicitly not recorded.",
  "trip_conservation.csv":
    "Measured conservation actions recorded by the shop for each departure, including corrections and soft-deleted records.",
  "trip_sightings.csv":
    "What the crew tapped after each dive: one row per species per site per departure, with how many they counted, who recorded it and when. Read it as a record of a moment, never as a claim about a place — dive_site_creatures.csv is the shop's standing field guide for a site, and this is people saying they saw a thing on one day. It is what the shop's own trip pages summarize as \"seen here this month\"; a deleted_at row was a mis-tap the crew took back and should not be counted.",
  "booking_arrival_events.csv":
    "The counter's own ledger: every time a diver was checked in at the desk, and every time that was taken back. Read it append-only, the newest row per booking wins, and a 'cleared' row means the seat went back on the arrival queue. Arriving is not boarding — who was on the boat is roll_call_events.csv, and nothing in this file says anybody was. A row whose source is 'offline' was recorded on a device with no signal and applied when it reached DiveDay; its occurred_at is when somebody tapped it, which can be hours before the row was written.",
  "roll_call_events.csv":
    "Every original head-count statement, with its recorder, note, and audit time. status and statement_status preserve what that recorder said; effective_status is the separate risk projection. capture_context retains supplied device time, selected day and the original undo target; occurred_at is the first stored instant and may cap a future clock. observed_evidence_ids names the evidence seen at the tap. Compatible concurrent statements merge; opposing unobserved statements keep evidence_conflict open until an explicit reconciliation names them. A normal cleared statement retracts only retracts_event_id. meeting_day -1 means the original meeting day is unknown. Device clocks, transport delay, and CSV row order do not establish causal supersession. Never count statement rows as people.",
  "roll_call_crew_events.csv":
    "The crew half of the same evidence ledger, keyed by crew person rather than booking. Original status, recorder, and note remain separate from the effective risk status. Conflicting evidence keeps the checkpoint open, including at the dock. Causal basis, explicit reconciliation, exact-target retractions, and unknown meeting days have the same meaning as roll_call_events.csv. Live departure marks may carry the credential facts observed at the original tap; a later projection never changes that original statement or its evidence.",
  "buddy_teams.csv":
    'Buddy teams staff recorded on each departure — one row per member, all members of a team sharing a pair_id, with who made the call and when. A team has two or more members, and member_kind says whether a row is a seated diver (booking_id set, person_id is the diver) or a crew member (crew_person_id set, person_id is that crew member and booking_id is empty): a divemaster leading a group holds no booking, and one crew member may lead several teams on one departure, so crew ids repeat across pair_ids by design. A diver appears at most once per departure. Teams are display and attention state on the roll call ("someone is back aboard and someone is not"), never a gate: they play no part in readiness, boarding, or the head count in roll_call_events.csv. Dissolving a team deletes its rows, so this file holds the teams standing at export time — the history of how they got that way is DiveDay\'s own operational record and is not exported.',
  "waiver_templates.csv":
    "Every waiver template version, full text included — signed records reference these.",
  "waiver_materiality_decisions.csv":
    "The accountable staff assertion for each published waiver version: whether the edit changed the bargain, who chose, and when. This is audit history, not an inferred diff.",
  "waiver_records.csv":
    "Issued and signed waiver evidence; the signed text is the referenced template version and template_generation records the material terms generation the signer accepted. Only status 'completed' satisfies the waiver gate, and only while current (within a year of signing, against the shop's current release). 'medical_review' means a physician's sign-off is still outstanding — that diver is blocked from boarding, not merely flagged, even though the signature fields are filled in. signature_method 'imported' means the record was trusted from a prior shop's own acceptance during a contact import, never reviewed by this shop — imported_from_label and the import_source_*_url columns carry that record's provenance; only 'imported' rows ever populate them. integrity_hash and integrity_version carry the independent signed-metadata audit seal when present; unsealed legacy rows remain explicitly identifiable. Version 3 means the release was refiled under another diver record by a merge: moved_from_person_id, moved_at and moved_by_person_id say from where, when and by whom, and are inside the seal. Those three columns on an unsealed row mean an unsigned link followed a split seat to its new diver.",
  "waiver_seal_acknowledgements.csv":
    "A manager's record that they looked into a signed release whose seal reads broken: who, when, and what they found. It does not repair the release; the diver stays held until they sign again.",
  "course_forms.csv":
    "The shop's own course forms — the extra forms a course asks each student to sign beside the release. One row per form, with its current title; a deleted form carries its deleted_at stamp and its signed records stay in course_form_records.csv.",
  "course_form_versions.csv":
    "Every version of every course form's words, full text included. A saved edit is a new version, never an edit in place, so each signed record's form_version names text that is here.",
  "course_form_requirements.csv":
    "Which forms each course asks its students to sign, in the order they meet them (position). max_age_years, when set, means the form is asked only of students that age or younger on the session's first day. A row with deleted_at set is a form the course stopped asking for.",
  "course_form_records.csv":
    "Each course form a student signed, one row per booking and form version: the title, version, and full text exactly as signed, the typed name, how it was signed ('typed_consent' online on the student's own link, 'in_person_attested' recorded from paper by the staffer in recorded_by_person_id), and a minor's guardian co-signature. A form counts for the booking it was signed on and only at the course's current version. anonymized_at means the student was erased and the names are blank by decision. integrity_hash and integrity_version are the record's seal over its signed evidence (version 2 is the record after erasure, sealed over what survives it); integrity_check is that seal checked when this file was made: valid, invalid (the record changed after it was sealed) or unsealed.",
  "rental_fit.csv": "Each diver's rental kit and sizes.",
  "gear_items.csv":
    "The shop's own rental fleet, one row per physical unit — the shop's tag, kind, size, serial number, and whether it is in service or pulled for service, and for the boat's safety kit (O2 kit, AED, first-aid kit, flares) the boat it lives aboard in aboard_boat_id; for a regulator, nitrox_designated says whether the shop keeps it for enriched air, and for a wetsuit, thickness_mm is its thickness in whole millimeters (empty is not said). Status is the shop's own operational call, never a certification of anything. A deleted unit is here too, carrying its deleted_at stamp: the row and its history stay, so this file is the whole fleet the shop has ever tagged.",
  "gear_service_events.csv":
    "Each unit's care history, oldest first: manufacturer services, tank hydrostatic tests, and visual inspections, O2-clean renewals, an AED's pads and battery, the printed expiry of flares and first-aid kits, and dated condition notes, each with the deadline staff set for that clock. The newest event of a kind is that clock's current state. This is the shop's own maintenance record — proof of care for a unit, not a work order.",
  "gear_reservations.csv":
    "Which unit was assigned to a booking or directly to a counter-rental holder, and for what dates, with the handover and return stamps. A reservation is fulfillment, never money: the rental charge lives in order_line_items.csv and booking_checkout_bookings.csv. A row with neither returned_at nor released_at is a hold still standing. released_at is a hold let go before the unit ever left, kept as the record that it was held, with who let it go (empty when the system did, as a canceled booking does). fill_o2_percent is the gas a staffer recorded in a counter-rented tank, as oxygen percent: 21 is air, above 21 is EANx (only for a person with a confirmed nitrox card); blank means nobody recorded it. fill_recorded_at and fill_recorded_by_person_id say when and by whom it was recorded or last corrected; it is never an analyzer reading.",
  "customer_gear_items.csv":
    "A diver's own gear the shop has on file — kind, make and model, serial number, the staff note about it, and when it is next due for service. Never the shop's rental fleet, which is gear_items.csv, and never a rental fit: this is kit the diver owns and brings in for work. A cylinder has two dates, inspection_due_on (its visual inspection) and hydro_due_on, and never a service_due_on; every other kind has service_due_on only. A passed check in work_order_care.csv sets the matching date from the day the work was performed; otherwise the date is what staff typed. A deleted piece is here too, carrying its deleted_at stamp.",
  "inbound_messages.csv":
    "Every message a diver sent the shop, by email, text, or WhatsApp: the channel, the address it came from, the subject, and the words as written, how many attachments came with it (the bytes stay with the provider), the booking it was about when the diver said so, the keyword it turned out to be (cancel, move, confirm, or late) and when it arrived and was answered. A message from an address nobody has on file has a blank person_id. The sender_authenticated and spam_flagged columns are the channel's own verdict; the assist_* columns are what Claude read in it, where the shop uses assists, and assist_translation is the diver's words in another language. A row with deleted_at is one the shop took off its inbox.",
  "staff_replies.csv":
    "Every reply the shop sent a diver from their record, in the words that went out: the channel, the address, the language, who sent it (a blank sent_by_person_id means DiveDay answered for the shop, as a keyword confirmation does) and whether the provider accepted it, with the error when it did not. inbound_message_id names the message it answers, and is blank for a reply started cold or once that message is gone.",
  "interest_replies.csv":
    "Every reply the shop sent to a date request, which names no diver record: the channel, the address, the words, who sent it and whether the provider accepted it. interest_id is the request in interests.csv. The address and words are blank once the requester has been erased.",
  "departure_notes.csv":
    "Every note the crew sent to everyone on a departure (the parking, the meeting point), in the words that went out and who sent it, with how many seats it was addressed to and how many a provider accepted.",
  "lost_items.csv":
    'The found-items shelf: what the crew found aboard ("blue mask, seat 4"), the departure, the seat, and diver when the crew knew whose it was, whether it is still open, returned, or let go, and when and how the owner was told. The shop clears these 90 days after they go home, so this file holds only what is still on the shelf.',
  "work_orders.csv":
    "Every service ticket, one row per drop-off, with the shop's own ticket number (number, from 1, never reused): what the customer reported, the day the shop promised it, where the ticket got to, the technician it was handed to, the bench notes (staff-only words, never shown to a customer) and the work performed (the words the customer is told), with the received, ready, and picked-up stamps. Exactly one of person_id and gear_item_id is set — a customer's ticket or a bench ticket on the shop's own unit. outcome is how the job ended once the technician said so (done, declined, unserviceable, or condemned), with their note and who recorded it; the checks behind a done job are in work_order_care.csv. unit_prior_status and unit_prior_service_note are what a shop unit was before the ticket took it off the wall. A ticket is not a charge: the total is parts and labor in work_order_lines.csv, and money taken lives in orders.csv. A deleted ticket is here too with who deleted it.",
  "work_order_items.csv":
    "Which of a customer's pieces each ticket covered — one row per piece per ticket. A ticket on the shop's own unit has no rows here; its unit is named on the ticket itself.",
  "work_order_lines.csv":
    "The parts fitted and the bench time on each ticket, in this shop's currency's minor unit. quantity_hundredths is a quantity times 100, so 150 is one and a half (hours, or units of a part), and the line's total is that times unit_amount_cents divided by 100. A zero amount is a real line at no charge — a warranty part. A deleted line keeps its deleted_at stamp and is not in the ticket's total.",
  "work_order_care.csv":
    "The Work done record: one row per check a technician performed on a ticket — which care (the same codes as gear_service_events.csv, with note meaning other work and no clock), on which customer piece (empty on a shop unit's ticket), whether it passed, the day it was performed, and the next due date and dive interval they confirmed. Only a passed check ever moved a clock; a failed one is kept as the record of the failure.",
  "work_order_events.csv":
    "Each ticket's own history, oldest first, in the order things actually happened: the row that opened it, every status move with where it came from and went to, and every hand-over to a technician, each with the staff member who did it. This is what 'who had it, and for how long' is read out of.",
  "pre_departure_checklist_items.csv":
    "The shop's own pre-departure safety line, in the shop's own reading order (sort_order). DiveDay writes only the oxygen line a new shop starts with, and the shop may change it. A deleted item is here too, carrying its deleted_at stamp; its history in pre_departure_check_events.csv stays readable regardless.",
  "pre_departure_check_events.csv":
    "Append-only history of every tap against a checklist item, oldest first: status 'checked' or 'cleared' (an explicit undo of a mis-tap), who recorded it and when, and whether it was recorded live or synced from an offline device. The newest event per item is that item's current answer for the departure. Informs only — nothing here ever gated a departure from sailing.",
  "roll_call_deck_counts.csv":
    "Every head count a crew typed in from the deck at a roll-call checkpoint, crew included, oldest first, with who entered it and when. The newest row per departure and checkpoint is the count the manifest compared with the people marked aboard. Informs only: a count never closed, opened or gated a checkpoint.",
  "dive_participation_notes.csv":
    "Every note a crew made about whether one diver went in on one dive, oldest first: participation 'dived', 'sat_out' or 'unknown' (a note taken back), with who said it and when. The newest row per booking and dive is the note; no row means unknown, never 'did not dive'. Informs only: never inferred from roll call, and never read by the head count, readiness, a medical hold, or fly-safe.",
  "boat_snags.csv":
    "Problems a crew wrote against a checklist line on one boat (a snag), oldest first, each carried to that boat's next departures until somebody marked it fixed. still_there_* is the newest crew who looked and found it still there; fixed_* closes it for good. Informs only: an open snag never stopped a departure.",
  "course_elearning_codes.csv":
    "The eLearning codes the shop pasted in for each course, and the enrollment each was handed to, with when and by whom (blank when the confirmation did it); deleted_at is set on an unused code the shop removed. The shop's own ledger of what it bought from its agency: a handed-out code is never evidence the student finished the theory.",
  "departure_boat_safety_snapshots.csv":
    "The boat's papers and kit as they stood at each departure's roll call, one row per departure, for the departure log: papers is the certificate limits and paper dates verbatim (JSON), notices the codes DiveDay raised about them on the departure's own day (judged_on, JSON). departure_starts_at is the saved scheduled departure instant; an unsailed reschedule can rebind it. Known-unsailed records may refresh on a departure count or hull change. A kept sailed record or one with unknown departure-time provenance is never rewritten. Informs only: nothing here ever stopped a departure.",
  "prior_gear_assignments.csv":
    "Past gear rentals carried in from the shop's previous system by the gear-history import, one row per unit and diver. status_label, source_reference and note are that system's own words, kept verbatim. Never a DiveDay reservation: nothing here ever held a unit or changed what was free.",
  "prior_visits.csv":
    "Visit history carried in from the shop's previous system when its divers were imported — one row per booking that system held, never a DiveDay trip. status_label and amount_label are that system's own words and figures, kept verbatim and never normalized: a row can say canceled or no-show, so these are booking records, not evidence of a dive. amount_label is display text with no currency column and was never summed into any DiveDay total. Nothing here was ever read by boarding, capacity, or reporting.",
  "trip_credit_entries.csv":
    "Promotional trip credit grants, fare redemptions, and restorations. Amounts are native-currency value, not cash collected or refunded. Identity merges can repoint the beneficiary; economic entries remain unchanged.",
  "course_session_progress.csv":
    "Which sessions of a course each student has been ticked through, one row per student and outline step, with who ticked it and when. The shop's own word: never agency evidence, and nothing in admission, readiness, boarding, or Certify reads it.",
  "computer_import_batches.csv":
    "Confirmed personal computer imports: idempotency keys, selection hashes, and result counts. No raw source files are retained.",
  "computer_dives.csv":
    "Personal computer recordings, normalized source data and provenance, staff annotations, and reversible deletion stamps. These records never feed operational safety or recency calculations.",
  "computer_dive_profiles.csv":
    "Bounded profile samples for each personal computer recording: elapsed seconds, depth in meters, and temperature in Celsius when present. An absent profile is unknown.",
  "imported_payment_history.csv":
    "Unverified payment, refund, and receipt source history carried from a previous system. These rows are not DiveDay orders, booking payments, live Stripe charges, or reusable payment credentials. amount_cents and currency exist only where the source amount was clearly parsed; a matching-currency payment/refund can be included in a clearly labeled report aggregate, but every row remains source evidence that staff must review. receipt_document_url points to a re-stored document when one was available.",
  "internal_notes.csv":
    "The shop's own private notes about its divers and their bookings — what the front desk wrote down so the next person on the counter would know. Never shown to a diver, and never part of any gate: a note is context, not evidence, so nothing in readiness, boarding, or medical clearance has ever read one. A row with deleted_at set is a note a staffer deleted, and deleted_by_person_id says who. They are here because they are the shop's own words about its own customers, and a shop that leaves without them arrives somewhere else having forgotten everything it knew.",
  "incident_reports.csv":
    "The shop's own incident reports: one row per incident on a departure, in the shop's words. when, where, what happened, its kind (injury, which includes illness; near_miss; equipment; missing_diver; fatality; other) and severity (minor, moderate, or serious: the crew's own judgment, not a clinical scale; both empty on reports filed before 2026-10-14), first aid, oxygen (and for how many minutes), whether emergency services were called, who took the person over and when, and follow-up notes. An empty yes/no means nobody answered it, never no. status 'draft' is unfinished; 'filed' is final and changed afterwards only by an erasure redacting a diver's name. missing_alert_raised_at is when a crew member raised the missing-diver alert from the roll call, before the report was written, and missing_alert_sent_at when the owners' alert had reached every owner (empty: it had not), and missing_alert_reached_person_ids and missing_alert_reached_names the owners it did reach, separated by semicolons; missing_found_at is when the missing person was marked found, and missing_all_clear_sent_at when the all-clear reached every owner the alert had reached (empty: it did not, or none was due), and missing_all_clear_sent_person_ids and missing_all_clear_sent_names the owners it did reach. Personal and medical data: keep this file where the waivers are kept.",
  "incident_report_people.csv":
    "Who each incident report names, and how (affected, witness, or responder): a diver by their booking, a staffer by their person record, or anyone else by the name staff typed. A diver erased since reads under the erased name.",
  "incident_report_addenda.csv":
    "What was added to a filed incident report afterwards, oldest first, with who wrote it and when. A filed report is never edited; this is how it grows.",
  "activity_events.csv":
    "The staff activity trail: who did what, to which trip or booking or about which diver, and when. Append-only and never edited, so reading it in order reconstructs how a departure got to the state the other files describe. Each row names the kind of event in `code` and the names its sentence uses in `params`; the words themselves are DiveDay's and are written fresh in whichever language the reader has chosen, so they are not carried here. The crew's same-day catch-up lines are not part of the trail and are not here.",
  "notification_deliveries.csv":
    'Whether each diver actually got each message the shop sent them — booking confirmation, waiver request, trip reminder, conditions hold, recap — with what the email or SMS provider said came of it and, when something went wrong, why. channel is email, sms, or whatsapp. A booking confirmation, a trip reminder and a recap keep one row per booking and channel, and a resend overwrites it; every other kind, a waiver request included, adds a row per attempt, so the newest attempted_at is the latest outcome. superseded_at marks a reminder for a date the departure has since moved from, and the reminder for the new date is a row of its own. It is here because "did this diver ever get their waiver request" is a question a shop has to be able to answer about its own past, sometimes years later, and no other file in this bundle can. The retry queue and rate-limit state behind it are not included — those are plumbing.',
  "whatsapp_delivered_usage.csv":
    "WhatsApp deliveries observed by the verified webhook, grouped by the sending account for billing reconciliation. No recipients, message bodies or raw provider message IDs are retained. Classification comes from Meta; missing rates, recipient markets, and invoice payers remain unknown. This is observed usage, not an invoice.",
  "orders.csv":
    "Shop-issued orders with their Stripe invoice references — reconcilable against the shop's own Stripe account, which stays the shop's. collection says how the money was taken: stripe_invoice, cash, and card_machine for a payment taken at the counter, which has no Stripe reference, or room_charge for one billed to a resort guest's room, with room_number and room_hotel naming it. source is staff for an order someone on the staff raised and public for one a diver bought on the shop's own pages; a public order names the diver as its creator, because nobody on the staff raised it.",
  "order_line_items.csv": "The lines on each order (trip fees, courses, rentals, nitrox, retail).",
  "work_order_bills.csv":
    "Which order billed which service ticket, one row per bill. A ticket whose bill was voided can be billed again, so a ticket may have more than one row; the newest is its bill. The money itself is in orders.csv and order_line_items.csv.",
  "customer_gear_reminder_settings.csv":
    "A customer piece whose service reminders were switched. A filled reminders_off_at means the customer asked not to be reminded about that piece; an empty one means reminders were turned back on. A piece with no row here gets reminders.",
  "tips.csv":
    "Crew tips a diver started from their post-trip recap page, with their Stripe references — reconcilable against the shop's own Stripe account, which stays the shop's. Only status 'completed' is real revenue; pending and expired rows are unfinished attempts. The same tips are rows of booking_checkouts.csv whose purpose is tip.",
  "dive_sites.csv":
    "The shop's dive-site library, archived sites included. Image links stay readable while the DiveDay account is active. This is one of the files DiveDay can read back: Settings \u2192 Restore dive sites takes this file and puts the library back, matching each site by id and then by name. Choose dive_site_creatures.csv beside it to restore the field guides too.",
  "dive_site_creatures.csv":
    "Which species each dive site's field guide shows, in order. catalog_slug is the record; the name, category, description, and tip are DiveDay's own words, rendered here in your shop's default language. DiveDay can read this file back alongside dive_sites.csv in the same import: each site in that file gets this guide back, and a species DiveDay no longer lists is left out and counted.",
  "recap_photos.csv":
    "Photos divers attached to their post-trip recap pages, by booking and trip. Image links stay readable while the DiveDay account is active.",
  "trip_recap_photos.csv":
    "Staff-only close-out photos by departure, including the staff member who uploaded each one. They were never automatically shared with divers; sharing needs its own audience decision.",
  "trip_reviews.csv":
    "Ratings and words from divers who provably dived — each row was written through that booking's own post-trip recap link, so there are no unverified reviews here. Only is_published rows were shown publicly and only those were counted in the shop's displayed average; a review carrying a comment stayed unpublished until staff released it, while a bare rating published on arrival. One row per booking: a diver revising their review updated it in place.",
  "recap_pulses.csv":
    "The private word a diver sent this shop about their day, from the recap link, in the five categories the form offers (gear, briefing, boat, timing, other) plus optional words of their own. Never published anywhere and never shown to another diver — this is the feedback the shop reads on its Reviews page and acts on, which is why a shop handed its own data back gets it. categories is a JSON array of codes rather than words, for the reason observed_species_slug is a slug: the words are DiveDay's copy in the reader's language and a CSV has no reader to resolve them for. addressed_at and addressed_by_person_id are the shop's own record of having dealt with it; a row with deleted_at is one the diver took back, kept because the shop may have already read and acted on it. Not to be confused with the line a diver writes on their own postcard, which never leaves their browser and is in no file here.",
  "review_moderation_events.csv":
    "Every time staff published or hid a review, and for a hide, the reason they stated. A review can appear more than once: a shop that hid one and later put it back has both rows. reason is a code (abusive, names_a_person, wrong_subject, spam, other) and reason_note carries the shop's own words, which 'other' requires. Kept because it is the shop's own record of decisions it made about its public page — and because DiveDay used it to decide whether to publish the shop's average as a machine-readable rating.",
  "dive_packages.csv":
    "The prepaid dive packages this shop sells, as configured: how many dives each one buys, its price, whether it covers every departure or fun dives only, and its inclusive end date (blank means it never lapses). A package with a deleted_at is one the shop stopped selling — the dives already bought against it are still in dive_package_entitlements.csv and still good.",
  "dive_package_entitlements.csv":
    'One row per dive a diver bought. A row with a booking_id and consumed_at was spent on that seat. A row with no booking_id is still owed only while expires_at is blank or ahead and the order named in order_id is paid or partly_refunded in orders.csv; a card dispute the shop lost ends it too, and disputes are in Stripe, not in this bundle. That is how to answer "what does this shop still owe its divers": the money was taken at purchase, on that order. expires_at was fixed when the dive was bought and is the moment it stops being usable, midnight in the shop\'s time zone after its last good day; blank means it never lapses.',
  "shop_promo_codes.csv":
    "Shop-wide discount codes as configured, with their validity window, scope, and redemption cap. status 'active' was live; 'disabled' was switched off by staff and 'failed' never minted at Stripe at all. A redemption is a completed row of booking_checkouts.csv that names the code (promo_code_id).",
  "courses.csv": "The course catalog with public-page content, hidden courses included.",
  "shop_text_translations.csv":
    "The shop's own Spanish for its trip descriptions, course summaries and dive-site briefings, as staff saved it. subject_kind says which file subject_id points into (trips.csv, courses.csv or dive_sites.csv) and field which column it translates. A row whose original has changed since it was saved is not shown to divers until staff save it again; an empty text is a translation the shop cleared.",
} as const;

/** "1999-07-22" in the shop's own timezone — the date a human would say it is. */
export function exportDateStamp(now: Date, timezone: string): string {
  return cachedFormatter("dt", Intl.DateTimeFormat, "en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: timezone,
  }).format(now);
}

export function exportFileName(shopSlug: string, now: Date, timezone: string): string {
  return `diveday-export-${shopSlug}-${exportDateStamp(now, timezone)}.zip`;
}

/**
 * `<first 8 hex chars of the person id>` — enough to make two divers exported
 * from the same shop on the same day land in two different files, without
 * putting a diver's full id (or their name, which a filename survives outside
 * any access control DiveDay enforces) into a downloaded file's name.
 */
function personFileFragment(personId: string): string {
  return personId.replace(/-/g, "").slice(0, 8);
}

export function diverExportFileName(
  shopSlug: string,
  personId: string,
  now: Date,
  timezone: string,
): string {
  return `diveday-diver-export-${shopSlug}-${personFileFragment(personId)}-${exportDateStamp(now, timezone)}.zip`;
}

/**
 * Record families deliberately absent from the bundle, stated in the README —
 * an export that is quiet about its gaps is how migrations lose data.
 */
const NOT_INCLUDED = [
  "Offline manifest snapshots (device-side copies of the live records exported here).",
  "Offline review refusal IDs, which prevent delayed requests from writing in DiveDay and are not portable shop records.",
  "Notification retry queues, per-attempt logs, and provider rate-limit state — plumbing behind notification_deliveries.csv, which carries the outcome that actually happened.",
  "DiveDay's per-shop platform-backup scheduling checkpoint — it stores attempt and success times for the cron, not portable shop data.",
  "Stripe account linkage — the Stripe account itself already belongs to the shop, and an account id means nothing anywhere else.",
  "The buddy-team pairing trail — an in-product record of how teams were formed; the teams that stood are in buddy_teams.csv.",
  "Weather-cancellation cascade state (who had been messaged, who had been rebooked) — the cancellation itself is on the trip in trips.csv.",
  "Per-device push-notification credentials, which cannot be transferred between systems and are a credential besides.",
  "Internal reconciliation ledgers DiveDay keeps about its own work: payment-operation intents, the Stripe webhook-delivery ledger, media-deletion attempts, and the outstanding data-deletion requests an erasure still owes at Stripe. Each is a pointer into DiveDay's own infrastructure plus the state of work being done there — the last one is deliberate rather than incidental, because an obligation carried into a system that cannot discharge it would read as done.",
  "DiveDay's shared dive-site catalog templates (the shop's own copies export in dive_sites.csv).",
  "A pasted image URL a CSV references that was never stored through DiveDay (an external link, or a bundled template asset) — only files DiveDay's own storage actually holds can be bundled as bytes.",
  "Login accounts, password hashes, email-verification/password-reset tokens, and staff calendar-subscription links — credentials are never exported.",
  "The reading language DiveDay observed for a diver from their own booking or waiver link — something we inferred about them, not a record you entered, and not one a CSV could vouch for on the way back in. Every diver's language is re-learned the first time they use one of their own links again; until then their mail follows your shop's language, exactly as it did before.",
];

export type ExportBundleInput = {
  shopName: string;
  shopSlug: string;
  timezone: string;
  tables: ExportTable[];
  /** Every DiveDay-stored image or import-document URL referenced in `tables`, deduped. */
  photoUrls: string[];
  /**
   * Every diver whose release carries medical answers that `waiver_records.csv`
   * hands out, so the download can put a read on each one's trail.
   */
  medicalAnswerPersonIds: string[];
};

/** {@link ExportBundleInput}'s per-diver twin — see `buildDiverExportBundle`. */
export type DiverExportBundleInput = {
  shopName: string;
  shopSlug: string;
  timezone: string;
  diverName: string;
  tables: ExportTable[];
  photoUrls: string[];
};

/** Assemble the bundle: one CSV per table plus a README.txt manifest. */
export function buildExportBundle(input: ExportBundleInput, now: Date): ExportFile[] {
  const files = input.tables.map((table) => ({
    name: table.file,
    content: buildCsv(table.header, table.rows),
  }));

  const readme = [
    `DiveDay full-shop export`,
    `Shop: ${input.shopName} (${input.shopSlug})`,
    `Exported at: ${now.toISOString()} (dates below are in ${input.timezone})`,
    ``,
    `Every file is UTF-8 CSV (RFC 4180). Timestamps are ISO 8601 in UTC.`,
    `Money columns are minor units (cents). Rows with a deleted_at value are`,
    `soft-archived history — kept so nothing is lost in a migration.`,
    `Text that would open as a spreadsheet formula (leading =, @, or a +/-`,
    `followed by anything beyond digits and phone punctuation) is prefixed`,
    `with an apostrophe so it always reads as text; strip it when importing`,
    `programmatically. Phone numbers like +1 305 555 0100 are never altered.`,
    ``,
    `Files:`,
    ...input.tables.map(
      (table) =>
        `- ${table.file} (${table.rows.length} ${table.rows.length === 1 ? "row" : "rows"}): ${table.note}`,
    ),
    ``,
    `Photos and imported documents: any image_url / *_url column above whose link is`,
    `DiveDay's own storage is listed in media-manifest.json. Check complete and each file's`,
    `status: missing entries are not copied. Included copies are under photos/, at the same`,
    `path as the URL — for example an image_url of`,
    `https://diveday-media.s3.us-east-1.amazonaws.com/recap/ab12-photo.jpg, when included, is at`,
    `photos/recap/ab12-photo.jpg in this bundle. That copy survives after this`,
    `account closes; the URL itself does not. A link the CSV carries that was`,
    `never stored through DiveDay (an external link, or a bundled template`,
    `asset) has no file here — see "Not included" below.`,
    `Private diver_photo_path values are bundle-relative paths, not public URLs.`,
    ``,
    `Not included in this bundle:`,
    ...NOT_INCLUDED.map((line) => `- ${line}`),
    ``,
    `Your data is yours. This export is available to every shop on every plan.`,
  ].join("\n");

  return [{ name: "README.txt", content: `${readme}\n` }, ...files];
}

/**
 * Every record family named in `loadDiverExportBundleInput` (src/db/export/index.ts)
 * that is deliberately absent from a diver's own bundle, and why — the same
 * discipline `NOT_INCLUDED` above holds the shop bundle to, so a diver reading
 * their own README can tell "not applicable" from "silently dropped". Each
 * withheld `subject` row in `src/db/schema/facts/` (`exportWhy`) that a
 * diver could ask for has a line here.
 */
const DIVER_NOT_INCLUDED = [
  "Weather-cancellation rebooking offers. The canceled seat itself is in bookings.csv.",
  "Internal staff notes about this diver. They were never shown to a diver and never gated anything; the shop's own words about its own customer stay the shop's.",
  "The staff activity trail. Its rows carry the names of whoever the line is about, and one line routinely names a different diver — safely removing just that risk needs the same name-matching sweep the erasure path uses, and is a follow-up rather than reinvented here.",
  "Payment checkout attempts (as opposed to their outcome, which is in booking_payment_events.csv). One checkout can cover an entire party sharing a single Stripe session, so its email and totals may not be this diver's alone.",
  "Everything the shop-wide export excludes for the same reasons stated there: notification retry queues and provider logs, Stripe account linkage, the buddy-pairing trail, weather-cancellation cascade state, push-notification credentials, DiveDay's own internal reconciliation ledgers, login accounts, and credentials, and the reading language DiveDay inferred for this diver rather than one they stated.",
];

/** Assemble one diver's record bundle: one CSV per table plus a README.txt. */
export function buildDiverExportBundle(input: DiverExportBundleInput, now: Date): ExportFile[] {
  const files = input.tables.map((table) => ({
    name: table.file,
    content: buildCsv(table.header, table.rows),
  }));

  const readme = [
    `DiveDay diver record export`,
    `Shop: ${input.shopName} (${input.shopSlug})`,
    `Diver: ${input.diverName}`,
    `Exported at: ${now.toISOString()} (dates below are in ${input.timezone})`,
    ``,
    `Every file is UTF-8 CSV (RFC 4180). Timestamps are ISO 8601 in UTC.`,
    `Money columns are minor units (cents). Rows with a deleted_at value are`,
    `soft-archived history — kept so nothing is lost.`,
    `Text that would open as a spreadsheet formula (leading =, @, or a +/-`,
    `followed by anything beyond digits and phone punctuation) is prefixed`,
    `with an apostrophe so it always reads as text; strip it when importing`,
    `programmatically. Phone numbers like +1 305 555 0100 are never altered.`,
    ``,
    `This is everything this shop holds about this one diver — not the`,
    `whole shop's records, and never another diver's name or details.`,
    ``,
    `Files:`,
    ...input.tables.map(
      (table) =>
        `- ${table.file} (${table.rows.length} ${table.rows.length === 1 ? "row" : "rows"}): ${table.note}`,
    ),
    ``,
    `Photos and imported documents: any image_url / *_url column above whose link is`,
    `DiveDay's own storage is listed in media-manifest.json. Check complete and each file's`,
    `status: missing entries are not copied. Included copies are under photos/, at the same`,
    `path as the URL. A link that was never stored through DiveDay (an external`,
    `link, or a bundled template asset) has no file here.`,
    `Private diver_photo_path values are bundle-relative paths, not public URLs.`,
    ``,
    `Not included in this bundle:`,
    ...DIVER_NOT_INCLUDED.map((line) => `- ${line}`),
  ].join("\n");

  return [{ name: "README.txt", content: `${readme}\n` }, ...files];
}

/** In-memory export ceilings, not a promise that whole-shop DB hydration is bounded. */
const EXPORT_RESOURCE_LIMITS = {
  photoConcurrency: 4,
  totalPhotoTimeoutMs: 30_000,
  photoBytes: 16 * 1024 * 1024,
  totalPhotoBytes: 64 * 1024 * 1024,
  archiveInputBytes: 128 * 1024 * 1024,
} as const;

type ExportResourceLimits = { [Key in keyof typeof EXPORT_RESOURCE_LIMITS]: number };

/** A bounded export cannot be assembled; callers must not advertise a complete download. */
export class ExportResourceLimitError extends Error {
  constructor() {
    super("export_resource_limit");
    this.name = "ExportResourceLimitError";
  }
}

/** Refuse oversized input before allocating encoded CSVs or synchronous compression buffers. */
export function zipExportBundle(
  files: ExportFile[],
  maxBytes: number = EXPORT_RESOURCE_LIMITS.archiveInputBytes,
): Uint8Array {
  let inputBytes = 0;
  for (const file of files) {
    inputBytes +=
      typeof file.content === "string"
        ? Buffer.byteLength(file.content, "utf8")
        : file.content.byteLength;
    if (inputBytes > maxBytes) throw new ExportResourceLimitError();
  }
  const entries: Record<string, Uint8Array> = {};
  for (const file of files) {
    entries[file.name] = typeof file.content === "string" ? strToU8(file.content) : file.content;
  }
  return zipSync(entries);
}

type ExportPhoto = { path: string; bytes: Uint8Array };

const PHOTO_FETCH_TIMEOUT_MS = 10_000;

/**
 * Turn a managed-blob URL into its in-bundle path: the same pathname the URL
 * already has, under `photos/`, so a reader can always find a CSV's
 * image_url at `photos${new URL(url).pathname}` without a lookup table.
 */
export function exportPhotoPath(url: string): string {
  return `photos${new URL(url).pathname}`;
}

type ExportMediaEntry =
  | { path: string; status: "included"; bytes: number; sha256: string }
  | {
      path: string;
      status: "missing";
      reason:
        | "http_error"
        | "fetch_failed"
        | "timed_out"
        | "storage_unconfigured"
        | "private_read_failed"
        | "resource_limit";
    };

type ExportMediaManifest = {
  version: 1;
  expected: number;
  included: number;
  complete: boolean;
  files: ExportMediaEntry[];
};
export type ExportMedia = { photos: ExportPhoto[]; manifest: ExportMediaManifest };

/** Preserve usable downloads without disguising missing managed source documents as a complete copy. */
export async function fetchExportPhotos(
  urls: readonly string[],
  fetchImpl: typeof fetch = fetch,
  env: Environment = liveEnvironment(),
  limits: ExportResourceLimits = EXPORT_RESOURCE_LIMITS,
): Promise<ExportMedia> {
  const unique = [...new Set(urls)].filter((url) => isManagedStorageUrl(url, env)).sort();
  if (Object.values(limits).some((value) => !Number.isSafeInteger(value) || value <= 0)) {
    throw new Error("export_resource_limits_invalid");
  }
  const { controller: deadline, cancel: cancelDeadline } = abortAfter(limits.totalPhotoTimeoutMs);
  let consumedBytes = 0;
  type Result = { photo?: ExportPhoto; entry: ExportMediaEntry };
  const results = new Array<Result>(unique.length);
  const fetchPhoto = async (url: string): Promise<Result> => {
    const path = exportPhotoPath(url);
    const { controller, cancel } = abortAfter(PHOTO_FETCH_TIMEOUT_MS);
    const abortAtDeadline = () => controller.abort();
    deadline.signal.addEventListener("abort", abortAtDeadline, { once: true });
    const missing = (reason: Extract<ExportMediaEntry, { status: "missing" }>["reason"]) => ({
      entry: { path, status: "missing" as const, reason },
    });
    const overran = { resourceLimit: false };
    let photoBytes = 0;
    // Bound the body before either public arrayBuffer() or signed S3's reader
    // can allocate it. Content-Length is advisory; count actual streamed bytes.
    const boundedFetch: typeof fetch = async (input, init) => {
      const response = await fetchImpl(input, {
        ...init,
        signal: controller.signal,
        redirect: "error",
      });
      if (!response.ok) {
        await response.body?.cancel();
        return response;
      }
      if (!response.body) return response;
      const reader = response.body.getReader();
      const body = new ReadableStream<Uint8Array>({
        async pull(stream) {
          try {
            const chunk = await reader.read();
            if (chunk.done) {
              stream.close();
              return;
            }
            if (
              photoBytes + chunk.value.byteLength > limits.photoBytes ||
              consumedBytes + chunk.value.byteLength > limits.totalPhotoBytes
            ) {
              overran.resourceLimit = true;
              controller.abort();
              await reader.cancel();
              stream.error(new Error("export_resource_limit"));
              return;
            }
            photoBytes += chunk.value.byteLength;
            consumedBytes += chunk.value.byteLength;
            stream.enqueue(chunk.value);
          } catch (error) {
            stream.error(error);
          }
        },
        cancel: (reason) => reader.cancel(reason),
      });
      return new Response(body, { status: response.status, headers: response.headers });
    };
    try {
      if (deadline.signal.aborted) return missing("timed_out");
      if (consumedBytes >= limits.totalPhotoBytes) return missing("resource_limit");
      const prefix = new URL(url).pathname.split("/")[1];
      let bytes: Uint8Array;
      if (
        prefix === "import-waivers" ||
        prefix === "import-receipts" ||
        prefix === "medical-clearances" ||
        prefix === "private-person-photos"
      ) {
        const config = mediaStorageConfigFromEnvironment(env);
        if (!config.success) return missing("storage_unconfigured");
        const read = await readS3Object(url, config.data, { prefix }, boundedFetch);
        if (!read.ok)
          return missing(
            overran.resourceLimit
              ? "resource_limit"
              : controller.signal.aborted
                ? "timed_out"
                : "private_read_failed",
          );
        bytes = new Uint8Array(read.bytes);
      } else {
        const response = await boundedFetch(url);
        if (!response.ok) return missing("http_error");
        bytes = new Uint8Array(await response.arrayBuffer());
      }
      return {
        photo: { path, bytes },
        entry: {
          path,
          status: "included",
          bytes: bytes.byteLength,
          sha256: createHash("sha256").update(bytes).digest("hex"),
        },
      };
    } catch {
      return missing(
        overran.resourceLimit
          ? "resource_limit"
          : controller.signal.aborted
            ? "timed_out"
            : "fetch_failed",
      );
    } finally {
      cancel();
      deadline.signal.removeEventListener("abort", abortAtDeadline);
    }
  };
  const photosToFetch = unique.entries();
  await Promise.all(
    Array.from({ length: Math.min(limits.photoConcurrency, unique.length) }, async () => {
      for (const [index, photo] of photosToFetch) {
        results[index] = await fetchPhoto(photo);
      }
    }),
  );
  cancelDeadline();
  const photos = results.flatMap((result) => (result.photo ? [result.photo] : []));
  return {
    photos,
    manifest: {
      version: 1,
      expected: unique.length,
      included: photos.length,
      complete: photos.length === unique.length,
      files: results.map((result) => result.entry),
    },
  };
}

/** Paths/checksums and failure codes only; signed URLs and provider errors never enter this manifest. */
export function exportMediaFiles(media: ExportMedia): ExportFile[] {
  return [
    { name: "media-manifest.json", content: `${JSON.stringify(media.manifest, null, 2)}\n` },
    ...media.photos.map((photo) => ({ name: photo.path, content: photo.bytes })),
  ];
}
