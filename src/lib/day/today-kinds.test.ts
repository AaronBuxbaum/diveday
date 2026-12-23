import { describe, expect, it } from "vitest";
import { keysOf } from "@/lib/platform/typed-record";
import { KIND_SEVERITY, TODAY_SEVERITY_TIERS, type TodayActionKind } from "./today-kinds";

function tiersBySeverity(): TodayActionKind[][] {
  const byRank = new Map<number, TodayActionKind[]>();
  for (const kind of keysOf(KIND_SEVERITY)) {
    const rank = KIND_SEVERITY[kind];
    byRank.set(rank, [...(byRank.get(rank) ?? []), kind]);
  }
  return [...byRank.entries()].sort(([a], [b]) => a - b).map(([, kinds]) => kinds.sort());
}

describe("KIND_SEVERITY", () => {
  it("ranks the queue in this order, a shared tier being a deliberate tie", () => {
    const expected: TodayActionKind[][] = [
      ["roll_call_missing_diver"],
      ["roll_call_missing_crew"],
      ["roll_call_unfinished"],
      ["roll_call_crew_unfinished"],
      ["blocked_aboard"],
      ["crew_clash_sailed"],
      ["medical_review", "medical_not_cleared"],
      ["readiness_unavailable"],
      ["identity"],
      ["certification"],
      ["requirements"],
      ["waiver"],
      ["uncrewed_course"],
      ["uncrewed_departure"],
      ["boat_clash"],
      ["crew_clash"],
      ["cover_needed"],
      ["crew_away"],
      ["instructor_missing"],
      ["nitrox_gate"],
      ["boat_safety_kit"],
      ["emergency_card_blank"],
      ["high_wind_alert"],
      ["boat_papers_lapsed"],
      ["roll_call_departure_open"],
      ["roll_call_not_started"],
      ["incident_report_unfiled"],
      ["emergency_contact"],
      ["dive_prep"],
      ["help_request", "payment"],
      ["email_delivery"],
      ["seat_wanted"],
      ["crew_below_target"],
      ["stuck_payment_operation"],
      ["failed_photo_deletion"],
      ["owed_refund", "payment_dispute", "payments_restricted"],
      ["unanswered_messages"],
      ["reviews_pending"],
      ["gear_overdue"],
      ["gear_due_back"],
      ["gear_service_due", "boat_safety_expired"],
      ["boat_papers_due"],
      ["boat_snag"],
      ["work_order_late"],
      ["work_order_uncollected"],
      ["staff_credential_due"],
      ["units_unconfirmed"],
      ["lost_items_waiting"],
      ["rental_fit_confirm"],
    ];
    expect(tiersBySeverity()).toEqual(expected.map((tier) => [...tier].sort()));
  });

  it("is read off the tier list, which names every kind exactly once", () => {
    const listed = TODAY_SEVERITY_TIERS.flat();
    expect(new Set(listed).size).toBe(listed.length);
    expect(listed.length).toBe(Object.keys(KIND_SEVERITY).length);
  });
});
