"use server";

/**
 * The departure's Details form, and cancelling or reinstating it. The rest of the About and Details
 * tab is split by what it changes: `series-actions.ts`, `conditions-actions.ts`, `crew-actions.ts`,
 * `terms-actions.ts` and `print-actions.ts`.
 */

import { redirect } from "next/navigation";
import { z } from "zod";
import { cancelDeparture } from "@/db/boarding/aboard-at-sea";
import { publishManifestEvent } from "@/db/boarding/manifest-events";
import { getTripRequirements } from "@/db/boarding/readiness";
import { flushUrgentCrewNotices } from "@/db/crew-and-boats/crew-notices";
import { queueAndAttemptMediaDeletion } from "@/db/platform/media-deletions";
import { getShopById } from "@/db/shop-setup/shops";
import { tripDetailsAreEditable } from "@/db/trips/trip-editability";
import { holdRescheduleNotice } from "@/db/trips/trip-rescheduled";
import {
  editTripSection,
  getTripWithBooked,
  listTripScheduleDays,
  reinstateTrip,
  type TripPatch,
  type UpdateTripOutcome,
} from "@/db/trips/trips";
import { getBoatById } from "@/features/crew-and-boats/boats";
import { checkbox, formValue, readForm } from "@/features/platform/form-parse";
import { type ActionContext, defineAction, land } from "@/features/platform/server-action";
import { getTripLens } from "@/features/trips/trip-lenses";
import { parseWetsuitThicknessMm } from "@/lib/gear/gear";
import { minorToMajor } from "@/lib/money/money";
import { noticeUrl } from "@/lib/platform/staff-notices";
import { deleteStoredImage, storeArrivalImage } from "@/lib/platform/storage";
import { DIVE_MODES } from "@/lib/sites/diver-planning";
import { nowDate } from "@/lib/time/clock";
import { toDateInputValue, toTimeInputValue, utcToWallTime } from "@/lib/time/zoned";
import { perDiverBookingPriceCents } from "@/lib/training/courses";
import { meetingPointMoved, meetingPointOfRows } from "@/lib/trips/meeting-point";
import {
  MAX_DECISION_HOURS,
  MAX_MINIMUM_BOOKINGS,
  MIN_DECISION_HOURS,
} from "@/lib/trips/minimum-seats";
import { laterHoursFromForm, MAX_TRIP_DAYS, MIN_TRIP_DAYS } from "@/lib/trips/trip-days";
import {
  firstOfferedDiveMode,
  shopOffersDiveMode,
  tripDetailsPatch,
} from "@/lib/trips/trip-details";
import { MAX_COURSE_DIVES } from "@/lib/trips/trip-dive-limits";
import { tripDiveDraftsFromForm } from "@/lib/trips/trip-dives";
import {
  DEPARTURE_SECTION_FIELDS,
  type DepartureDetailsSection,
  departureSectionForm,
  departureSectionPatch,
  isDepartureDetailsSection,
} from "./departure-detail-sections";
import { tripBound, tripConfigGate, tripPage } from "./trip-config";

const detailsSchema = z.object({
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500),
  // Where this departure meets, when it isn't the shop's own front door.
  meetingPointLabel: z.string().trim().max(120),
  meetingPointAddress: z.string().trim().max(200),
  // Public, practical arrival guidance.
  arrivalLandmark: z.string().trim().max(300).optional(),
  arrivalParkingNote: z.string().trim().max(300).optional(),
  arrivalTransitNote: z.string().trim().max(300).optional(),
  arrivalLookFor: z.string().trim().max(300).optional(),
  arrivalFirstInteraction: z.string().trim().max(300).optional(),
  date: z.string(),
  startTime: z.string(),
  endTime: z.string(),
  capacity: z.coerce.number().int().min(1).max(60),
  plannedDives: z.coerce.number().int().min(1).max(MAX_COURSE_DIVES),
  // **The departure's own three** stay editable: "the boat that was going to run this is in for
  // service" is the commonest real edit, and `deleteTrip` refuses a departure carrying bookings.
  diveMode: z.enum(DIVE_MODES).optional(),
  boatId: z.preprocess((value) => (value === "" ? undefined : value), z.uuid().optional()),
  // The shop's own word for this kind of day (ADR 20260904-reef-all-the-way-down, decision 2).
  lensId: z.preprocess((value) => (value === "" ? undefined : value), z.uuid().optional()),
  isPrivate: z.preprocess((value) => value === "on", z.boolean()),
  // The shop's own divemaster target stops applying to this departure.
  selfGuided: z.preprocess((value) => value === "on", z.boolean()),
  // The dives went past no-decompression limits: the recap then says nothing
  // about flying (H-20260916-may-diveday-assert-about). Nothing else reads it.
  exceedsNoDecoLimits: z.preprocess((value) => value === "on", z.boolean()),
  // Lunch is served aboard: the Day-of form then asks each diver for a lunch
  // preference, and Prep and the paper day say it.
  lunchAboard: z.preprocess((value) => value === "on", z.boolean()),
  // The wetsuit the boat is running today: whole millimetres, or "" for not said.
  wetsuitThicknessMm: z
    .string()
    .trim()
    .max(2)
    .refine((value) => value === "" || parseWetsuitThicknessMm(value) !== null)
    .optional(),
  // How many consecutive days this departure meets on (src/lib/trips/trip-days.ts).
  dayCount: z.preprocess(
    (value) => (value === "" || value === undefined ? MIN_TRIP_DAYS : value),
    z.coerce.number().int().min(MIN_TRIP_DAYS).max(MAX_TRIP_DAYS),
  ),
  priceDollars: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.coerce.number().nonnegative().finite().optional(),
  ),
  depositDollars: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.coerce.number().nonnegative().finite().optional(),
  ),
  cancellationWindowHours: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.coerce.number().int().min(0).max(720).optional(),
  ),
  // The head count this departure needs to run, and when the call is made.
  minimumBookings: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.coerce.number().int().min(1).max(MAX_MINIMUM_BOOKINGS).optional(),
  ),
  minimumDecisionHours: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.coerce.number().int().min(MIN_DECISION_HOURS).max(MAX_DECISION_HOURS).optional(),
  ),
});

/** A trip-save refusal's `?notice=` code. */
const UPDATE_TRIP_NOTICE: Record<Extract<UpdateTripOutcome, { ok: false }>["reason"], string> = {
  invalid: "invalid",
  not_found: "invalid",
  finished: "details-finished",
  stale_safety_record: "safety-record-stale",
  boat_out_of_service: "boat-out-of-service",
  capacity_below_booked: "capacity-below-booked",
  boat_not_found: "boat-not-found",
  capacity_above_certificate: "capacity-above-certificate",
  planned_dives_below_history: "planned-dives-below-history",
  meeting_day_has_roll_call: "meeting-day-has-roll-call",
};

/** Actual decompression evidence may be corrected without reopening any plan field. */
export const correctDiveSafetyRecord = defineAction({
  gate: tripConfigGate,
  bound: tripBound,
  run: async (ctx, _input, tripId) => {
    const s = ctx.session;
    const back = tripPage(ctx, tripId);
    const parsed = readForm(
      z.object({
        exceedsNoDecoLimits: checkbox(),
        expectedExceedsNoDecoLimits: z.enum(["yes", "no"]),
      }),
      ctx.form,
    );
    const outcome = await editTripSection(
      ctx.db,
      s.user.shopId,
      tripId,
      {
        exceedsNoDecoLimits: parsed.exceedsNoDecoLimits,
        changeActorPersonId: s.user.personId,
      },
      { expectedExceedsNoDecoLimits: parsed.expectedExceedsNoDecoLimits === "yes" },
    );
    if (!outcome.ok)
      return land(
        back,
        outcome.reason === "stale_safety_record" ? "safety-record-stale" : "invalid",
        { extra: { form: "safety-record" } },
      );
    const flySafe = outcome.flySafe;
    const savedNotice =
      flySafe === "failed"
        ? "saved-fly-safe-failed"
        : flySafe && flySafe.unreached.length > 0
          ? "saved-fly-safe-unreached"
          : "saved";
    return land(back, savedNotice, {
      extra: {
        view: "edit",
        form: "safety-record",
        ...(flySafe && flySafe !== "failed" && flySafe.unreached.length > 0
          ? { count: flySafe.unreached.length }
          : {}),
      },
    });
  },
});

/** One section of the Details tab: the departure and which section the form edits. */
const sectionBound = z.object({ tripId: z.string(), section: z.string() });

export const saveDetailsSection = defineAction({
  gate: tripConfigGate,
  bound: sectionBound,
  run: async (ctx, _input, { tripId, section }) => {
    if (!isDepartureDetailsSection(section))
      return land(tripPage(ctx, tripId), "invalid", { extra: { form: "details" } });
    return saveDepartureDetails(ctx, tripId, departureSectionForm(section, ctx.form), section);
  },
});

const SECTION_SCHEMAS = {
  departure: detailsSchema.pick({ title: true, description: true, lensId: true }),
  plan: detailsSchema.pick({
    plannedDives: true,
    wetsuitThicknessMm: true,
    exceedsNoDecoLimits: true,
    lunchAboard: true,
  }),
  meeting: detailsSchema.pick({
    meetingPointLabel: true,
    meetingPointAddress: true,
    arrivalLandmark: true,
    arrivalParkingNote: true,
    arrivalTransitNote: true,
    arrivalLookFor: true,
    arrivalFirstInteraction: true,
  }),
  timing: detailsSchema.pick({ date: true, startTime: true, endTime: true, dayCount: true }),
  booking: detailsSchema.pick({
    capacity: true,
    priceDollars: true,
    depositDollars: true,
    cancellationWindowHours: true,
    minimumBookings: true,
    minimumDecisionHours: true,
    isPrivate: true,
  }),
  boat: detailsSchema.pick({ diveMode: true, boatId: true, selfGuided: true }),
};

type DetailsInput = z.output<typeof detailsSchema>;
type StoredTrip = NonNullable<Awaited<ReturnType<typeof getTripWithBooked>>>;
type StoredShop = NonNullable<Awaited<ReturnType<typeof getShopById>>>;

function storedDetails(
  tripNow: StoredTrip,
  days: Awaited<ReturnType<typeof listTripScheduleDays>>,
  shopNow: StoredShop,
  section: DepartureDetailsSection,
) {
  const start = utcToWallTime(tripNow.startsAt, shopNow.timezone);
  const end = utcToWallTime(days[0]?.endsAt ?? tripNow.endsAt, shopNow.timezone);
  const money = (value: number | null) =>
    value === null ? "" : String(minorToMajor(value, shopNow.currency));
  return {
    title: tripNow.title,
    description: tripNow.description ?? "",
    meetingPointLabel: tripNow.meetingPointLabel ?? "",
    meetingPointAddress: tripNow.meetingPointAddress ?? "",
    date: toDateInputValue(start),
    startTime: toTimeInputValue(start),
    endTime: toTimeInputValue(end),
    dayCount: days.length || 1,
    capacity: tripNow.capacity,
    plannedDives: tripNow.plannedDives,
    priceDollars: money(tripNow.priceCents),
    depositDollars: money(tripNow.depositCents),
    cancellationWindowHours: tripNow.cancellationWindowHours ?? "",
    minimumBookings: tripNow.minimumBookings ?? "",
    minimumDecisionHours: tripNow.minimumDecisionHours ?? "",
    ...Object.fromEntries(
      (["isPrivate", "selfGuided", "exceedsNoDecoLimits", "lunchAboard"] as const)
        .filter((key) => !new Set<string>(DEPARTURE_SECTION_FIELDS[section]).has(key))
        .map((key) => [key, tripNow[key] ? "on" : ""]),
    ),
  };
}

/**
 * **The hull this departure will sail on after the edit**: the one just submitted, or the one
 * already stored when the form did not carry the field.
 */
async function hullAfterEdit(
  ctx: ActionContext,
  shopNow: StoredShop,
  tripNow: StoredTrip,
  { diveMode, boatId }: DetailsInput,
  hasBoatSelector: boolean,
) {
  const patchDiveMode = diveMode ?? (hasBoatSelector ? tripNow.diveMode : undefined);
  const nextMode = patchDiveMode
    ? shopOffersDiveMode(shopNow, patchDiveMode)
      ? patchDiveMode
      : firstOfferedDiveMode(shopNow)
    : tripNow.diveMode;
  const nextBoatId =
    nextMode === "boat" ? (hasBoatSelector ? (boatId ?? null) : tripNow.boatId) : null;
  return {
    diveMode: patchDiveMode,
    boatId: nextBoatId,
    boat: nextBoatId ? await getBoatById(ctx.db, ctx.session.user.shopId, nextBoatId) : null,
  };
}

function detailsPatchFor(
  input: DetailsInput,
  terms: Extract<ReturnType<typeof tripDetailsPatch>, { ok: true }>["patch"],
  {
    arrivalPhotoUrl,
    dives,
    actorPersonId,
  }: {
    arrivalPhotoUrl: string | null | undefined;
    dives: TripPatch["dives"];
    actorPersonId: string;
  },
): TripPatch {
  return {
    title: input.title,
    description: input.description || undefined,
    meetingPointLabel: input.meetingPointLabel || null,
    meetingPointAddress: input.meetingPointAddress || null,
    ...(input.arrivalLandmark === undefined
      ? {}
      : { arrivalLandmark: input.arrivalLandmark || null }),
    ...(input.arrivalParkingNote === undefined
      ? {}
      : { arrivalParkingNote: input.arrivalParkingNote || null }),
    ...(input.arrivalTransitNote === undefined
      ? {}
      : { arrivalTransitNote: input.arrivalTransitNote || null }),
    ...(input.arrivalLookFor === undefined ? {} : { arrivalLookFor: input.arrivalLookFor || null }),
    ...(input.arrivalFirstInteraction === undefined
      ? {}
      : { arrivalFirstInteraction: input.arrivalFirstInteraction || null }),
    ...(arrivalPhotoUrl === undefined ? {} : { arrivalPhotoUrl }),
    changeActorPersonId: actorPersonId,
    startsAt: terms.startsAt,
    // The whole departure, first day's departure to last day's return.
    endsAt: terms.endsAt,
    scheduleDays: terms.scheduleDays,
    capacity: input.capacity,
    plannedDives: input.plannedDives,
    diveMode: terms.diveMode,
    boatId: terms.boatId,
    // An empty select clears the word, which is why this is `?? null` rather
    // than the `undefined`-means-untouched shape the fields above use.
    lensId: input.lensId ?? null,
    isPrivate: input.isPrivate,
    selfGuided: input.selfGuided,
    exceedsNoDecoLimits: input.exceedsNoDecoLimits,
    lunchAboard: input.lunchAboard,
    wetsuitThicknessMm:
      input.wetsuitThicknessMm === undefined
        ? undefined
        : parseWetsuitThicknessMm(input.wetsuitThicknessMm),
    priceCents: terms.priceCents,
    depositCents: terms.depositCents,
    cancellationWindowHours: terms.cancellationWindowHours,
    minimumBookings: terms.minimumBookings,
    minimumDecisionHours: terms.minimumDecisionHours,
    dives,
  };
}

async function saveDepartureDetails(
  ctx: ActionContext,
  tripId: string,
  formData: FormData,
  section: DepartureDetailsSection,
) {
  const s = ctx.session;
  const back = tripPage(ctx, tripId);
  const dbi = ctx.db;
  const shopNow = await getShopById(dbi, s.user.shopId);
  const tripNow = await getTripWithBooked(dbi, s.user.shopId, tripId);
  if (!shopNow || !tripNow) redirect(noticeUrl(back, "invalid", { form: section }));
  if (!(await tripDetailsAreEditable(dbi, s.user.shopId, tripId)))
    redirect(noticeUrl(back, "details-finished", { form: section }));
  if (!SECTION_SCHEMAS[section].safeParse(Object.fromEntries(formData)).success)
    redirect(noticeUrl(back, "invalid", { form: section }));
  const days = await listTripScheduleDays(dbi, s.user.shopId, tripId);
  const parsed = detailsSchema.safeParse({
    ...storedDetails(tripNow, days, shopNow, section),
    ...Object.fromEntries(formData),
  });
  if (!parsed.success) redirect(noticeUrl(back, "invalid", { form: section }));
  const input = parsed.data;
  const hull = await hullAfterEdit(ctx, shopNow, tripNow, input, formData.has("boatId"));
  // The same tenant rule the hull above obeys: a lens id arriving on this form has to be one of
  // *this* shop's live words, or the select becomes a cross-tenant door.
  if (input.lensId && !(await getTripLens(dbi, s.user.shopId, input.lensId))) {
    redirect(noticeUrl(back, "invalid", { form: section }));
  }
  // Read for one rule only: clearing the price off a departure that demands payment leaves a gate
  // nobody can clear.
  const gate = await getTripRequirements(dbi, s.user.shopId, tripId);
  // One pipeline, shared with the board's add panel (`src/lib/trips/trip-details.ts`).
  const laterDates = z.array(z.string()).safeParse(formData.getAll("meetingDate"));
  if (!laterDates.success) redirect(noticeUrl(back, "invalid", { form: section }));
  // Each later day's own hours; none is day one's on every day.
  const laterHours = laterHoursFromForm(
    formData.getAll("meetingStart"),
    formData.getAll("meetingEnd"),
  );
  if (!laterHours) redirect(noticeUrl(back, "invalid", { form: section }));
  const courseOwnsPrice = tripNow.course !== null && tripNow.course.priceCents !== null;
  const details = tripDetailsPatch(
    {
      date: input.date,
      startTime: input.startTime,
      endTime: input.endTime,
      dayCount: input.dayCount,
      laterDates: laterDates.data,
      laterHours,
      // A catalog-priced course owns its full enrollment amount. Ignore any
      // stale or forged trip fee and clear it from this departure on save.
      priceDollars: courseOwnsPrice ? undefined : input.priceDollars,
      paymentGatePriceCents: courseOwnsPrice
        ? perDiverBookingPriceCents(tripNow, tripNow.course)
        : undefined,
      depositDollars: input.depositDollars,
      cancellationWindowHours: input.cancellationWindowHours,
      minimumBookings: input.minimumBookings,
      minimumDecisionHours: input.minimumDecisionHours,
      capacity: input.capacity,
      // The hull the edit is *moving to*, so a swap to a smaller boat is caught against the boat it
      // will actually sail on rather than the one it is leaving.
      boatCapacity: hull.boat?.capacity ?? null,
      // And its certificate (H-20261009-certificate-caps-seats): no seat above it is sold.
      boatCertifiedPassengers: hull.boat?.certifiedPassengers ?? null,
      // Its yard window is asked in the write, under the window's lock, of the
      // days the departure will really hold (`updateTripRecord`).
      diveMode: hull.diveMode,
      boatId: hull.boatId,
      requiresPayment: gate?.requiresPayment ?? false,
    },
    shopNow,
  );
  if (!details.ok) redirectDetailsRefusal(back, details, section);
  const dives = tripDiveDraftsFromForm(formData, input.plannedDives);
  const photo = await arrivalPhotoChange(formData, back, section);
  const previousArrivalPhotoUrl = tripNow.arrivalPhotoUrl;
  const patch = detailsPatchFor(input, details.patch, {
    arrivalPhotoUrl: photo.nextUrl,
    dives,
    actorPersonId: s.user.personId,
  });
  if (!formData.has("lensId")) delete patch.lensId;
  const outcome = await editTripSection(
    dbi,
    s.user.shopId,
    tripId,
    departureSectionPatch(section, patch),
    { captureRescheduleStart: true },
  );
  if (!outcome.ok) {
    await photo.discardUpload();
    redirectUpdateRefusal(back, outcome, section);
  }
  if (
    photo.nextUrl !== undefined &&
    previousArrivalPhotoUrl &&
    previousArrivalPhotoUrl !== photo.nextUrl
  ) {
    await queueAndAttemptMediaDeletion(dbi, {
      shopId: s.user.shopId,
      kind: "arrival_photo",
      url: previousArrivalPhotoUrl,
    });
  }
  // **A retime tells the divers**, the same held send the board's move takes, and says where too
  // when the meeting point moved in the same save.
  const placeMoved =
    section === "meeting" &&
    meetingPointMoved(
      meetingPointOfRows(shopNow, tripNow),
      meetingPointOfRows(shopNow, {
        meetingPointLabel: input.meetingPointLabel || null,
        meetingPointAddress: input.meetingPointAddress || null,
        arrivalLandmark: null,
        arrivalParkingNote: null,
      }),
    );
  const timeMoved = outcome.startMoved;
  const notice =
    timeMoved || placeMoved
      ? await holdRescheduleNotice(dbi, {
          shopId: s.user.shopId,
          tripId,
          movedFrom: tripNow.startsAt,
          meetingPointMoved: placeMoved,
          actorPersonId: s.user.personId,
        })
      : null;
  // The save sent any fly-safe corrections it owed (`editTripSection`); one
  // that reached nobody, or threw, is said here, never as a failed save.
  const saved = savedDepartureNotice(outcome);
  return land(back, saved.notice, {
    extra: {
      view: "edit",
      form: section,
      ...(notice ? { held: notice.id, tell: notice.told } : {}),
      ...(saved.count ? { count: saved.count } : {}),
    },
  });
}

function savedDepartureNotice({
  flySafe,
  gearReleased,
}: Pick<Extract<UpdateTripOutcome, { ok: true }>, "flySafe" | "gearReleased">): {
  notice: "saved" | "saved-fly-safe-failed" | "saved-fly-safe-unreached" | "saved-gear-released";
  count?: number;
} {
  if (flySafe === "failed") return { notice: "saved-fly-safe-failed" };
  if (flySafe && flySafe.unreached.length > 0)
    return { notice: "saved-fly-safe-unreached", count: flySafe.unreached.length };
  if (gearReleased > 0) return { notice: "saved-gear-released", count: gearReleased };
  return { notice: "saved" };
}

/** The Details form's refusal from `tripDetailsPatch`, as its notice. */
function redirectDetailsRefusal(
  back: string,
  details: Extract<ReturnType<typeof tripDetailsPatch>, { ok: false }>,
  section: DepartureDetailsSection,
): never {
  if (details.reason === "end_before_start")
    redirect(noticeUrl(back, "end-before-start", { form: section }));
  if (details.reason === "days_out_of_order") {
    redirect(noticeUrl(back, "days-out-of-order", { form: section }));
  }
  if (details.reason === "price_required_by_gate") {
    redirect(noticeUrl(back, "price-required-by-gate", { form: section }));
  }
  if (details.reason === "capacity_above_certificate") {
    redirect(
      noticeUrl(back, "capacity-above-certificate", {
        count: details.limit,
        form: section,
      }),
    );
  }
  redirect(noticeUrl(back, "invalid", { form: section }));
}

/**
 * The arrival photo the form asks for: a new upload stored now, a removal, or no change (`nextUrl`
 * undefined).
 */
const arrivalPhotoForm = z.object({ arrivalPhoto: formValue(), removeArrivalPhoto: checkbox() });

async function arrivalPhotoChange(
  formData: FormData,
  back: string,
  section: DepartureDetailsSection,
) {
  let uploadedUrl: string | undefined;
  const { arrivalPhoto, removeArrivalPhoto: remove } = readForm(arrivalPhotoForm, formData);
  if (arrivalPhoto instanceof File && arrivalPhoto.size > 0) {
    const stored = await storeArrivalImage({
      filename: arrivalPhoto.name,
      contentType: arrivalPhoto.type,
      bytes: await arrivalPhoto.arrayBuffer(),
    });
    if (stored.status !== "stored") {
      redirect(noticeUrl(back, "arrival-photo-failed", { form: section }));
    }
    uploadedUrl = stored.url;
  }
  return {
    nextUrl: uploadedUrl ?? (remove ? null : undefined),
    discardUpload: async () => {
      if (uploadedUrl) await deleteStoredImage(uploadedUrl);
    },
  };
}

/** `editTripSection`'s refusal, as its notice. */
function redirectUpdateRefusal(
  back: string,
  outcome: Extract<UpdateTripOutcome, { ok: false }>,
  section: DepartureDetailsSection,
): never {
  // Two of the three refusals carry a number into the banner ("4 divers are already booked"), which
  // is why this is a ladder over a plain table lookup — but the code itself comes from one.
  if (outcome.reason === "boat_out_of_service") {
    // The first yard day, which need not be the day it leaves.
    redirect(noticeUrl(back, "boat-out-of-service", { on: outcome.on, form: section }));
  }
  if (outcome.reason === "capacity_above_certificate") {
    redirect(
      noticeUrl(back, "capacity-above-certificate", {
        count: outcome.detail.limit,
        form: section,
      }),
    );
  }
  if (outcome.reason === "capacity_below_booked") {
    redirect(
      noticeUrl(back, UPDATE_TRIP_NOTICE[outcome.reason], {
        count: outcome.detail.bookedCount,
        form: section,
      }),
    );
  }
  if (outcome.reason === "planned_dives_below_history") {
    redirect(
      noticeUrl(back, UPDATE_TRIP_NOTICE[outcome.reason], {
        count: outcome.detail.recordedDiveCount,
        form: section,
      }),
    );
  }
  if (outcome.reason === "meeting_day_has_roll_call") {
    redirect(
      noticeUrl(back, UPDATE_TRIP_NOTICE[outcome.reason], {
        count: outcome.detail.dayNumber,
        form: section,
      }),
    );
  }
  redirect(noticeUrl(back, "invalid", { form: section }));
}

export const cancelTripAction = defineAction({
  gate: "staff",
  bound: tripBound,
  run: async (ctx, _input, tripId) => {
    const back = tripPage(ctx, tripId);
    // A single trip's cancellation is the crew's weather go/no-go call (glossary): the on-water
    // lead must be able to take today's charter off the board so divers are notified.
    const s = ctx.session;
    const db = ctx.db;
    // Never while the boat may be on the water (`cancelDeparture`): a missing
    // diver would drop off Today and the shore alert.
    const outcome = await cancelDeparture(db, s.user.shopId, tripId, nowDate(), {
      actorPersonId: s.user.personId,
    });
    if (!outcome.ok) {
      return outcome.reason === "trip_departed"
        ? land(back, "cancel-underway")
        : land(back, "invalid", { extra: { form: "lifecycle" } });
    }
    // Its crew hear it is off now, not on the hour (ADR 20261009-crew-hear-about-their-boats).
    await flushUrgentCrewNotices(db, { shopId: s.user.shopId, tripIds: [tripId] });
    await publishManifestEvent(db, s.user.shopId, tripId);
    return land(back, "cancelled");
  },
});

export const reinstateTripAction = defineAction({
  gate: tripConfigGate,
  bound: tripBound,
  run: async (ctx, _input, tripId) => {
    const back = tripPage(ctx, tripId);
    const s = ctx.session;
    // Status and minimum in one statement. Putting a departure back **is** the
    // shop saying "run it anyway", so the minimum it was cancelled under is
    // spent — and the two writes cannot be separate, or a sweep landing between
    // them would see a scheduled, still-short departure carrying its old minimum
    // and cancel it straight back out from under the staffer (ADR
    // 20260813-minimum-head-count-departures). A trip reinstated after an
    // ordinary cancellation had no minimum to clear, so this is the same
    // statement either way rather than a branch.
    const outcome = await reinstateTrip(ctx.db, {
      shopId: s.user.shopId,
      tripId,
      actorPersonId: s.user.personId,
    });
    // Its hull went to the yard meanwhile: the notice names the
    // day, so the desk moves the departure or swaps the boat first.
    if (!outcome.ok && outcome.reason === "boat_out_of_service") {
      return land(back, "reinstate-boat-out-of-service", { extra: { on: outcome.on } });
    }
    if (!outcome.ok && outcome.reason === "over_certificate") {
      return land(back, "reinstate-over-certificate", { extra: { count: outcome.over } });
    }
    await flushUrgentCrewNotices(ctx.db, { shopId: s.user.shopId, tripIds: [tripId] });
    return land(back, "reinstated");
  },
});
