"use server";

import { z } from "zod";
import { canPersonConfigureTrips } from "@/db/accounts/authz";
import type { AppDb } from "@/db/client";
import { recordShopActivity } from "@/db/day/shop-activity";
import type { getShopById } from "@/db/shop-setup/shops";
import { holdRescheduleNotice } from "@/db/trips/trip-rescheduled";
import {
  createTripOrRefusal,
  createTripSeriesOrRefusal,
  deleteTrip,
  duplicateTripOrRefusal,
  isSeriesBoatOutOfService,
  moveTrip,
  setTripCrew,
} from "@/db/trips/trips";
import { getBoatById, listBoats } from "@/features/crew-and-boats/boats";
import { discardFormDraft } from "@/features/platform/form-drafts";
import { parseForm } from "@/features/platform/form-parse";
import { type ActionContext, arrive, defineAction, land } from "@/features/platform/server-action";
import { signScheduleMoveResult } from "@/features/trips/schedule-move-result";
import { getTripLens } from "@/features/trips/trip-lenses";
import {
  type PatternDeparture,
  patternDives,
  weekdayPatternFor,
} from "@/features/trips/weekday-pattern";
import { minorToMajor } from "@/lib/money/money";
import { trackEvent } from "@/lib/platform/analytics";
import { isValidCalendarDate } from "@/lib/time/calendar-date";
import { parseWallTime, wallTimeToUtc } from "@/lib/time/zoned";
import {
  MAX_DECISION_HOURS,
  MAX_MINIMUM_BOOKINGS,
  MIN_DECISION_HOURS,
} from "@/lib/trips/minimum-seats";
import { isValidWeekdaySet, MAX_INTERVAL_WEEKS } from "@/lib/trips/recurrence";
import { laterHoursFromForm, MAX_TRIP_DAYS, MIN_TRIP_DAYS } from "@/lib/trips/trip-days";
import { tripDetailsPatch } from "@/lib/trips/trip-details";
import { MAX_COURSE_DIVES } from "@/lib/trips/trip-dive-limits";
import { addRefusalLanding, landAfterAdd } from "./add-landing";
import { attachRequestedInterests, requestsAskForCharter } from "./attach-interests";
import { copyCrewIfAsked, duplicateSchema } from "./copy-departure";
import { crewPersonIdsFrom, repeatWeekdaysFrom } from "./crew-form";
import { plannedDiveCardsFrom, selectTripDefaults } from "./select-trip-defaults";

const removeDepartureForm = z.object({ tripId: z.uuid() });

/* -------------------------------------------------------------------------- *
 * The schedule builder
 *
 * Four small mutations behind the staff board's inline controls: put a
 * departure on the board, slide one to another day, copy one forward, and take
 * an untouched one back off. Each is a whole edit on its own — the builder never
 * holds a half-finished draft, so a staff member who closes the tab mid-thought
 * has changed exactly what they already saved and nothing more.
 *
 * "Add a departure" is the *only* way a trip is created — the whole former
 * `/trips/new` form lives here behind a "More options" disclosure (ADR
 * 20260806-one-trip-create-form). Everything about a departure that already
 * exists — crew, conditions, the roster, requirements — stays on the trip's own
 * page. Creating is one place; editing is the other.
 * -------------------------------------------------------------------------- */

const boardPath = (ctx: ActionContext) => ctx.path("schedule", "board");

/**
 * Trip definition is owner/manager/instructor work (H-20260724-staff-role-reach, ADR
 * 20260724-role-authorization) — re-checked against live roles, never trusted
 * from the session's JWT.
 */
async function requireBoardAuthor(ctx: ActionContext) {
  if (!(await canPersonConfigureTrips(ctx.db, ctx.shopId, ctx.personId))) {
    arrive(land(`${boardPath(ctx)}?builder=not-authorized`));
  }
  return { session: ctx.session, db: ctx.db, shop: await ctx.shop() };
}

/**
 * Everything the one trip form asks. The quick path posts only the first
 * handful; every field the "More options" disclosure adds is optional or
 * defaulted, so a collapsed submission and a fully expanded one parse through
 * the same schema — this *is* the old `trips/new` `formSchema`, plus the
 * board's own `diveSiteId`.
 */
const addSchema = z.object({
  title: z.string().trim().min(1).max(120),
  // Absent entirely from a collapsed submission, so optional rather than
  // required-but-empty.
  description: z.string().trim().max(500).optional(),
  isPrivate: z.preprocess(
    (value) => value === "true" || value === true,
    z.boolean().optional().default(false),
  ),
  // A practice departure for training day (ADR 20261012-rehearsal-departures).
  isRehearsal: z.preprocess(
    (value) => value === "true" || value === true,
    z.boolean().optional().default(false),
  ),
  selfGuided: z.preprocess(
    (value) => value === "true" || value === true,
    z.boolean().optional().default(false),
  ),
  diveMode: z.preprocess(
    (value) => value || "boat",
    z.enum(["boat", "shore", "pool"]).default("boat"),
  ),
  boatId: z.preprocess((value) => value || undefined, z.uuid().optional()),
  // The shop's own word for this kind of day (ADR 20260904-reef-all-the-way-down).
  lensId: z.preprocess((value) => value || undefined, z.uuid().optional()),
  date: z.string(),
  startTime: z.string(),
  endTime: z.string(),
  capacity: z.coerce.number().int().min(1).max(60),
  plannedDives: z.coerce.number().int().min(1).max(MAX_COURSE_DIVES),
  // Consecutive days share one roster, set of waivers and crew (src/lib/trips/trip-days.ts).
  dayCount: z.preprocess(
    (value) => (value === "" || value === undefined ? MIN_TRIP_DAYS : value),
    z.coerce.number().int().min(MIN_TRIP_DAYS).max(MAX_TRIP_DAYS),
  ),
  // Optional, and optional in the honest sense: an empty box still puts the
  // departure on the board, and the row wears the "No price set" badge until
  // somebody prices it. Same preprocess as every other price box in the app —
  // an empty string is "not answered", not zero.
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
  // The head count this departure needs to run, and how long before it leaves
  // the shop makes that call. Blank is every trip that exists today — the boat
  // goes with whoever booked (src/lib/trips/minimum-seats.ts).
  minimumBookings: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.coerce.number().int().min(1).max(MAX_MINIMUM_BOOKINGS).optional(),
  ),
  minimumDecisionHours: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.coerce.number().int().min(MIN_DECISION_HOURS).max(MAX_DECISION_HOURS).optional(),
  ),
  courseId: z.preprocess((value) => value || undefined, z.uuid().optional()),
  diveSiteId: z.preprocess((value) => value || undefined, z.uuid().optional()),
  // "0" means it does not repeat; any other value is the number of weeks between
  // firing weeks. The days *within* a firing week arrive separately, as
  // `repeatWeekday` checkboxes — see `repeatWeekdaysFrom` below.
  repeatIntervalWeeks: z.preprocess(
    (value) => (value === "" || value === undefined ? "0" : value),
    z.coerce.number().int().min(0).max(MAX_INTERVAL_WEEKS),
  ),
  // Blank means the run simply keeps going, which is the default a repeating
  // departure is offered on: a standing Saturday charter has no last date, and
  // making a shop invent one was the old form's real limit.
  repeatEndsOn: z.preprocess(
    (value) => (value === "" || value === undefined ? undefined : value),
    z.string().refine(isValidCalendarDate).optional(),
  ),
  // The pattern's second departure, ticked on: its start time, which the
  // server re-reads from the board rather than trusting a field for.
  alsoUsualStart: z.preprocess(
    (value) => value || undefined,
    z
      .string()
      .regex(/^\d{2}:\d{2}$/)
      .optional(),
  ),
});

export const addDepartureAction = defineAction({
  gate: "staff",
  run: async (ctx) => {
    const formData = ctx.form;
    const back = `${boardPath(ctx)}?add=1`; // a refusal keeps the add panel open
    const submittedWeek = formData.get("boardWeek");
    const returnWeek =
      typeof submittedWeek === "string" && isValidCalendarDate(submittedWeek)
        ? `&week=${submittedWeek}`
        : "";
    const { db, shop, session } = await requireBoardAuthor(ctx);
    const invalid = async () => {
      await trackEvent({ name: "schedule_builder_action", action: "add", outcome: "invalid" });
      return land(`${back}&builder=invalid${returnWeek}`);
    };
    const parsed = addSchema.safeParse(Object.fromEntries(formData));
    if (!parsed.success) return await invalid();
    // The interest ids a Requests link carried are navigation context, not authority:
    // the writer reads each one inside this shop's date interests, so a shareable URL
    // or a hand-built POST reaches nothing outside it.
    const {
      title,
      description,
      date,
      startTime,
      endTime,
      capacity,
      plannedDives,
      dayCount,
      priceDollars,
      depositDollars,
      cancellationWindowHours,
      minimumBookings,
      minimumDecisionHours,
      courseId,
      diveSiteId,
      repeatIntervalWeeks,
      repeatEndsOn,
      isRehearsal,
      selfGuided,
      diveMode,
      boatId,
      lensId,
      alsoUsualStart,
    } = parsed.data;
    // A charter request's departure is private, whatever the box said.
    const isPrivate = parsed.data.isPrivate || (await requestsAskForCharter(db, shop.id, formData));
    // **A rehearsal is one departure** (ADR 20261012-rehearsal-departures): a
    // series would re-mint practice days on the board every night. Refused
    // with its own sentence rather than quietly dropping the cadence.
    if (isRehearsal && repeatIntervalWeeks > 0) {
      await trackEvent({
        name: "schedule_builder_action",
        action: "add",
        outcome: "invalid",
      });
      return land(`${back}&builder=rehearsal-repeats${returnWeek}`);
    }
    const crewPersonIds = crewPersonIdsFrom(formData);
    if (!crewPersonIds) return await invalid();
    // One date per later day when the course skips days. Absent or empty is the consecutive
    // run; `meetingDaysFor` refuses a list that disagrees with the count.
    const laterDates = z.array(z.string()).safeParse(formData.getAll("meetingDate"));
    if (!laterDates.success) return await invalid();
    // Each later day's own hours; none is day one's on every day.
    const laterHours = laterHoursFromForm(
      formData.getAll("meetingStart"),
      formData.getAll("meetingEnd"),
    );
    if (!laterHours) return await invalid();

    // The same tenant rule the hull obeys: a lens id arriving on this form has to
    // be one of *this* shop's live words.
    if (lensId && !(await getTripLens(db, shop.id, lensId))) return await invalid();

    // The hull the panel just assigned. Its own prefill puts this number in
    // the box, but the box is editable afterwards. The certificate remains a limit (H-20261009-certificate-caps-seats).
    const assignedBoat = boatId ? await getBoatById(db, shop.id, boatId) : null;
    const details = tripDetailsPatch(
      {
        date,
        startTime,
        endTime,
        dayCount,
        laterDates: laterDates.data,
        laterHours,
        priceDollars,
        depositDollars,
        cancellationWindowHours,
        minimumBookings,
        minimumDecisionHours,
        diveMode,
        boatId,
        capacity,
        boatCapacity: assignedBoat?.capacity ?? null,
        boatCertifiedPassengers: assignedBoat?.certifiedPassengers ?? null,
      },
      shop,
    );
    if (!details.ok) {
      const refused = addRefusalLanding(details);
      if (!refused) return await invalid();
      await trackEvent({
        name: "schedule_builder_action",
        action: "add",
        outcome: refused.outcome,
      });
      return land(`${back}&builder=${refused.builder}${returnWeek}`);
    }
    const { startsAt, endsAt, scheduleDays } = details.patch;
    // **A repeating departure ends before its next one begins.** Named days can
    // stretch one departure over weeks; on a weekly cadence that would lay each
    // occurrence over the next, two rosters for the same students. Refused with
    // its own sentence rather than trimmed.
    const lastDay = scheduleDays.at(-1);
    if (
      repeatIntervalWeeks > 0 &&
      lastDay &&
      lastDay.startsAt.getTime() - startsAt.getTime() >= repeatIntervalWeeks * 7 * 86_400_000
    ) {
      await trackEvent({ name: "schedule_builder_action", action: "add", outcome: "invalid" });
      return land(`${back}&builder=days-span-repeat${returnWeek}`);
    }

    const plannedDiveCards = plannedDiveCardsFrom(formData, plannedDives);

    const selected = await selectTripDefaults(db, shop, formData, details.patch, lensId);
    const common = {
      shopId: shop.id,
      courseId,
      title,
      description: description || undefined,
      capacity,
      plannedDives,
      // Dive one's site from the quick row's select when no per-dive card was filled.
      dives: plannedDiveCards ?? (diveSiteId ? [{ diveSiteId }] : undefined),
      priceCents: details.patch.priceCents,
      depositCents: selected.values.depositCents,
      snorkelerPriceCents: selected.values.snorkelerPriceCents,
      riderPriceCents: selected.values.riderPriceCents,
      shopDefaultFields: selected.inherited,
      cancellationWindowHours: selected.values.cancellationWindowHours,
      minimumBookings: selected.values.minimumBookings,
      minimumDecisionHours: details.patch.minimumDecisionHours,
      isPrivate,
      isRehearsal,
      selfGuided,
      diveMode: details.patch.diveMode,
      boatId: details.patch.boatId,
      lensId: selected.values.lensId,
    };

    if (repeatIntervalWeeks > 0) {
      // No fallback set: the panel pre-checks the chosen date's own weekday the
      // moment a cadence is picked, so an empty set here is a malformed
      // submission, not a shop that meant "Saturdays".
      const weekdays = repeatWeekdaysFrom(formData);
      if (!isValidWeekdaySet(weekdays)) return await invalid();
      // A series does not count out a batch of dates any more: it carries the
      // cadence, an optional last date, and the one departure staff filled in.
      // The query layer places that shape on every cadence date inside the
      // horizon and keeps doing so (ADR 20260810-open-ended-recurring-trips) —
      // `repeatEndsOn` left blank is a run with no end at all.
      const series = await createTripSeriesOrRefusal(db, {
        ...common,
        frequency: "weekly",
        intervalWeeks: repeatIntervalWeeks,
        weekdays,
        anchorDate: date,
        endsOn: repeatEndsOn ?? null,
        timeZone: shop.timezone,
        template: { startsAt, endsAt, scheduleDays },
      });
      // A later week on a hull in the yard refuses the whole run; the notice names that week's first day.
      if (isSeriesBoatOutOfService(series)) {
        await trackEvent({ name: "schedule_builder_action", action: "add", outcome: "invalid" });
        return land(
          `${back}&builder=series-boat-out-of-service&on=${series.firstDay}${returnWeek}`,
        );
      }
      if (!series) return await invalid();
      const firstTrip = series.trips[0];
      if (!firstTrip) return await invalid();
      let crewIncomplete = false;
      for (const trip of series.trips) {
        if (crewPersonIds.length > 0) {
          const assigned = await setTripCrew(db, shop.id, trip.id, crewPersonIds, {
            actorPersonId: session.user.personId,
            requireScheduledShift: true,
          });
          crewIncomplete ||= !assigned;
        }
      }
      // One line for the series, on its first instance, rather than one per
      // week it repeats (D5).
      await recordShopActivity(db, {
        shopId: shop.id,
        actorPersonId: session.user.personId,
        write: { code: "series_added", tripId: firstTrip.id },
      });
      await attachRequestedInterests(db, shop.id, firstTrip.id, session.user.personId, formData);
      await trackEvent({ name: "schedule_builder_action", action: "add", outcome: "ok" });
      await discardFormDraft(db, shop.id, session.user.personId, "add_departure");
      return await landAfterAdd(
        db,
        shop,
        ctx.shopSlug,
        title,
        series.trips.length,
        firstTrip.id,
        formData,
        crewIncomplete,
      );
    }

    // A hull in the yard is refused in the write, under the window's lock, naming its first yard day.
    const created = await createTripOrRefusal(db, { ...common, startsAt, endsAt, scheduleDays });
    if (!created) return await invalid();
    if ("refusal" in created) {
      await trackEvent({ name: "schedule_builder_action", action: "add", outcome: "invalid" });
      return land(`${back}&builder=boat-out-of-service&on=${created.firstDay}${returnWeek}`);
    }
    await recordShopActivity(db, {
      shopId: shop.id,
      actorPersonId: session.user.personId,
      write: { code: "departure_added", tripId: created.id },
    });
    let crewIncomplete = false;
    if (crewPersonIds.length > 0) {
      crewIncomplete = !(await setTripCrew(db, shop.id, created.id, crewPersonIds, {
        actorPersonId: session.user.personId,
        requireScheduledShift: true,
      }));
    }
    // A rehearsal answers nobody's request, and the writer skips it.
    await attachRequestedInterests(db, shop.id, created.id, session.user.personId, formData);
    // "Add it as well": the pattern's second departure, read back off the board
    // here rather than taken from the form, so what goes up is what the shop
    // actually ran. Its own fields where the days agreed; this submission's
    // where they did not. Never on the repeat path — a series carries one
    // departure, and a second one on the anchor date alone would be a stray.
    const also =
      alsoUsualStart && !isRehearsal
        ? (await weekdayPatternFor(db, shop.id, date, shop.timezone))?.alsoUsual
        : null;
    const addedAlso =
      also && also.startTime === alsoUsualStart
        ? await addPatternDeparture(db, shop, {
            also,
            date,
            fallback: { title, endTime, capacity, plannedDives, crewPersonIds },
            boats: boatId ? await listBoats(db, shop.id) : null,
            actorPersonId: session.user.personId,
          })
        : { added: false, crewIncomplete: false };
    crewIncomplete ||= addedAlso.crewIncomplete;
    await trackEvent({ name: "schedule_builder_action", action: "add", outcome: "ok" });
    await discardFormDraft(db, shop.id, session.user.personId, "add_departure");
    return await landAfterAdd(
      db,
      shop,
      ctx.shopSlug,
      title,
      addedAlso.added ? 2 : 1,
      created.id,
      formData,
      crewIncomplete,
    );
  },
});

/**
 * The pattern's second departure on the same day. Its return time, when the
 * days disagreed, keeps this submission's — the desk can move it once it is on
 * the board, and a departure that is there is easier to fix than one that is
 * not. A shape the details reader refuses (a hull too small, an end before its
 * start) simply is not added; the first departure still lands.
 */
async function addPatternDeparture(
  db: AppDb,
  shop: NonNullable<Awaited<ReturnType<typeof getShopById>>>,
  input: {
    also: PatternDeparture;
    date: string;
    fallback: {
      title: string;
      endTime: string;
      capacity: number;
      plannedDives: number;
      crewPersonIds: string[];
    };
    boats: Awaited<ReturnType<typeof listBoats>> | null;
    /** The staffer adding it, who is not told about their own crew choice. */
    actorPersonId: string;
  },
): Promise<{ added: boolean; crewIncomplete: boolean }> {
  const { also, date, fallback } = input;
  const boatId = also.boatId ?? undefined;
  const boats = boatId ? (input.boats ?? (await listBoats(db, shop.id))) : null;
  const details = tripDetailsPatch(
    {
      date,
      startTime: also.startTime,
      endTime: also.endTime ?? fallback.endTime,
      dayCount: MIN_TRIP_DAYS,
      priceDollars:
        also.priceCents === null ? undefined : minorToMajor(also.priceCents, shop.currency),
      diveMode: (also.diveMode as "boat" | "shore" | "pool" | null) ?? undefined,
      boatId,
      capacity: also.capacity ?? fallback.capacity,
      boatCapacity: boatId ? (boats?.find((boat) => boat.id === boatId)?.capacity ?? null) : null,
      boatCertifiedPassengers: boatId
        ? (boats?.find((boat) => boat.id === boatId)?.certifiedPassengers ?? null)
        : null,
    },
    shop,
  );
  if (!details.ok) return { added: false, crewIncomplete: false };
  if (also.lensId && !(await getTripLens(db, shop.id, also.lensId)))
    return { added: false, crewIncomplete: false };
  // The second departure refuses a hull in the yard as the first does, in the write.
  const created = await createTripOrRefusal(db, {
    shopId: shop.id,
    title: also.title ?? fallback.title,
    capacity: also.capacity ?? fallback.capacity,
    plannedDives: Math.max(fallback.plannedDives, also.diveSiteIds?.length ?? 0),
    priceCents: details.patch.priceCents,
    depositCents: details.patch.depositCents,
    cancellationWindowHours: details.patch.cancellationWindowHours,
    minimumBookings: details.patch.minimumBookings,
    minimumDecisionHours: details.patch.minimumDecisionHours,
    diveMode: details.patch.diveMode,
    boatId: details.patch.boatId,
    lensId: also.lensId,
    dives: patternDives(also.diveSiteIds),
    startsAt: details.patch.startsAt,
    endsAt: details.patch.endsAt,
    scheduleDays: details.patch.scheduleDays,
  });
  if (!created || "refusal" in created) return { added: false, crewIncomplete: false };
  await recordShopActivity(db, {
    shopId: shop.id,
    actorPersonId: input.actorPersonId,
    write: { code: "departure_added", tripId: created.id },
  });
  const crew = also.crewPersonIds.length > 0 ? also.crewPersonIds : fallback.crewPersonIds;
  const crewIncomplete =
    crew.length > 0 &&
    !(await setTripCrew(db, shop.id, created.id, crew, {
      actorPersonId: input.actorPersonId,
      requireScheduledShift: true,
    }));
  return { added: true, crewIncomplete };
}

const moveSchema = z.object({
  tripId: z.uuid(),
  date: z.string(),
  startTime: z.string(),
});

export const moveDepartureAction = defineAction({
  gate: "staff",
  run: async (ctx) => {
    const formData = ctx.form;
    const back = boardPath(ctx);
    const { session, db, shop } = await requireBoardAuthor(ctx);
    const parsed = moveSchema.safeParse(Object.fromEntries(formData));
    if (!parsed.success) {
      await trackEvent({ name: "schedule_builder_action", action: "move", outcome: "invalid" });
      return land(`${back}?builder=invalid`);
    }

    const wall = parseWallTime(parsed.data.date, parsed.data.startTime);
    if (!wall) {
      await trackEvent({ name: "schedule_builder_action", action: "move", outcome: "invalid" });
      return land(`${back}?builder=invalid`);
    }
    const outcome = await moveTrip(
      db,
      shop.id,
      parsed.data.tripId,
      wallTimeToUtc(wall, shop.timezone),
      { actorPersonId: session.user.personId, captureRescheduleStart: true },
    );
    if (!outcome.ok) {
      await trackEvent({
        name: "schedule_builder_action",
        action: "move",
        outcome: outcome.reason,
      });
      const on = outcome.reason === "boat_out_of_service" ? `&on=${outcome.on}` : "";
      return land(`${back}?builder=${outcome.reason.replace(/_/g, "-")}${on}`);
    }
    await trackEvent({ name: "schedule_builder_action", action: "move", outcome: "ok" }); // a second tap moved nothing: log and tell nobody
    if (outcome.previousStartsAt.getTime() === outcome.trip.startsAt.getTime())
      return land(`${back}?builder=moved`, undefined, { also: [back] });
    await recordShopActivity(db, {
      shopId: shop.id,
      actorPersonId: session.user.personId,
      write: { code: "departure_moved", tripId: parsed.data.tripId },
    });
    // **Tell the divers**: every booked seat hears the new time after the eight-second hold every
    // staff send takes. Nothing is held for a departure with nobody on it.
    const notice = await holdRescheduleNotice(db, {
      shopId: shop.id,
      tripId: parsed.data.tripId,
      movedFrom: outcome.previousStartsAt,
      meetingPointMoved: false,
      actorPersonId: session.user.personId,
    });
    // The shop-bound proof keeps a copied or invented gear count from becoming a warning.
    const params = new URLSearchParams({ builder: "moved" });
    params.set(
      "result",
      signScheduleMoveResult(shop.id, crypto.randomUUID(), outcome.gearReleased),
    );
    if (notice) {
      params.set("held", notice.id);
      params.set("tell", String(notice.told));
    }
    return land(`${back}?${params}`, undefined, { also: [back] });
  },
});

export const duplicateDepartureAction = defineAction({
  gate: "staff",
  run: async (ctx) => {
    const formData = ctx.form;
    const back = boardPath(ctx);
    const { session, db, shop } = await requireBoardAuthor(ctx);
    const parsed = duplicateSchema.safeParse(Object.fromEntries(formData));
    if (!parsed.success) {
      await trackEvent({ name: "schedule_builder_action", action: "copy", outcome: "invalid" });
      return land(`${back}?builder=invalid`);
    }

    const wall = parseWallTime(parsed.data.date, parsed.data.startTime);
    if (!wall) {
      await trackEvent({ name: "schedule_builder_action", action: "copy", outcome: "invalid" });
      return land(`${back}?builder=invalid`);
    }
    const copy = await duplicateTripOrRefusal(
      db,
      shop.id,
      parsed.data.tripId,
      wallTimeToUtc(wall, shop.timezone),
    );
    // A refused copy says why when its hull is in the yard that day.
    if (!copy || copy === "boat_out_of_service") {
      const outcome = copy ? "boat_out_of_service" : "invalid";
      await trackEvent({ name: "schedule_builder_action", action: "copy", outcome });
      return land(`${back}?builder=${copy ? "boat-out-of-service" : "invalid"}`);
    }
    const crewCame = await copyCrewIfAsked(
      db,
      shop.id,
      parsed.data,
      copy.id,
      session.user.personId,
    );
    await trackEvent({ name: "schedule_builder_action", action: "copy", outcome: "ok" });
    await recordShopActivity(db, {
      shopId: shop.id,
      actorPersonId: session.user.personId,
      write: { code: "departure_copied", tripId: copy.id },
    });
    return land(`${back}?builder=${crewCame ? "copied" : "copied-no-crew"}`, undefined, {
      also: [back],
    });
  },
});

export const removeDepartureAction = defineAction({
  gate: "staff",
  run: async (ctx) => {
    const formData = ctx.form;
    const back = boardPath(ctx);
    const { session, db, shop } = await requireBoardAuthor(ctx);
    const tripId = parseForm(removeDepartureForm, formData);
    if (!tripId.ok) {
      await trackEvent({ name: "schedule_builder_action", action: "remove", outcome: "invalid" });
      return land(`${back}?builder=invalid`);
    }

    const outcome = await deleteTrip(db, shop.id, tripId.data.tripId);
    if (!outcome.ok) {
      await trackEvent({
        name: "schedule_builder_action",
        action: "remove",
        outcome: outcome.reason,
      });
      return land(`${back}?builder=${outcome.reason.replace(/_/g, "-")}`);
    }
    await trackEvent({ name: "schedule_builder_action", action: "remove", outcome: "ok" });
    await recordShopActivity(db, {
      shopId: shop.id,
      actorPersonId: session.user.personId,
      write: { code: "departure_deleted", tripId: tripId.data.tripId },
    });
    return land(`${back}?builder=removed`, undefined, { also: [back] });
  },
});
