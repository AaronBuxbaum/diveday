import { z } from "zod";
import {
  canPersonConfigureTrips,
  canPersonOverrideCertBlock,
  canPersonRefund,
  canPersonRetireMedicalRefusal,
} from "@/db/accounts/authz";
import type { ActionContext, ActionGate, ActionGates } from "@/features/platform/server-action";

/** The departure a page binds in front of every action on it. Each action checks the id its own way. */
export const tripBound = z.string();

/** The departure page every action on it lands back on. */
export function tripPage({ path }: Pick<ActionContext, "path">, tripId: string): string {
  return path("trips", tripId);
}

/**
 * Trip *definition* — what the dive is and who it admits (details, admission
 * requirements, and the whole-series operations) — is owner/manager/instructor
 * work (H-20260724-staff-role-reach, ADR 20260724-role-authorization). Re-checks live roles against the
 * DB and bounces a disallowed staff member to the trip Overview with a
 * not-authorized notice.
 *
 * This is deliberately narrower than "everything on Overview": the *operating*
 * actions the glossary assigns to the day-of crew — predicted-conditions entry,
 * day-of crew assignment (manifest accuracy), and a single trip's weather
 * cancellation — stay open to any staff member, as do the roster/booking/recap
 * actions. Only trip definition and bulk schedule management take this gate.
 */
export function tripConfigGate(bound: TripBound): ActionGates {
  return [onTrip(canPersonConfigureTrips, bound)];
}

type TripBound = string | { readonly tripId: string };

function onTrip(allow: ActionGate["allow"], bound: TripBound): ActionGate {
  const tripId = typeof bound === "string" ? bound : bound.tripId;
  return { allow, refusal: { notice: "not-authorized", landing: ["trips", tripId] } };
}

export function refundGate(bound: TripBound): ActionGate {
  return onTrip(canPersonRefund, bound);
}

export function medicalRefusalGate(bound: TripBound): ActionGate {
  return onTrip(canPersonRetireMedicalRefusal, bound);
}

export function certBlockGate(bound: TripBound): ActionGate {
  return onTrip(canPersonOverrideCertBlock, bound);
}
