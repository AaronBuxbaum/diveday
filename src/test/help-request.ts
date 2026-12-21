import type { HelpRequest } from "@/features/messages/help-requests/store";

const ASKED_AT = new Date("2026-07-20T10:00:00Z");

export function aHelpRequest(overrides: Partial<HelpRequest> = {}): HelpRequest {
  const status = overrides.status ?? "requested";
  return {
    id: "help-1",
    shopId: "shop-1",
    tripId: "trip-1",
    bookingId: "booking-1",
    kind: "carry_gear",
    status,
    revision: 0,
    createdAt: ASKED_AT,
    acknowledgedAt: status === "requested" ? null : ASKED_AT,
    handledAt: status === "handled" ? ASKED_AT : null,
    helperPersonId: null,
    ...overrides,
  };
}
