import type { Notification } from "./kinds";

/**
 * **What each kind means to the machinery around a send**: whose erasure it
 * must answer to, whether a retryable failure earns a queue row, and the key
 * that keeps one message from going twice. The payloads themselves are
 * `kinds.ts`; the words are the renderers.
 */

/**
 * **The address of the person a message is *about*, when that is not its
 * recipient**; null when they are the same.
 *
 * The send queue's payload is sealed, so erasure can only match handles lifted
 * into real columns: `to` covers a kind whose subject is its recipient, and
 * this covers the rest (a date request mailed to the front desk, an operator
 * alert about a new owner or a set-up request). `kinds.test.ts` walks every
 * schema for an address field and fails unless it is `to` or reachable here.
 */
export function notificationSubjectEmail(notification: Notification): string | null {
  switch (notification.kind) {
    case "interest_received":
      return notification.inquirerEmail ?? null;
    case "operator_alert":
      if (notification.event === "new_account") return notification.ownerEmail;
      if (notification.event === "setup_request") return notification.contactEmail;
      return null;
    // The bookkeeper's address in an owner's notice. Never queued, so no row
    // holds it; named here so a future queued path is covered all the same.
    case "bookkeeper_notice":
      return notification.email ?? null;
    default:
      return null;
  }
}

/**
 * **The subject's phone, for a date request that gave a number and no address**
 * (the composer takes either, `hasReplyPath`). A shared household number can
 * drop a partner's queued notice on erasure: a lost retry, never a disclosure.
 * Matched exactly, as the sweep beside it matches `people.phone`.
 */
export function notificationSubjectPhone(notification: Notification): string | null {
  switch (notification.kind) {
    case "interest_received":
      return notification.inquirerPhone ?? null;
    case "operator_alert":
      return notification.event === "setup_request" ? (notification.contactPhone ?? null) : null;
    default:
      return null;
  }
}

/**
 * **Whether a retryable failure of this kind is worth a queue row.** Default
 * true: a throttled message is one somebody is waiting for.
 *
 * Not queued: a kind whose own pass is its retry (a second, queued copy would
 * arrive outside the shop's hours or after the boat left); a courtesy holding a
 * live link or a third party's address that erasure could not reach in a queue
 * row (the guardian's copy names a child who often has no address of their
 * own); and a staff alert whose claim already decides who was told.
 */
export function notificationIsQueueable(notification: Notification): boolean {
  switch (notification.kind) {
    // The shore contact's link is a live consent: a courtesy that missed its
    // moment is not owed a row holding it. The account and front-desk links
    // are queued, sealed, as they always were.
    case "address_confirmation":
      return notification.purpose !== "shore_alert";
    // The hourly shop tick is their retry, inside the shop's hours and only
    // before the boat leaves; a queue row on top would send a second copy.
    case "trip_reminder_7d":
    case "trip_reminder_24h":
    case "trip_recap":
    case "guardian_release_copy":
    case "work_order_ready":
    case "gear_service_due":
    case "crew_schedule_change":
    case "desk_after_hours":
    case "seat_sold_digest":
    case "move_ask_soon":
    case "roll_call_stale":
    case "roll_call_stale_shore":
    case "how_it_went":
    case "incident_missing_diver":
    case "incident_missing_diver_found":
    case "departure_note":
    case "lost_item_found":
    case "course_certified":
    case "bookkeeper_month_end":
    // A live link, and a bookkeeper's address in an owner's notice: a
    // courtesy that missed its moment is not worth a row holding either.
    case "bookkeeper_confirmation":
    case "bookkeeper_notice":
    case "seat_already_held":
    case "party_not_booked":
    case "setup_request_receipt":
    // A group list names no shop, and the queue is keyed by one; the leader
    // can press again.
    case "group_list":
      return false;
    default:
      return true;
  }
}

const ADDRESS_CONFIRMATION_KEY_PREFIX = {
  account: "email-verification",
  shop_contact: "contact-email-confirmation",
  shore_alert: "shore-alert-confirmation",
} as const;

function operatorAlertKey(notification: Extract<Notification, { kind: "operator_alert" }>): string {
  switch (notification.event) {
    case "new_account":
      return `new-account-alert/${notification.userAccountId}`;
    case "demo_started":
      return `demo-started-alert/${notification.shopSlug}`;
    case "preview_active":
      return `preview-active-alert/${notification.previewId}`;
    case "usage_ceiling":
      return `usage-ceiling/${notification.ceilingId}/${notification.periodKey}/${notification.level}`;
    case "setup_request":
      return `setup-request/${notification.setupRequestId}`;
    case "founder_digest":
      return `founder-digest/${notification.weekStart}`;
  }
}

export function notificationIdempotencyKey(notification: Notification): string {
  switch (notification.kind) {
    case "booking_confirmation":
      return notification.confirmedAt
        ? `booking-confirmation/${notification.bookingId}/${notification.confirmedAt.toISOString()}`
        : `booking-confirmation/${notification.bookingId}`;
    case "waiver_request":
      return `waiver-request/${notification.waiverRecordId}`;
    // Never queued, so never written: not a promise of one copy per release.
    case "guardian_release_copy":
      return `guardian-release-copy/${notification.waiverRecordId}`;
    // Per booking in effect: the expiry does not move between two rescues of one
    // seat. The key is only the queue's conflict target, so two retryable
    // failures leave one queued retry, the right number for one link.
    case "readiness_link":
      return notification.purpose
        ? `readiness-link/${notification.purpose}/${notification.bookingId}/${notification.expiresAt.toISOString()}`
        : `readiness-link/${notification.bookingId}/${notification.expiresAt.toISOString()}`;
    case "booking_handoff":
      return `booking-handoff/${notification.bookingId}/${notification.expiresAt.toISOString()}`;
    // Keyed by the offer timestamp so a genuine re-offer (a seat opens twice) is
    // a fresh send, while a double-submit of the same tap still dedups at the
    // notification_send_queue level.
    case "seat_offer":
    case "seat_offer_commercial":
      return `seat-offer/${notification.interestId}/${notification.offeredAt.toISOString()}`;
    // One reminder per booking per cadence — the kind alone keys it.
    case "trip_reminder_7d":
    case "trip_reminder_24h":
      return `${notification.kind}/${notification.bookingId}`;
    // One per seat per move: the trip's revision after the move keys it, so a
    // second move is a second message and a retried send is not. A seat moved
    // to another departure is keyed by when it moved. A meeting point moves
    // without a revision, so a place-only notice is keyed by the place too.
    case "trip_rescheduled":
      return notification.seatMovedAt
        ? `trip-rescheduled/${notification.bookingId}/seat/${notification.seatMovedAt.toISOString()}`
        : notification.previousStartsAt.getTime() === notification.startsAt.getTime()
          ? `trip-rescheduled/${notification.bookingId}/${notification.revision}/place/${notification.meetingPoint?.label ?? ""}/${notification.meetingPoint?.address ?? ""}`
          : `trip-rescheduled/${notification.bookingId}/${notification.revision}`;
    // One recap per booking after the trip departs.
    case "trip_recap":
      return `trip-recap/${notification.bookingId}`;
    // One per seat per published hold. Never the address: the key outlives the
    // row's erasure handles.
    case "trip_conditions_hold":
      return `trip-conditions-hold/${notification.seatId}/${notification.publishedAt.toISOString()}`;
    case "trip_going":
      return `trip-going/${notification.seatId}/${notification.clearedAt.toISOString()}`;
    // One per booking on the departure that did not fill — the sweep cancels a
    // trip exactly once, so the booking alone keys it.
    case "trip_minimum_not_met":
      return `trip-minimum-not-met/${notification.bookingId}`;
    // One blow-out message per cascade row, ever — the row id is unique per
    // (blow-out, booking), so a resumed cascade or a racing double-tap
    // converges on the same send (ADR 20260804-blowout-cascade).
    case "trip_blowout":
      return `trip-blowout/${notification.blowoutDiverId}`;
    // One per cancellation: a seat reinstated and canceled again is news again.
    case "booking_cancelled":
      return `booking-cancelled/${notification.bookingId}/${notification.cancelledAt.toISOString()}`;
    // One welcome ever, per account.
    case "welcome":
      return `welcome/${notification.userAccountId}`;
    // The token row's id, never the bearer secret; a resend mints a new token
    // and is its own send.
    case "address_confirmation":
      return `${ADDRESS_CONFIRMATION_KEY_PREFIX[notification.purpose]}/${notification.tokenId}`;
    case "magic_sign_in_request":
      return `magic-sign-in-request/${notification.tokenId}`;
    case "diver_sign_in_request":
      return `diver-sign-in-request/${notification.tokenId}`;
    case "password_reset_request":
      return `password-reset-request/${notification.tokenId}`;
    case "staff_invite":
      return `staff-invite/${notification.tokenId}`;
    // Keyed by the change's own timestamp so a second reset's confirmation
    // is a fresh send, not deduped against the first.
    case "password_changed":
      return `password-changed/${notification.userAccountId}/${notification.changedAt.toISOString()}`;
    // One recovery send per checkout attempt — the row-level
    // abandonedRecoverySentAt gate is the real dedup; this only protects a
    // single call from double-hitting the notification_send_queue.
    case "checkout_recovery":
      return `checkout-recovery/${notification.checkoutId}`;
    // One per account, demo entry, setup request or week; a ceiling per period
    // per level, since crossing from warn to over is news.
    case "operator_alert":
      return operatorAlertKey(notification);
    // One notification per submitted inquiry row.
    case "interest_received":
      return `interest-received/${notification.interestId}`;
    // One send per reply row; the row exists before the send does.
    case "staff_reply":
      return `staff-reply/${notification.replyId}`;
    // One send per note per seat; the note row exists before the send does.
    case "departure_note":
      return `departure-note/${notification.noteId}/${notification.seatId}`;
    // One correction per seat, ever.
    case "fly_safe_correction":
      return `fly-safe-correction/${notification.seatId}${notification.correctionId ? `/${notification.correctionId}` : ""}`;
    // One send per tap on Tell.
    case "lost_item_found":
      return `lost-item-found/${notification.itemId}/${notification.toldAt.toISOString()}`;
    // One acknowledgment per submitted request row.
    case "interest_received_ack":
      return `interest-received-ack/${notification.interestId}`;
    case "setup_request_receipt":
      return `setup-request-receipt/${notification.setupRequestId}`;
    case "group_list":
      switch (notification.event) {
        case "leader_link":
          return `group-list-leader/${notification.groupListId}`;
        case "diver_link":
        case "nudge":
          return `group-list-${notification.event}/${notification.diverId}/${notification.sentOn}`;
        case "boat_list":
          return `group-list-boat/${notification.groupListId}/${notification.sentAt.toISOString()}`;
      }
      break;
    // One receipt per checkout, ever; the webhook sends it only on the call
    // that completes the checkout.
    case "party_payment_receipt":
      return `party-payment-receipt/${notification.checkoutId}`;
    // One note per held seat per clock hour, however many bookings were tried:
    // the same key for every attempt in the hour, so a limiter outage cannot
    // turn a loop of attempts into a loop of mail.
    case "seat_already_held":
      return `seat-already-held/${notification.heldBookingId}/${Math.floor(notification.requestedAt.getTime() / 3_600_000)}`;
    // Never queued, so this key is never written; exact for the attempt anyway.
    case "party_not_booked":
      return `party-not-booked/${notification.tripId}/${notification.requestedAt.toISOString()}`;
    // One send per card written; a level already held writes none.
    case "course_certified":
      return `course-certified/${notification.certificationId}`;
    // One mail per gift; the gift row is claimed before the send.
    case "package_gift":
      return `package-gift/${notification.giftId}`;
    // Never queued; one month per shop, which `bookkeeper_sent_month` claims.
    case "bookkeeper_month_end":
      return `bookkeeper-month-end/${notification.shopId}/${notification.month}`;
    case "bookkeeper_confirmation":
      return `bookkeeper-confirmation/${notification.shopId}/${notification.expiresAt.toISOString()}`;
    // The shop too: the shop-contact fallback has no person, and one pass
    // stamps every shop with the same `at`.
    case "bookkeeper_notice":
      return `bookkeeper-notice/${notification.shopId}/${notification.personId ?? "shop-contact"}/${notification.event}/${notification.at.toISOString()}`;
    // One Monday email per person per shop-local week — the same pair
    // `weekly_digest_sends` holds unique, so a queued retry and the claim
    // agree on what "this week's email" means.
    case "weekly_digest":
      return `weekly-digest/${notification.personId}/${notification.weekOf}`;
    // One send per notice row; the row is claimed before the send.
    case "work_order_ready":
      return `work-order-ready/${notification.noticeId}`;
    case "gear_service_due":
      return `gear-service-due/${notification.noticeId}`;
    // One send per settled batch, named by its newest notice row.
    case "crew_schedule_change":
      return `crew-schedule-change/${notification.noticeId}`;
    // One send per claim of the person's batching clock.
    case "desk_after_hours":
      return `desk-after-hours/${notification.personId}/${notification.pingedAt.toISOString()}`;
    // One send per person per claim of the shop's seat-sold cursor.
    case "seat_sold_digest":
      return `seat-sold/${notification.shopId}/${notification.personId}/${notification.throughAt.toISOString()}`;
    // One send per owner or manager per filing of the ask.
    case "move_ask_soon":
      return `move-ask-soon/${notification.messageId}/${notification.personId}/${notification.askedAt.toISOString()}`;
    // One send per owner per restriction claim.
    case "stripe_payments_restricted":
      return `stripe-payments-restricted/${notification.personId}/${notification.restrictedAt.toISOString()}`;
    // One alert per departure per owner; the departure's claim comes first.
    case "roll_call_stale":
      return `roll-call-stale/${notification.tripId}/${notification.personId}`;
    // One account per departure per owner; the departure's claim comes first.
    case "how_it_went":
      return `how-it-went/${notification.tripId}/${notification.personId}`;
    // One alert per report per owner; the report's claim comes first.
    case "incident_missing_diver":
      return `incident-missing-diver/${notification.incidentReportId}/${notification.personId}`;
    // One all-clear per report per owner, claimed before the send.
    case "incident_missing_diver_found":
      return `incident-missing-diver-found/${notification.incidentReportId}/${notification.personId}`;
    // One alert per departure to the shore contact, under the same claim.
    case "roll_call_stale_shore":
      return `roll-call-stale-shore/${notification.tripId}`;
    case "shore_alert_stopped":
      return `shore-alert-stopped/${notification.personId}/${notification.stoppedAt.toISOString()}`;
  }
}
