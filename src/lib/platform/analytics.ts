import { type BeforeSend, track as vercelTrack } from "@vercel/analytics/server";
import type { BookingRefusal } from "@/db/bookings/bookings";
import type { RollCallCheckpoint } from "@/lib/boarding/manifests";
import type { DemoRoleId } from "@/lib/demo/demo-roles";
import { liveEnvironment } from "@/lib/platform/env";
import type { FunnelSource } from "@/lib/reports/funnel";
import { redactCapabilityUrl } from "./capability-urls";
import { log } from "./log";
import { externalHttpBlocked } from "./seam";

/** Written once per process: the condition belongs to the runtime, not to an event. */
let warnedAboutRedaction = false;

/** Discrete product events, best-effort and typed (ADR 20260723-event-instrumentation). */

type EventSurface = "today" | "roster" | "diver" | "counter";

export type AnalyticsEvent =
  | {
      /** Staff cleared a readiness blocker in place (the recovery path). */
      name: "staff_recovery";
      kind: "waiver_sent" | "confirmation_resent" | "waitlist_invited" | "invoice_resent";
      surface: EventSurface;
    }
  | {
      /** How much a diver was blocking a boat when staff opened Today. */
      name: "blockers_surfaced";
      count: number;
      urgent: number;
    }
  | {
      /** A checkout the diver never completed — the pay-at-booking abandonment signal. */
      name: "checkout_abandoned";
      isDeposit: boolean;
    }
  | {
      /** `source` is the page the click came from; `role` the picker option, or "owner". */
      name: "demo_entered";
      source: FunnelSource | "unknown";
      role: DemoRoleId;
    }
  | {
      /** The funnel's one committed conversion (ADR 20261007-setup-request-form); never carries typed text. */
      name: "setup_requested";
      source: FunnelSource | "unknown";
    }
  | {
      /** A diver or staff member completed a booking — the core conversion moment. */
      name: "booking_completed";
      source: "diver" | "staff";
      partySize: number;
    }
  | {
      /** `reason` recurring on one course means its requirement is unclear at booking. */
      name: "booking_blocked";
      source: "diver" | "staff";
      reason: BookingRefusal["reason"];
    }
  | {
      /** A diver joined a full trip's wait list instead of booking outright. */
      name: "waitlist_joined";
      source: "diver" | "staff";
    }
  | {
      /** ADR 20260804-seat-claim-links; never carries the token or any identity. */
      name: "seat_claimed";
      source: "diver";
    }
  | {
      /** A booking was cancelled, by the diver themself or by a staff member. */
      name: "booking_cancelled";
      source: "diver" | "staff";
    }
  | {
      /** A diver finished and signed their waiver. */
      name: "waiver_signed";
    }
  | {
      /** A checkpoint where this recurs is where readiness work is left too late. */
      name: "roll_call_blocked";
      checkpoint: RollCallCheckpoint;
    }
  | {
      /** One of the schedule builder's four departure mutations, and how it landed. */
      name: "schedule_builder_action";
      action: "add" | "move" | "copy" | "remove";
      outcome:
        | "ok"
        | "invalid"
        | "end_before_start"
        | "not_found"
        | "not_scheduled"
        | "already_sailed"
        | "has_roster"
        | "capacity_above_boat"
        | "capacity_above_certificate"
        | "boat_out_of_service";
    }
  | {
      /** A refund was issued after a cancellation, automatically or by a staff member. */
      name: "refund_issued";
      auto: boolean;
      /** `in_progress` and `needs_reconciliation`: the refund lock refused, so money did not move twice. */
      status: "refunded" | "forfeit" | "failed" | "manual" | "in_progress" | "needs_reconciliation";
    }
  | {
      /** A staff sign-in attempt and how it resolved — the friction signal for the sign-in form. */
      name: "sign_in_attempted";
      outcome: "success" | "invalid_credentials" | "rate_limited";
    }
  | {
      /** ADR 20260804-blowout-cascade; `resumed` marks a pickup of pending rows. */
      name: "blowout_called";
      resumed: boolean;
      total: number;
      sent: number;
      failed: number;
      noEmail: number;
    }
  | {
      /** Staff retried a blow-out's failed messages from the cascade surface. */
      name: "blowout_resumed";
      total: number;
      sent: number;
      failed: number;
    }
  | {
      /** Staff opened the complete trip packet from the Trip page. */
      name: "trip_print_pdf_clicked";
      surface: "trip_overview";
    }
  | {
      /** `departures` is a size, never an identity: how big a day a shop really prints. */
      name: "day_print_opened";
      surface: "day_spine";
      departures: number;
    };

type EventProps = Record<string, string | number | boolean | null>;
export type Tracker = (
  name: string,
  properties?: EventProps,
  options?: { beforeSend: BeforeSend },
) => Promise<void> | void;

/**
 * Strips the capability token from the page URL `@vercel/analytics/server` composes, since
 * server events fire on token pages. Fails closed: `null` withholds the event, said once in the drain.
 */
const redactPageUrl: BeforeSend = (event) => {
  try {
    return { ...event, url: redactCapabilityUrl(event.url) };
  } catch {
    if (!warnedAboutRedaction) {
      warnedAboutRedaction = true;
      log("analytics.capability_redaction_failed", "warn");
    }
    return null;
  }
};

/** Emits one typed event; any provider error is swallowed. The tracker is injectable for tests. */
export async function trackEvent(
  event: AnalyticsEvent,
  tracker: Tracker = vercelTrack,
): Promise<void> {
  // Under blocked egress the request hangs rather than fails, and callers await it first.
  if (externalHttpBlocked(liveEnvironment(), tracker, vercelTrack)) return;

  const { name, ...properties } = event;
  try {
    // Every tracker gets `beforeSend`, so a test pins the redaction.
    await tracker(name, properties as EventProps, { beforeSend: redactPageUrl });
  } catch {
    // Telemetry is observational, never load-bearing.
  }
}
