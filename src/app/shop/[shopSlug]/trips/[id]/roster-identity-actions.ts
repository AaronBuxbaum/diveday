"use server";

import { z } from "zod";
import { confirmBookingIdentity, splitBookingIdentity } from "@/db/bookings/bookings";
import { applyPaidRentalKindsToFit } from "@/db/gear/rental-fit";
import {
  type IdentityReleaseOutcome,
  sendReleasesOnceIdentityKnown,
} from "@/db/waivers/waiver-issue";
import { recordBookingEmergencyContact } from "@/db/waivers/waivers";
import { repointHeldBooking } from "@/features/people/identity-repoint";
import { checkbox, text } from "@/features/platform/form-parse";
import { defineAction, land } from "@/features/platform/server-action";
import { emergencyContactSchema } from "@/lib/messages/contact";
import { blankableDiverEmailSchema, diverPhoneSchema } from "@/lib/people/person-fields";
import { noticeUrl } from "@/lib/platform/staff-notices";
import { uuidParam } from "@/lib/platform/uuid";
import { requireRosterBooking } from "./roster-booking";
import { tripBound, tripPage } from "./trip-config";

const confirmIdentityForm = z.object({
  bookingId: text(),
  heldContact: text(),
  applyPaidGear: checkbox(),
});

const splitIdentityForm = z.object({
  bookingId: text(),
  email: text(),
  phone: text(),
  fullName: text(),
  dateOfBirth: text(),
  adultAttested: checkbox("yes"),
  sameNameSeatIds: text(),
});

const repointIdentityForm = z.object({
  bookingId: text(),
  toPersonId: text(),
  sameNameSeatIds: text(),
});

const rosterBookingForm = z.object({ bookingId: text() });

/**
 * Staff confirm a flagged booking is the person it was attached to (H-20260724-one-person-per-email),
 * clearing the `identity_unconfirmed` readiness blocker. Same shop-scoped
 * session gate as every roster action; a no-op on an already-clear booking
 * still settles cleanly so a double-tap is harmless.
 *
 * Open to every staff role, and what carries that is the trail
 * `confirmBookingIdentity` writes under this staffer's name — see its docblock
 * for what the tap hands over and why the role list stays where it is.
 */
export const confirmDiverIdentityAction = defineAction({
  gate: "staff",
  bound: tripBound,
  input: confirmIdentityForm,
  run: async (ctx, form, tripId) => {
    const back = tripPage(ctx, tripId);
    const s = ctx.session;
    const { bookingId } = form;
    if (!uuidParam(bookingId)) return land(back);
    const db = ctx.db;
    await requireRosterBooking(db, s.user.shopId, tripId, bookingId, back);
    // Which emergency contact stands, when the seat's and the record's differ
    // (dive-domain review H3); anything else posted is no answer.
    const heldContactPosted = form.heldContact;
    const heldContact =
      heldContactPosted === "use_held" || heldContactPosted === "keep_record"
        ? heldContactPosted
        : undefined;
    const confirmed = await confirmBookingIdentity(db, {
      shopId: s.user.shopId,
      bookingId,
      actorPersonId: s.user.personId,
      heldContact,
    });
    if (confirmed === "contact_differs")
      return land(back, "identity-contact-differs", { extra: { bid: bookingId } });
    if (!confirmed) return land(back, "invalid", { extra: { bid: bookingId } });
    // The gear this seat paid for at checkout waited on the booking while it was
    // held (`paid_rental_kinds`); the staffer's tick carries it to the fit, which
    // is a standing record, so it is theirs to decline.
    if (form.applyPaidGear) {
      await applyPaidRentalKindsToFit(db, { shopId: s.user.shopId, bookingId });
    }
    // A held seat was sent no release; now that the desk knows
    // who it is, it goes out the way a join's does, unless their signature
    // already covers it, and the notice says where it got to.
    const release = await sendReleasesOnceIdentityKnown(db, s.user.shopId, [bookingId]);
    return land(back, IDENTITY_RELEASE_NOTICE.confirmed[release], { extra: { bid: bookingId } });
  },
});

/**
 * Staff answer "different person" to a held seat (H-20260724-one-person-per-email): the booking leaves
 * the matched diver's record and becomes a new diver of its own. The other
 * door onto the same question as {@link confirmDiverIdentityAction}; the write
 * and its trail are `splitBookingIdentity`'s.
 */
export const splitDiverIdentityAction = defineAction({
  gate: "staff",
  bound: tripBound,
  input: splitIdentityForm,
  run: async (ctx, form, tripId) => {
    const back = tripPage(ctx, tripId);
    const s = ctx.session;
    const { bookingId } = form;
    if (!uuidParam(bookingId)) return land(back);
    const db = ctx.db;
    await requireRosterBooking(db, s.user.shopId, tripId, bookingId, back);
    // Who the new diver is, beyond a name. The email is checked
    // for shape here; whether another record holds it is the writer's call.
    const email = blankableDiverEmailSchema.safeParse(form.email.trim());
    const phone = diverPhoneSchema.safeParse(form.phone);
    if (!email.success || !phone.success) {
      return land(back, email.success ? "invalid" : "identity-split-email-invalid", {
        extra: {
          bid: bookingId,
        },
      });
    }
    const split = await splitBookingIdentity(db, {
      shopId: s.user.shopId,
      bookingId,
      actorPersonId: s.user.personId,
      fullName: form.fullName,
      dateOfBirth: form.dateOfBirth,
      adultAttested: form.adultAttested,
      email: email.data,
      phone: phone.data,
      // The bookings the ticked box named. Only ids; the writer moves only those
      // that are still the same guess and still movable.
      sameNameSeatIds: form.sameNameSeatIds.split(",").filter((id) => uuidParam(id)),
    });
    if (!split.ok) {
      return land(back, SPLIT_REFUSAL_NOTICE[split.reason], { extra: { bid: bookingId } });
    }
    // The new diver's fit is empty and the gear is what this seat paid for, so
    // it goes straight on: otherwise it would leave the rack the moment the
    // seat stopped being held.
    await applyPaidRentalKindsToFit(db, { shopId: s.user.shopId, bookingId });
    // Every seat that moved is its own diver's now, and was sent no release
    // while it was held: each goes out the way a join's does.
    const release = await sendReleasesOnceIdentityKnown(db, s.user.shopId, split.seatIds);
    return land(back, IDENTITY_RELEASE_NOTICE.split[release], { extra: { bid: bookingId } });
  },
});

/**
 * Staff answer "another diver on file" to a seat held because two divers share
 * its name: the seat moves to the namesake the staffer picked and
 * **stays held**, so "Same person" is still asked of the new match. The write,
 * its refusals and its trail are `repointHeldBooking`'s; no release goes out,
 * because nobody is confirmed yet.
 */
export const repointDiverIdentityAction = defineAction({
  gate: "staff",
  bound: tripBound,
  input: repointIdentityForm,
  run: async (ctx, form, tripId) => {
    const back = tripPage(ctx, tripId);
    const s = ctx.session;
    const { bookingId, toPersonId } = form;
    if (!uuidParam(bookingId)) return land(back);
    if (!uuidParam(toPersonId)) return land(back, "invalid", { extra: { bid: bookingId } });
    const db = ctx.db;
    await requireRosterBooking(db, s.user.shopId, tripId, bookingId, back);
    const moved = await repointHeldBooking(db, {
      shopId: s.user.shopId,
      bookingId,
      actorPersonId: s.user.personId,
      toPersonId,
      sameNameSeatIds: form.sameNameSeatIds.split(",").filter((id) => uuidParam(id)),
    });
    return land(
      back,
      moved.ok
        ? moved.flySafeFollowUp
          ? "identity-repointed-fly-safe"
          : "identity-repointed"
        : REPOINT_REFUSAL_NOTICE[moved.reason],
      {
        extra: {
          bid: bookingId,
        },
      },
    );
  },
});

/** Which notice each refused re-point lands on (`repointHeldBooking`). */
const REPOINT_REFUSAL_NOTICE = {
  not_held: "invalid",
  person_unavailable: "identity-repoint-unavailable",
  medical_hold: "identity-repoint-medical-hold",
  already_on_departure: "identity-repoint-already-booked",
  departure_closed: "identity-departure-closed",
} as const satisfies Record<
  Extract<Awaited<ReturnType<typeof repointHeldBooking>>, { ok: false }>["reason"],
  string
>;

/**
 * Which notice confirm and split land on, by what sending the owed release
 * came to (`sendReleasesOnceIdentityKnown`). A release that reached nobody
 * reads as the row's to hand over, on this device or on paper.
 */
const IDENTITY_RELEASE_NOTICE = {
  confirmed: {
    not_needed: "identity-confirmed",
    sent: "identity-confirmed-waiver-sent",
    ready: "identity-confirmed-waiver-ready",
    failed: "new-waiver-failed",
  },
  split: {
    not_needed: "identity-split",
    sent: "identity-split-waiver-sent",
    ready: "identity-split-waiver-ready",
    failed: "new-waiver-failed",
  },
} as const satisfies Record<"confirmed" | "split", Record<IdentityReleaseOutcome, string>>;

/** Which notice each refused split lands on (`splitBookingIdentity`). */
const SPLIT_REFUSAL_NOTICE = {
  not_held: "invalid",
  name_required: "invalid",
  medical_hold: "identity-medical-hold",
  date_of_birth_required: "identity-split-dob-required",
  date_of_birth_invalid: "identity-split-dob-invalid",
  age_unstated: "identity-split-age-unstated",
  email_in_use: "identity-split-email-in-use",
  held_contact_conflict: "identity-split-contact-conflict",
  departure_closed: "identity-departure-closed",
} as const satisfies Record<
  Extract<Awaited<ReturnType<typeof splitBookingIdentity>>, { ok: false }>["reason"],
  string
>;

/**
 * Staff record (or correct) a diver's emergency contact straight from the
 * roster — the fallback for a diver who never filled it in themselves, and
 * the field Today's "ask at the counter" nudge lands on. Writes through the same
 * `recordBookingEmergencyContact` the diver-facing /ready and /waivers capture
 * uses, so there is exactly one write path regardless of who fills it in.
 * Prints on the manifest — safety-adjacent, hence the shop-scoped booking
 * lookup inside `recordBookingEmergencyContact` rather than trusting the
 * `bookingId` field alone, and a blank submission is reported distinctly from
 * a genuine failure rather than silently landing on the same "invalid" notice.
 */
export const saveRosterEmergencyContactAction = defineAction({
  gate: "staff",
  bound: tripBound,
  input: rosterBookingForm,
  run: async (ctx, { bookingId }, tripId) => {
    const back = tripPage(ctx, tripId);
    const s = ctx.session;
    const parsed = emergencyContactSchema.safeParse(Object.fromEntries(ctx.form));
    if (!parsed.success) return land(back, "invalid");
    const dbi = ctx.db;
    await requireRosterBooking(dbi, s.user.shopId, tripId, bookingId, noticeUrl(back, "invalid"));
    const name = (parsed.data.emergencyContactName ?? "").trim();
    const phone = (parsed.data.emergencyContactPhone ?? "").trim();
    await recordBookingEmergencyContact(dbi, {
      shopId: s.user.shopId,
      bookingId,
      name,
      phone,
      actor: "staff",
    });
    // A contact is only usable with a reachable number, and the writer holds
    // that line for every surface (`readEmergencyContact`): a name without a
    // number wrote nothing at all, rather than landing the new name on the
    // contact's old phone. So this notice reports a refusal, not a half-save.
    const complete = Boolean(name && phone);
    return land(back, complete ? "contact-saved" : "contact-incomplete", {
      extra: { bid: bookingId },
    });
  },
});
