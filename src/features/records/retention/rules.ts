/**
 * Retention windows for operational tables that grow without bounds
 * (DATA-M4/PAY-L2; ADR 20260803-append-only-retention). This framework-free
 * module owns the current windows and cutoff arithmetic; database deletion is
 * in `src/features/records/retention/store.ts`, and scheduling is in the cron route and `config/crons.json`.
 *
 * **HD-11 owns these provisional defaults; they have not been reviewed by
 * counsel.** Shortening a window is a policy change: update this table and the
 * ADR. H-20260730-evidence-retention-period-deletion remains open for signed waiver/course evidence and medical data.
 *
 * **There is no customer/contact dormancy clock.** Canonical person and interest
 * records are not removed for inactivity; requested erasure is separate
 * (`src/features/records/anonymize/`). Related operational rows may have their own windows.
 * `setup_requests` records a prospective shop and has its own window rationale
 * below.
 *
 * **`trip_credit_entries` is deliberately unbounded.** These entries are the
 * promotional balance itself; pruning a grant, debit, or restoration changes
 * spendable value. Requested erasure anonymizes the beneficiary, not the
 * economic journal. ADR 20261116-promotional-trip-credit-ledger.
 *
 * **`collection_entries` is deliberately unbounded.** It is the immutable
 * evidence behind shop billing and credits; removing a lot could erase an
 * outstanding refund credit. ADR 20261110-recorded-collections-own-billing.
 *
 * **`certification_junior_reviews` is deliberately unbounded.** Corrections
 * stay with the card; requested erasure removes the person's evidence, and
 * deleting the card cascades it.
 *
 * **`gear_service_events` is deliberately unbounded.** Service, hydro-test and
 * inspection history is equipment evidence; retiring a unit keeps its history,
 * while deleting the unit cascades it. Chosen over a five-year post-retirement
 * window (product owner).
 *
 * **`trip_stage_events` is deliberately unbounded.** A later incident review
 * may need to know when the crew changed a departure's stage; a useful growth
 * window would erase that evidence. Chosen over 30 days.
 *
 * **`dive_not_made_events` is deliberately unbounded.** The crew's record
 * that a planned dive was not made, and its undo, is roll-call evidence an
 * incident review reads beside the counts: the record and the undo both stay
 * on the trail.
 *
 * **`buddy_team_events`, `roll_call_events`, and
 * `booking_arrival_events` are deliberately unbounded.** Desk arrivals,
 * roll-call marks and buddy pairings are evidence for reconstructing a departure.
 * The requested-erasure sweep handles person references and matching
 * denormalized names (`src/features/records/anonymize/`; ADR 20260804-buddy-teams).
 *
 * **`boarding_observations` is deliberately unbounded.** Each row is the desk
 * seeing a diver at the dock, and what became of it (the seat taken back, or
 * why not). It is the same evidence as a desk arrival, and a physical boarding
 * observation is never lost. Its person
 * references are actors, kept on erasure like the other desk trails.
 *
 * **`safety_drills` and `safety_drill_participants` are deliberately
 * unbounded.** The drill log is what an insurer renewal reads: when the shop
 * last drilled oxygen, a missing diver, a person overboard or a fire, and who
 * took part. A window would erase the history a renewal asks for.
 *
 * **`pre_departure_check_events` is deliberately unbounded.** It records who
 * confirmed the shop's safety checklist before departure, evidence an incident
 * review may need later (ADR 20260824-pre-departure-safety-check).
 *
 * **`offline_review_refusals` is deliberately unbounded.** Its random
 * confirmation IDs contain no roster or note; removing a refusal would allow
 * the same delayed request to write after a no-write receipt. The shop delete
 * cascades it. This is required by the refusal contract,
 * until a separately verified expiry protocol makes pruning safe.
 *
 * **`roll_call_deck_counts` is deliberately unbounded**, for the same reason
 * as the checklist above: it is what the crew counted on deck at each
 * checkpoint, beside the per-person roll call it was compared with, and an
 * incident review reads the two together.
 *
 * **`dive_participation_notes` is deliberately unbounded.** The newest note per
 * seat and dive is what stops a diver's recap and log entry file naming a dive
 * they sat out; pruning the trail would put that dive back on an old record.
 * Its person reference is the staffer who said it.
 *
 * **`trip_change_events` and `review_moderation_events` are deliberately
 * unbounded.** The shop activity log reads these as the record of changes and
 * moderation; a note on the diver's own review is redacted on erasure, a mention is not, and staff
 * identities resolve live (`src/features/records/anonymize/`). Chosen over the activity
 * window (ADR 20260813-review-moderation-has-a-floor).
 *
 * **`notification_send_queue` is pruned only after its sealed payload clears.**
 * The window takes `sent` or `failed` rows with a null payload; queued,
 * processing and payload-retaining unresolved rows remain ineligible. A final
 * unreadable attempt clears its payload and can later age out. Terminal writes
 * also clear auxiliary personal-data fields (`src/db/messages/notifications/` and
 * `notifications.test.ts`).
 *
 * **Other tables without a window are not one retention category.** The safety,
 * equipment and operational evidence above are unbounded by decision; see
 * `UNBOUNDED_BY_DECISION` below and ADR 20260803-append-only-retention. Other
 * tables use other classifications, including `OUTSIDE_RETENTION` for those
 * a clock does not govern. `waiver_records` and course-form records remain
 * unresolved under H-20260730-evidence-retention-period-deletion.
 */
import { isDeskOnlyCode } from "@/lib/records/activity";
import { DAY_MS } from "@/lib/time/clock";

/**
 * Stripe retries a live webhook for up to three days. The `stripe_webhook_events` window must sit well
 * above it: `retentionWindowsOutlastStripeRetries` asserts it and a unit test holds it.
 */
export const STRIPE_WEBHOOK_RETRY_DAYS = 3;

/** Adding one needs a window below and a delete arm in `store.ts`. */
export type RetainedTable =
  | "stripe_webhook_events"
  | "integration_events"
  | "integration_oauth_states"
  | "whatsapp_delivered_usage"
  | "notification_deliveries"
  | "activity_events"
  | "account_sessions"
  | "account_sign_in_challenges"
  | "account_passkey_challenges"
  | "shop_contact_email_confirmation_tokens"
  | "capabilities"
  | "booking_capabilities"
  | "booking_payment_events"
  | "wallet_pass_registrations"
  | "push_subscriptions"
  | "trip_read_marks"
  | "today_read_marks"
  | "form_drafts"
  | "demo_entries"
  | "demo_previews"
  | "inbound_messages"
  | "staff_replies"
  | "weekly_digest_sends"
  | "shop_backup_delivery_claims"
  | "claude_usage"
  | "claude_call_content"
  | "assist_results"
  | "website_setup_drafts"
  | "crew_notices"
  | "notification_send_queue"
  | "waiver_deliveries"
  | "setup_requests"
  | "email_bounces"
  | "incident_reports"
  | "lost_items"
  | "departure_notes"
  | "group_lists";

/**
 * 90 days past each account token's own expiry, so an incident review can ask whether a reset link was
 * issued. A live token is never eligible.
 */
export const ACCOUNT_TOKEN_RETENTION_DAYS = 90;

/**
 * The unbounded trails, as a list. Each name is argued in a paragraph of the docblock above;
 * `store.windows.test.ts` holds that, and that every schema table is classified.
 */
export const UNBOUNDED_BY_DECISION: readonly string[] = [
  "trip_credit_entries",
  "collection_entries",
  "certification_junior_reviews",
  "gear_service_events",
  "trip_stage_events",
  "dive_not_made_events",
  "buddy_team_events",
  "roll_call_events",
  "safety_drills",
  "safety_drill_participants",
  "booking_arrival_events",
  "boarding_observations",
  "pre_departure_check_events",
  "offline_review_refusals",
  "roll_call_deck_counts",
  "dive_participation_notes",
  "trip_change_events",
  "review_moderation_events",
];

/** The one place a human changes the windows, in days, each measured from the row's own event time. */
export const RETENTION_DAYS: Readonly<Record<RetainedTable, number>> = {
  /**
   * Not a convenience window: the row is the dedup claim and the evidence `hasNewerAccountUpdate` reads to
   * refuse a stale `account.updated`; pruning inside Stripe's retry window could regress `charges_enabled`.
   * Holds no diver data.
   */
  stripe_webhook_events: 400,
  /** Provider delivery evidence that may hold retry fields; the delivery trails' season-plus-year window. */
  integration_events: 400,
  /** 2 days after expiry: hash-only and one-use, but not kept forever. */
  integration_oauth_states: 2,
  /**
   * The durable proof a shop did or did not reach a diver; a season plus a year keeps last year's incident
   * answerable. Ids and codes, not bodies.
   */
  notification_deliveries: 400,
  whatsapp_delivered_usage: 400,
  /**
   * 3 years: the narrative an old season is reconstructed from, and the longest window on personal data
   * (names as words in `params`). Erasure redacts on request; desk-only lines keep
   * {@link DESK_LINE_RETENTION_DAYS} (see {@link activityRetentionDays}).
   */
  activity_events: 1095,
  /**
   * 90 days past each session's own `expires_at`, like the account tokens: a session holds a device's IP and
   * user agent. A session the auth layer honours is never eligible.
   */
  account_sessions: 90,
  account_sign_in_challenges: 0,
  account_passkey_challenges: 0,
  /** 90 days past `expires_at`, like the account tokens: a hashed one-time link holding a business address. */
  shop_contact_email_confirmation_tokens: 90,
  /**
   * A year from `issued_at` for links mailed to a shop's own addresses. A stop link never expires on its
   * own, and a year is longer than any shop goes between alerts. The Monday email's opt-out links keep
   * `weekly_digest_sends`' window; interest and courtesy unsubscribe links go with their subject.
   */
  capabilities: 365,
  /**
   * 90 days past `expires_at` (H-20260916-far-deletion-promise-reach): booking links grow with traffic. The
   * clock is the row's own expiry, never `revoked_at`, so a working link is never eligible.
   */
  booking_capabilities: 90,
  /** 7 years: the financial-records horizon, stated so "how long is money history kept?" has an answer. */
  booking_payment_events: 2555,
  /** 30 days from `confirmed_at`, which the alerts switch refreshes: a device credential, not a record. */
  wallet_pass_registrations: 30, // measured from the parent pass expiration (ADR 20261110-native-wallet-passes)
  push_subscriptions: 30,
  /** The desk lines' 30 days on `last_seen_at`: the trip cascade never fires because `deleteTrip` is soft. */
  trip_read_marks: 30,
  today_read_marks: 30,
  /** 1 day (ADR 20260906-before-you-ask): the reader already drops older drafts. */
  form_drafts: 1,
  /** A funnel tag, nothing about a person (ADR 20261007-founder-metrics); a year plus a season compares weeks. */
  demo_entries: 400,
  demo_previews: 400,
  /**
   * The other half of the delivery trail's conversation, same window (ADR 20260907-two-way-inbox). These rows
   * carry a diver's words, which is why there is a window at all.
   */
  inbound_messages: 400,
  staff_replies: 400,
  /** The weekly claim plus the hash of that week's opt-out link; the link decides the window. */
  weekly_digest_sends: 400,
  /**
   * From completion, or lease expiry for an attempt that never completed. Incomplete rows with no lease
   * timestamp are kept: eligibility cannot be established.
   */
  shop_backup_delivery_claims: 400,
  /** Token counts and cost, nobody's words (ADR 20261018-claude-assists). */
  claude_usage: 400,
  /** Divers' words kept only to debug an assist; the cost row keeps its 400 days. */
  claude_call_content: 30,
  assist_results: 400,
  /** Shop facts read off the shop's website, never a diver. */
  website_setup_drafts: 90,
  /** Spent the hour it settles (ADR 20261009-crew-hear-about-their-boats). */
  crew_notices: 30,
  /**
   * Finished rows only, from `updated_at`: `sent`, or `failed` with the payload cleared. A parked
   * `sealed_payload_unreadable` row keeps its payload and is never eligible.
   */
  notification_send_queue: 90,
  /** The same question as `notification_deliveries`, same window. The signed waiver is untouched by any clock. */
  waiver_deliveries: 400,
  /**
   * A lead's name and contact (ADR 20261007-setup-request-form); a year to follow up. Its setup link
   * cascades. Reverses that ADR's "kept until someone asks" for this table only.
   */
  setup_requests: 365,
  /** An address in clear, for debugging delivery; SES's suppression list stops the next send. */
  email_bounces: 90,
  /**
   * 7 years from the incident, liability-driven (ADR 20261012-incident-reports). Erasure does not wait for it
   * unless a legal hold links the diver.
   */
  incident_reports: 2555,
  /** 90 days past being resolved; an `open` item is never eligible. */
  lost_items: 90,
  /** The notification trails' window: as long as the deliveries it describes. */
  departure_notes: 400,
  /** 30 days from the trip date or the leader's Delete (glossary "Group list"); divers and links cascade. */
  group_lists: 30,
};

/**
 * A bound per statement pair, not per run: the weekly run keeps taking batches until a table is inside
 * its window or `PRUNE_TIME_BUDGET_MS` is spent. Still `capped` then logs `cron_retention.prune_capped`, which alarms.
 */
export const PRUNE_BATCH_LIMIT = 5_000;

/** A lunch note is cleared this many days after its boat sailed: it may reveal health or faith. The booking stays. */
export const DIETARY_NOTE_RETENTION_DAYS = 30;

/** Shared with its Sentry monitor; deployment parity is tested. */
export const DIETARY_RETENTION_CRONTAB = "9 3 * * *";

/** A strict cutoff, not a maximum residence guarantee. */
export function dietaryNoteCutoff(now: Date): Date {
  return new Date(now.getTime() - DIETARY_NOTE_RETENTION_DAYS * DAY_MS);
}

/**
 * A desk-only line is a same-day handoff; a month is the whole of its use, and longer would be a
 * surveillance feed. A desk-flagged trail code keeps the trail's window.
 */
const DESK_LINE_RETENTION_DAYS = 30;

/** Written once; `store.ts` prunes by it. */
export function activityRetentionDays(code: string): number {
  return isDeskOnlyCode(code) ? DESK_LINE_RETENTION_DAYS : RETENTION_DAYS.activity_events;
}

export function deskLineRetentionCutoff(now: Date): Date {
  return new Date(now.getTime() - DESK_LINE_RETENTION_DAYS * DAY_MS);
}

export function retentionCutoff(table: RetainedTable, now: Date): Date {
  return new Date(now.getTime() - RETENTION_DAYS[table] * DAY_MS);
}

/** Asserted rather than commented: shortening the Stripe window below it must fail a test. */
export function retentionWindowsOutlastStripeRetries(safetyFactor = 10): boolean {
  return RETENTION_DAYS.stripe_webhook_events >= STRIPE_WEBHOOK_RETRY_DAYS * safetyFactor;
}
