"use server";

import { z } from "zod";
import { canPersonConfigureTrips } from "@/db/accounts/authz";
import { getShopById } from "@/db/shop-setup/shops";
import { getDiveSite, listDiveSites } from "@/db/sites/dive-sites";
import { listStaff } from "@/db/trips/trips";
import type { MovePreflight } from "@/features/bookings/move-preflight";
import { getMovePreflight } from "@/features/bookings/move-preflight";
import { listBoats } from "@/features/crew-and-boats/boats";
import { defineAnswer } from "@/features/platform/server-action";
import { tideWindowsForDeparture } from "@/features/sites/departure-tides";
import { listActiveCourses } from "@/features/training/courses";
import { listTripLenses } from "@/features/trips/trip-lenses";
import { patternSiteFields, weekdayPatternFor } from "@/features/trips/weekday-pattern";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import { staffTideWindowText } from "@/i18n/tide-labels";
import { minorToMajor } from "@/lib/money/money";
import { formatWallTime } from "@/lib/people/forgiving-fields";
import { uuidParam } from "@/lib/platform/uuid";
import { parseDockDayRhythm } from "@/lib/sites/diver-planning";
import { calendarDateWeekday, isValidCalendarDate } from "@/lib/time/calendar-date";
import { formatTime } from "@/lib/time/format";
import { parseWallTime, wallTimeToUtc } from "@/lib/time/zoned";
import { builderCourseOptions } from "./_components/builder-course-options";
import type { BuilderPattern, BuilderTideWindowInput } from "./_components/ScheduleBuilder";

/**
 * The two option lists the add-a-departure panel's selects offer, fetched when
 * a staff member opens the panel rather than serialized into the builder's
 * client props on every board render. The board used to ship every active
 * course and every dive site with each render — for two selects inside a panel
 * that is closed by default — so this moves both the payload and the two
 * queries onto the path that actually uses them.
 *
 * Scoped by the session's own shop, never a slug, and empty for anyone who
 * cannot define trips (H-20260724-staff-role-reach) — the panel they would fill in isn't rendered for
 * them either.
 */
/**
 * The tide at a chosen site for the departure being added, worded for the
 * reader (ADR 20260907-noaa-tide-predictions). A brand-new departure states
 * no legs, so the boat reaches its first site after the shop's own ride out.
 * Null — no sentence — for a site with no station, an unparseable time, or a
 * station that answers nothing; the panel renders nothing in every case.
 */
export const loadTideWindowAction = defineAnswer({
  gate: "staff",
  takes: "args",
  input: z.tuple([
    z.custom<BuilderTideWindowInput>((value) => typeof value === "object" && value !== null),
  ]),
  invalid: () => null,
  run: async ({ session, db }, [input]): Promise<string | null> => {
    const shopId = session.user.shopId;
    if (!(await canPersonConfigureTrips(db, shopId, session.user.personId))) return null;
    if (!uuidParam(input.diveSiteId) || !isValidCalendarDate(input.date)) return null;
    const [shop, site] = await Promise.all([
      getShopById(db, shopId),
      getDiveSite(db, shopId, input.diveSiteId),
    ]);
    if (!shop || !site?.tideStationId) return null;
    const wall = parseWallTime(input.date, input.startTime);
    const rhythm = parseDockDayRhythm(shop);
    if (!wall || !rhythm) return null;
    const diveMode =
      input.diveMode === "shore" || input.diveMode === "pool" ? input.diveMode : "boat";
    const [entry] = await tideWindowsForDeparture({
      startsAt: wallTimeToUtc(wall, shop.timezone),
      // Nothing has sailed: this departure is being typed, not read back. The
      // panel's own default start time is 8:30 AM, so without this the composer
      // answers nothing for the rest of any working day.
      proposed: true,
      plannedDives: 1,
      diveMode,
      dives: [
        {
          diveNumber: 1,
          travelMinutes: null,
          site: {
            name: site.name,
            tideStationId: site.tideStationId,
            tidePreference: site.tidePreference,
            expectedBottomTimeMinutes: site.expectedBottomTimeMinutes,
          },
        },
      ],
      rhythm,
      timeZone: shop.timezone,
    });
    if (!entry) return null;
    const locale = await requestLocale(shop.defaultLocale);
    return staffTideWindowText(
      staffTranslator(locale),
      entry.window,
      entry.preference,
      formatTime(entry.window.nearestTurn.at, locale, shop.timezone),
    );
  },
});

export const loadBuilderOptionsAction = defineAnswer({
  gate: "staff",
  run: async ({ session, db }) => {
    const shopId = session.user.shopId;
    if (!(await canPersonConfigureTrips(db, shopId, session.user.personId))) {
      return {
        courses: [],
        diveSites: [],
        boats: [],
        lenses: [],
        hasBoatDiving: true,
        hasShoreDiving: false,
        hasPoolDiving: false,
      };
    }
    const [courseRows, diveSites, boats, lenses, shop] = await Promise.all([
      listActiveCourses(db, shopId),
      listDiveSites(db, shopId).then((rows) =>
        rows.map((row) => ({ id: row.id, title: row.name })),
      ),
      listBoats(db, shopId).then((rows) =>
        rows.map((row) => ({ id: row.id, name: row.name, capacity: row.capacity })),
      ),
      // The shop's trip tags (ADR 20260904-reef-all-the-way-down, decision 2).
      listTripLenses(db, shopId).then((rows) =>
        rows.map((row) => ({ id: row.id, title: row.name })),
      ),
      getShopById(db, shopId),
    ]);
    const courses = builderCourseOptions(
      courseRows,
      shop,
      await requestLocale(shop?.defaultLocale),
    );
    return {
      courses,
      diveSites,
      // A shop with boat diving off keeps its hull rows — turning the option back
      // on should restore the fleet, not ask for it again — but the builder must
      // not offer them, or a departure lands on a boat the shop has said it does
      // not run.
      boats: shop?.hasBoatDiving === false ? [] : boats,
      lenses,
      hasBoatDiving: shop?.hasBoatDiving ?? true,
      hasShoreDiving: shop?.hasShoreDiving ?? false,
      hasPoolDiving: shop?.hasPoolDiving ?? false,
    };
  },
});

/**
 * **The add panel already knows the weekday** (ADR 20260906-before-you-ask,
 * decision 3). What this shop ran on this weekday over the last six weeks,
 * read fresh when a panel opens on a day with no draft to pick up, shaped for
 * the panel's own controls: every field as the string the control would hold,
 * the crew as names the chips can show, and the second departure most of
 * those days also carried as one row. Null for a shop with fewer than three
 * such days, for anyone who cannot define trips, and for a date that is not
 * one — the panel then opens blank, exactly as it always did.
 *
 * Reads only. The crew names come back with their ids so the panel can submit
 * them as `crewPersonIds`, which `setTripCrew` re-checks against the shop's
 * staff on the way in.
 */
export const loadWeekdayPatternAction = defineAnswer({
  gate: "staff",
  takes: "args",
  input: z.tuple([z.string().refine(isValidCalendarDate)]),
  invalid: () => null,
  run: async ({ session, db }, [dateIso]): Promise<BuilderPattern | null> => {
    const shopId = session.user.shopId;
    if (!(await canPersonConfigureTrips(db, shopId, session.user.personId))) return null;
    const shop = await getShopById(db, shopId);
    if (!shop) return null;
    const pattern = await weekdayPatternFor(db, shopId, dateIso, shop.timezone);
    if (!pattern) return null;
    const staff = await listStaff(db, shopId);
    const nameOf = (personId: string) =>
      staff.find((member) => member.person.id === personId)?.person.fullName ?? null;
    const fields: Record<string, string> = { startTime: pattern.startTime };
    const field = (name: string, value: string | number | null) => {
      if (value !== null && value !== "") fields[name] = String(value);
    };
    field("endTime", pattern.endTime);
    field("title", pattern.title);
    field("diveMode", pattern.diveMode);
    for (const [name, siteId] of patternSiteFields(pattern.diveSiteIds)) field(name, siteId);
    field("boatId", pattern.boatId);
    field("lensId", pattern.lensId);
    // After the hull, deliberately: the boat select's own change handler puts the
    // hull's number in the seats box, and the pattern's number has to land last.
    field("capacity", pattern.capacity);
    field(
      "priceDollars",
      pattern.priceCents === null ? null : minorToMajor(pattern.priceCents, shop.currency),
    );
    return {
      weekday: calendarDateWeekday(dateIso),
      sampledDays: pattern.sampledDays,
      fields,
      crew: pattern.crewPersonIds.flatMap((id) => {
        const name = nameOf(id);
        return name ? [{ id, name }] : [];
      }),
      alsoUsual: pattern.alsoUsual
        ? {
            startTime: pattern.alsoUsual.startTime,
            timeLabel: formatWallTime(
              pattern.alsoUsual.startTime,
              await requestLocale(shop.defaultLocale),
            ),
            title: pattern.alsoUsual.title,
            days: pattern.alsoUsual.days,
          }
        : null,
    };
  },
});

/**
 * **What moving this departure will cost**, fetched when the Move panel opens: a board page
 * carries a page of departures, and seven counts per closed panel is a query bill nobody asked for.
 *
 * **Reads only** — the boundary this feature is defined by. It calls no
 * mutation, writes nothing, and the move that follows is not conditioned on
 * anything it returned; `moveDepartureAction` below is unchanged by it, which
 * is what keeps the gear preview from becoming a pre-check the exclusion
 * constraint would then have to disagree with.
 *
 * Scoped by the session's own shop, never the slug, and null for anyone who
 * cannot define trips — the same gate as the panel itself.
 */
export const loadMovePreflightAction = defineAnswer({
  gate: "staff",
  takes: "args",
  input: z.tuple([
    z.string(),
    /**
     * The date and time the panel's fields currently name, when together they
     * are not where the departure already sits. Null on mount, and whenever
     * either field is empty or half-typed — which is the shape a date or time
     * input holds until every segment is filled.
     *
     * The two crew lines depend on it, so the panel re-calls this as the fields change. A native
     * date or time input publishes only a complete value, so it needs no debounce.
     */
    z.custom<{ date: string; startTime: string } | null>().optional(),
  ]),
  invalid: () => null,
  run: async ({ session, db }, [tripId, target = null]): Promise<MovePreflight | null> => {
    const parsed = z.uuid().safeParse(tripId);
    if (!parsed.success) return null;
    const shopId = session.user.shopId;
    if (!(await canPersonConfigureTrips(db, shopId, session.user.personId))) return null;
    const shop = await getShopById(db, shopId);
    // The zone is the shop's, read here rather than taken from the caller: a
    // date and a time of day are only an instant once somebody says where. A
    // pair the reader cannot parse is simply no target, exactly as no pair is.
    const wall = target ? parseWallTime(target.date, target.startTime) : null;
    return getMovePreflight(
      db,
      shopId,
      parsed.data,
      wall && shop
        ? { startsAt: wallTimeToUtc(wall, shop.timezone), timeZone: shop.timezone }
        : undefined,
    );
  },
});
