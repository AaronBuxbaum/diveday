import type { ActionGate, ActionGates } from "@/features/platform/server-action";

const inRegister = (allow: ActionGate["allow"]): ActionGates => [
  { allow, refusal: { notice: "not-authorized", landing: ["settings"] } },
];

export const BOAT_GATES = inRegister("manageBoats");
export const TRIP_TAG_GATES = inRegister("manageTripTags");
