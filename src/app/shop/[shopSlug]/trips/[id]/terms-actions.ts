"use server";

import { z } from "zod";
import { listTripReadiness, upsertTripRequirements } from "@/db/boarding/readiness";
import { getShopCurrency } from "@/db/money/stripe-accounts";
import { getTripWithBooked, setTripParticipantTerms } from "@/db/trips/trips";
import { checkbox, formValue, readForm } from "@/features/platform/form-parse";
import { defineAction, land } from "@/features/platform/server-action";
import { readRequiredSpecialties } from "@/features/waivers/requirement-form";
import {
  paymentGateIsUnclearable,
  REQUIRABLE_CERTIFICATION_LEVELS,
} from "@/lib/boarding/readiness";
import { parseParticipantTerms } from "@/lib/bookings/participant-terms";
import { tripBound, tripConfigGate, tripPage } from "./trip-config";

const requirementsSchema = z.object({
  requiresWaiver: z.string().optional(),
  // The requirable set, not the ladder: Divemaster and Instructor are working ratings and a
  // departure may not demand one of a paying diver.
  minimumCertificationLevel: z.preprocess(
    (value) => (value === "" ? null : value),
    z.enum(REQUIRABLE_CERTIFICATION_LEVELS).nullable(),
  ),
});
/**
 * A departure's snorkeler price, rider price and diver seats (ADR
 * 20261007-participant-types). Trip configuration, so the same gate as the
 * requirements form; the parse is `parseParticipantTerms` and the rules the
 * database holds under the trip lock are `setTripParticipantTerms`.
 */
const participantTermsForm = z.object({
  snorkelerPrice: formValue(),
  riderPrice: formValue(),
  diverSeats: formValue(),
});

/** The requirement switches: on only when the box sent `"on"`. */
const requirementSwitchesForm = z.object({
  requiresNitrox: checkbox(),
  requiresPayment: checkbox(),
  // "Keep this level, even for marked training dives", shown only while the
  // level is still the default.
  keepLevelAsChosen: checkbox(),
});

export const saveParticipantTermsAction = defineAction({
  gate: tripConfigGate,
  bound: tripBound,
  run: async (ctx, _input, tripId) => {
    const back = tripPage(ctx, tripId);
    const s = ctx.session;
    const db = ctx.db;
    const trip = await getTripWithBooked(db, s.user.shopId, tripId);
    if (!trip) return land(back);
    const parsed = parseParticipantTerms(readForm(participantTermsForm, ctx.form), {
      currency: await getShopCurrency(db, s.user.shopId),
      capacity: trip.capacity,
    });
    if (!parsed.ok) return land(back, "participant-terms-invalid");
    const outcome = await setTripParticipantTerms(db, s.user.shopId, tripId, parsed.patch);
    if (!outcome.ok) {
      return outcome.reason === "diver_seats_below_booked"
        ? land(back, "participant-terms-below-booked", {
            extra: { count: outcome.detail.divers },
          })
        : land(back, "participant-terms-invalid");
    }
    return land(back, "participant-terms-saved");
  },
});

export const saveRequirementsAction = defineAction({
  gate: tripConfigGate,
  bound: tripBound,
  input: requirementSwitchesForm,
  run: async (ctx, switches, tripId) => {
    const back = tripPage(ctx, tripId);
    const s = ctx.session;
    const db = ctx.db;
    // Re-derive the course flag server-side rather than trusting a client field:
    // a course session's admission rules are frozen and must not be editable here,
    // and upsertTripRequirements has no independent course check.
    const trip = await getTripWithBooked(db, s.user.shopId, tripId);
    if (trip?.courseId) return land(back, "invalid", { extra: { form: "requirements" } });
    const parsed = requirementsSchema.safeParse(Object.fromEntries(ctx.form));
    if (!parsed.success) return land(back, "invalid", { extra: { form: "requirements" } });
    const specialties = readRequiredSpecialties(ctx.form);
    if (!specialties) return land(back, "invalid", { extra: { form: "requirements" } });
    // A payment gate on an unpriced departure blocks every diver who books it,
    // forever, and nothing ever asks them for money — so this one combination is
    // refused rather than saved and explained afterwards.
    if (paymentGateIsUnclearable(switches.requiresPayment, trip?.priceCents ?? null)) {
      return land(back, "requirements-need-price", { extra: { form: "requirements" } });
    }
    // Who was already blocked, read *before* the write — see the count below.
    const blockedBefore = new Set(
      (await listTripReadiness(db, s.user.shopId, tripId))
        .filter((row) => row.readiness.status === "blocked")
        .map((row) => row.booking.id),
    );
    const saved = await upsertTripRequirements(db, {
      shopId: s.user.shopId,
      tripId,
      requiresWaiver: parsed.data.requiresWaiver === "on",
      minimumCertificationLevel: parsed.data.minimumCertificationLevel,
      requiredSpecialties: specialties,
      requiresNitrox: switches.requiresNitrox,
      requiresPayment: switches.requiresPayment,
      keepLevelAsChosen: switches.keepLevelAsChosen,
    });
    if (!saved) return land(back, "invalid", { extra: { form: "requirements" } });
    // **Who this just blocked.** Readiness is computed live from the trip's current requirement row
    // and the sites it visits, so a tightened gate already reaches every booked diver the moment it
    // is saved — they turn up blocked on Today, the schedule board, the roster, and the manifest
    // without anything here re-checking them.
    const blocked = (await listTripReadiness(db, s.user.shopId, tripId)).filter(
      (row) => row.readiness.status === "blocked" && !blockedBefore.has(row.booking.id),
    ).length;
    return blocked > 0
      ? land(back, "requirements-blocking", { extra: { count: blocked } })
      : land(back, "requirements");
  },
});
