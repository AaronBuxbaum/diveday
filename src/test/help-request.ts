import type { HelpRequest } from "@/features/messages/help-requests/store";

const ASKED_AT = new Date("2026-07-20T10:00:00Z");

export function aHelpRequest(overrides: Partial<HelpRequest> = {}): HelpRequest {
  return {
    id: "help-1",
    shopId: "shop-1",
    tripId: "trip-1",
    bookingId: "booking-1",
    kind: "carry_gear",
    status: "requested",
    revision: 0,
    createdAt: ASKED_AT,
    acknowledgedAt: null,
    handledAt: null,
    helperPersonId: null,
    ...overrides,
  };
}
