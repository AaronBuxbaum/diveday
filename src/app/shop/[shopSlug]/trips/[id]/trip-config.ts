import { z } from "zod";
import type { ActionContext, ActionGate, ActionGates } from "@/features/platform/server-action";

/** The departure a page binds in front of every action on it. Each action checks the id its own way. */
export const tripBound = z.string();

/** The departure page every action on it lands back on. */
export function tripPage({ path }: Pick<ActionContext, "path">, tripId: string): string {
  return path("trips", tripId);
}

/**
 * Trip *definition* — what the dive is and who it admits (details, admission requirements, and the
 * whole-series operations) — is owner/manager/instructor work (H-20260724-staff-role-reach, ADR
 * 20260724-role-authorization).
 */
export function tripConfigGate(bound: TripBound): ActionGates {
  return [onTrip("configureTrips", bound)];
}

export function certifyStudentGate(bound: TripBound): ActionGates {
  return [onTrip("certifyStudent", bound)];
}

type TripBound = string | { readonly tripId: string };

function onTrip(allow: ActionGate["allow"], bound: TripBound): ActionGate {
  const tripId = typeof bound === "string" ? bound : bound.tripId;
  return { allow, refusal: { notice: "not-authorized", landing: ["trips", tripId] } };
}

export function refundGate(bound: TripBound): ActionGate {
  return onTrip("refund", bound);
}

export function blowoutRefundGate(bound: TripBound): ActionGate {
  const { allow, refusal } = refundGate(bound);
  return { allow, refusal: { notice: "refund-not-authorized", landing: refusal.landing ?? [] } };
}

export function medicalRefusalGate(bound: TripBound): ActionGate {
  return onTrip("retireMedicalRefusal", bound);
}

export function certBlockGate(bound: TripBound): ActionGate {
  return onTrip("overrideCertBlock", bound);
}
