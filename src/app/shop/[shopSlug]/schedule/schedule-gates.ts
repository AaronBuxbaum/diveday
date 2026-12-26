import type { ActionGate, ActionGates } from "@/features/platform/server-action";

export function boardAuthorGate(): ActionGate {
  return { allow: "configureTrips", refusal: { landing: ["schedule", "board"] } };
}

export const dayBlowoutGate: ActionGates = [
  { allow: "callDayBlowout", refusal: { notice: "day-blowout-not-authorized" } },
];

export function dayRefundGate(date: string): ActionGate {
  return {
    allow: "refund",
    refusal: { notice: "refund-not-authorized", landing: ["schedule", "blowout", "day", date] },
  };
}
