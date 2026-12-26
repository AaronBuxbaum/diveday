import type { Notification } from "./kinds";

/** What each kind means to the send machinery: its policy and its idempotency key. */

export type KindPolicy = {
  /**
   * The address of the person a message is about, when not its recipient; erasure can only match
   * handles lifted into columns. `kinds.test.ts` checks every address field reaches `to` or here.
   */
  subjectEmail: string | null;
  /** The subject's phone for a number-only date request; a shared number can drop a partner's retry, never disclose. */
  subjectPhone: string | null;
  /**
   * Not for kinds whose own pass is the retry, claimed staff alerts, or courtesies holding a live
   * link or an unerasable third-party address.
   */
  queued: boolean;
  /** A booking's message that a retry drops once the departure sails, moves or is called off. */
  onlyBeforeDeparture: boolean;
  daytimeOnly: boolean;
  /** Whose courtesy opt-out a retry asks again. */
  optOut: ({ shopId: string } & ({ interestId: string } | { email: string })) | null;
  /** What a retry asks again before it goes: a Features switch, or a checkout still open. */
  recheck:
    | ({ shopId: string } & (
        | { feature: Extract<Notification, { kind: "seat_offer" }>["governedBy"] }
        | { checkoutId: string }
      ))
    | null;
};

const PLAIN = {
  subjectEmail: null,
  subjectPhone: null,
  queued: true,
  onlyBeforeDeparture: false,
  daytimeOnly: false,
  optOut: null,
  recheck: null,
} satisfies KindPolicy;

const UNQUEUED = { ...PLAIN, queued: false } satisfies KindPolicy;

export function notificationKindPolicy(notification: Notification): KindPolicy {
  switch (notification.kind) {
    case "readiness_link":
    case "trip_rescheduled":
    case "trip_conditions_hold":
    case "trip_minimum_not_met":
    case "trip_blowout":
    case "booking_cancelled":
    case "welcome":
    case "magic_sign_in_request":
    case "diver_sign_in_request":
    case "password_reset_request":
    case "staff_invite":
    case "password_changed":
    case "staff_reply":
    case "fly_safe_correction":
    case "interest_received_ack":
    case "party_payment_receipt":
    case "stripe_payments_restricted":
    case "shore_alert_stopped":
      return PLAIN;
    case "package_gift":
    case "weekly_digest":
      return { ...PLAIN, daytimeOnly: true };
    case "trip_reminder_7d":
    case "trip_reminder_24h":
    case "trip_recap":
    case "guardian_release_copy":
    case "signed_release_copy":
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
    case "bookkeeper_confirmation":
    case "seat_already_held":
    case "party_not_booked":
    case "setup_request_receipt":
    case "group_list":
      return UNQUEUED;
    case "booking_confirmation":
    case "booking_handoff":
    case "waiver_request":
    case "trip_going":
    case "trip_back_on":
      return { ...PLAIN, onlyBeforeDeparture: true };
    case "bookkeeper_notice":
      return { ...UNQUEUED, subjectEmail: notification.email ?? null };
    case "interest_received":
      return {
        ...PLAIN,
        subjectEmail: notification.inquirerEmail ?? null,
        subjectPhone: notification.inquirerPhone ?? null,
      };
    case "operator_alert":
      return {
        ...PLAIN,
        subjectEmail:
          notification.event === "new_account"
            ? notification.ownerEmail
            : notification.event === "setup_request"
              ? notification.contactEmail
              : null,
        subjectPhone:
          notification.event === "setup_request" ? (notification.contactPhone ?? null) : null,
      };
    // A live consent link is not owed a row.
    case "address_confirmation":
      return { ...PLAIN, queued: notification.purpose !== "shore_alert" };
    case "seat_offer":
      return {
        ...PLAIN,
        recheck: { shopId: notification.shopId, feature: notification.governedBy },
      };
    case "seat_offer_commercial":
      return {
        ...PLAIN,
        optOut: { shopId: notification.shopId, interestId: notification.interestId },
        recheck: { shopId: notification.shopId, feature: notification.governedBy },
      };
    case "checkout_recovery":
      return {
        ...PLAIN,
        daytimeOnly: true,
        optOut: { shopId: notification.shopId, email: notification.to },
        recheck: { shopId: notification.shopId, checkoutId: notification.checkoutId },
      };
  }
}

export function notificationSubjectEmail(notification: Notification): string | null {
  return notificationKindPolicy(notification).subjectEmail;
}

export function notificationSubjectPhone(notification: Notification): string | null {
  return notificationKindPolicy(notification).subjectPhone;
}

export function notificationIsQueueable(notification: Notification): boolean {
  return notificationKindPolicy(notification).queued;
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
    case "signed_release_copy":
      return `signed-release-copy/${notification.waiverRecordId}`;
    // Per booking in effect: two retryable failures leave one retry for one link.
    case "readiness_link":
      return notification.purpose
        ? `readiness-link/${notification.purpose}/${notification.bookingId}/${notification.expiresAt.toISOString()}`
        : `readiness-link/${notification.bookingId}/${notification.expiresAt.toISOString()}`;
    case "booking_handoff":
      return `booking-handoff/${notification.bookingId}/${notification.expiresAt.toISOString()}`;
    // A genuine re-offer is a fresh send; a double tap dedups.
    case "seat_offer":
    case "seat_offer_commercial":
      return `seat-offer/${notification.interestId}/${notification.offeredAt.toISOString()}`;
    case "trip_reminder_7d":
    case "trip_reminder_24h":
      return `${notification.kind}/${notification.bookingId}`;
    // A second move is a second message; a seat moved elsewhere keys by when; a place-only notice by place.
    case "trip_rescheduled":
      return notification.seatMovedAt
        ? `trip-rescheduled/${notification.bookingId}/seat/${notification.seatMovedAt.toISOString()}`
        : notification.previousStartsAt.getTime() === notification.startsAt.getTime()
          ? `trip-rescheduled/${notification.bookingId}/${notification.revision}/place/${notification.meetingPoint?.label ?? ""}/${notification.meetingPoint?.address ?? ""}`
          : `trip-rescheduled/${notification.bookingId}/${notification.revision}`;
    case "trip_recap":
      return `trip-recap/${notification.bookingId}`;
    // Never the address: the key outlives erasure handles.
    case "trip_conditions_hold":
      return `trip-conditions-hold/${notification.seatId}/${notification.publishedAt.toISOString()}`;
    case "trip_going":
      return `trip-going/${notification.seatId}/${notification.clearedAt.toISOString()}`;
    case "trip_back_on":
      return `trip-back-on/${notification.seatId}/${notification.backOnAt.toISOString()}`;
    case "trip_minimum_not_met":
      return `trip-minimum-not-met/${notification.bookingId}`;
    // Unique per (blow-out, booking), so a resumed cascade converges (ADR 20260804-blowout-cascade).
    case "trip_blowout":
      return `trip-blowout/${notification.blowoutDiverId}`;
    // One per cancellation: a seat reinstated and canceled again is news again.
    case "booking_cancelled":
      return `booking-cancelled/${notification.bookingId}/${notification.cancelledAt.toISOString()}`;
    case "welcome":
      return `welcome/${notification.userAccountId}`;
    // The token row's id, never the bearer secret.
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
    case "password_changed":
      return `password-changed/${notification.userAccountId}/${notification.changedAt.toISOString()}`;
    // `abandonedRecoverySentAt` is the real dedup; this only guards one call.
    case "checkout_recovery":
      return `checkout-recovery/${notification.checkoutId}`;
    // One per account, demo entry, setup request or week; a ceiling per period
    // per level, since crossing from warn to over is news.
    case "operator_alert":
      return operatorAlertKey(notification);
    case "interest_received":
      return `interest-received/${notification.interestId}`;
    case "staff_reply":
      return `staff-reply/${notification.replyId}`;
    case "departure_note":
      return `departure-note/${notification.noteId}/${notification.seatId}`;
    case "fly_safe_correction":
      return `fly-safe-correction/${notification.seatId}${notification.correctionId ? `/${notification.correctionId}` : ""}`;
    case "lost_item_found":
      return `lost-item-found/${notification.itemId}/${notification.toldAt.toISOString()}`;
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
    case "party_payment_receipt":
      return `party-payment-receipt/${notification.checkoutId}`;
    // Per held seat per clock hour, so a limiter outage cannot loop mail.
    case "seat_already_held":
      return `seat-already-held/${notification.heldBookingId}/${Math.floor(notification.requestedAt.getTime() / 3_600_000)}`;
    // Never queued, so this key is never written; exact for the attempt anyway.
    case "party_not_booked":
      return `party-not-booked/${notification.tripId}/${notification.requestedAt.toISOString()}`;
    case "course_certified":
      return `course-certified/${notification.certificationId}`;
    case "package_gift":
      return `package-gift/${notification.giftId}`;
    // Never queued; one month per shop, which `bookkeeper_sent_month` claims.
    case "bookkeeper_month_end":
      return `bookkeeper-month-end/${notification.shopId}/${notification.month}`;
    case "bookkeeper_confirmation":
      return `bookkeeper-confirmation/${notification.shopId}/${notification.expiresAt.toISOString()}`;
    case "bookkeeper_notice":
      return `bookkeeper-notice/${notification.shopId}/${notification.personId ?? "shop-contact"}/${notification.event}/${notification.at.toISOString()}`;
    // Matches the `weekly_digest_sends` unique pair, so a retry and the claim agree.
    case "weekly_digest":
      return `weekly-digest/${notification.personId}/${notification.weekOf}`;
    case "work_order_ready":
      return `work-order-ready/${notification.noticeId}`;
    case "gear_service_due":
      return `gear-service-due/${notification.noticeId}`;
    case "crew_schedule_change":
      return `crew-schedule-change/${notification.noticeId}`;
    case "desk_after_hours":
      return `desk-after-hours/${notification.personId}/${notification.pingedAt.toISOString()}`;
    case "seat_sold_digest":
      return `seat-sold/${notification.shopId}/${notification.personId}/${notification.throughAt.toISOString()}`;
    case "move_ask_soon":
      return `move-ask-soon/${notification.messageId}/${notification.personId}/${notification.askedAt.toISOString()}`;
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
