import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { DAY_MS, nowDate, nowMs } from "@/lib/time/clock";
import {
  addCalendarDays,
  shopDayBounds,
  toDateInputValue,
  utcToWallTime,
  wallTimeToUtc,
} from "@/lib/time/zoned";

/**
 * The seed's clock: every demo date comes from `nowMs()`/`nowDate()` (`src/lib/time/clock.ts`), so a frozen
 * `DIVEDAY_CLOCK` gives a pixel-identical demo. `nextCreatedAt`'s counter is module state so stamps are unique
 * across every scenario.
 */

export const DEMO_SHOP_TIMEZONE = "America/New_York";

/** n days from now at hour:minute in the demo shop's timezone; the shop's day is resolved before the hour is applied. */
export function at(daysFromNow: number, hour: number, minute = 0): Date {
  const day = utcToWallTime(new Date(nowMs() + daysFromNow * DAY_MS), DEMO_SHOP_TIMEZONE);
  return wallTimeToUtc({ ...day, hour, minute }, DEMO_SHOP_TIMEZONE);
}

/** n days from now as UTC "YYYY-MM-DD" (CR-009); not for boundary-adjacent values such as "expires today". */
export function dateAt(daysFromNow: number): string {
  return calendarDateInTimezone(new Date(nowMs() + daysFromNow * DAY_MS), "UTC");
}

/** A birth date turning exactly `age` `inDays` from the clock, by calendar arithmetic in the shop's zone. */
export function birthDateTurning(age: number, inDays: number): string {
  const wall = utcToWallTime(new Date(nowMs() + inDays * DAY_MS), DEMO_SHOP_TIMEZONE);
  return `${String(wall.year - age).padStart(4, "0")}-${String(wall.month).padStart(2, "0")}-${String(wall.day).padStart(2, "0")}`;
}

/** Strictly increasing clock-anchored `createdAt` stamps: `defaultNow()` ties within one INSERT, and Postgres orders ties unstably. */
let seedClockTick = 0;
export function nextCreatedAt(): Date {
  seedClockTick += 1;
  return new Date(nowMs() + seedClockTick);
}

/** Clock-anchored so one seeded trip always sails today, always in the future. */
export function hoursFromNow(hours: number, from = nowDate()): Date {
  const d = new Date(from.getTime() + hours * 60 * 60 * 1000);
  // Round up to the next half hour: dive boats leave at 7:30, not 7:49, and a
  // ragged time reads as a bug in every screenshot of the demo.
  const step = 30 * 60 * 1000;
  return new Date(Math.ceil(d.getTime() / step) * step);
}

/** The earliest local hour today's seeded departure leaves: after the dawn boat docks. */
const DEMO_DAY_FIRST_SAILING_HOUR = 9;

/** The desk's own day, for the cast who crew nothing when today's boat sails at night. */
const DEMO_DESK_DAY = {
  opens: { hour: 9, minute: 0 },
  closes: { hour: 17, minute: 0 },
} as const;

/** The first-light boat's local times, shared with the crew's shift so the two cannot drift. */
export const DEMO_DAWN_BOAT = {
  sails: { hour: 5, minute: 30 },
  docks: { hour: 8, minute: 30 },
} as const;

/** The dawn boat's last finished sailing: today's once it has docked, else yesterday's. */
export function demoDawnSailing(): { startsAt: Date; endsAt: Date } {
  const { sails, docks } = DEMO_DAWN_BOAT;
  const day = at(0, docks.hour, docks.minute) <= nowDate() ? 0 : -1;
  return {
    startsAt: at(day, sails.hour, sails.minute),
    endsAt: at(day, docks.hour, docks.minute),
  };
}

/** Tomorrow's readiness sailing, after the 7:00 boat is back at 10:30 with the same crew. */
const DEMO_NEXT_MORNING_SAILING = { hour: 11, minute: 30 } as const;

/**
 * Start of the demo's readiness departure: five hours out on a half-hour slot, never before the dawn boat is back
 * (shared crew), and never after the day boats: past them it sails tomorrow morning.
 */
export function demoTodayDepartureStart(
  now = nowDate(),
  timeZone: string = DEMO_SHOP_TIMEZONE,
): Date {
  const localDay = (date: Date) => toDateInputValue(utcToWallTime(date, timeZone));
  const firstSlotAfterDawnBoat = wallTimeToUtc(
    { ...utcToWallTime(now, timeZone), hour: DEMO_DAY_FIRST_SAILING_HOUR, minute: 0 },
    timeZone,
  );
  const fiveHoursOut = hoursFromNow(5, now);
  const candidate =
    fiveHoursOut.getTime() < firstSlotAfterDawnBoat.getTime()
      ? firstSlotAfterDawnBoat
      : fiveHoursOut;
  if (localDay(candidate) === localDay(now) && !sailsAfterDayBoats(candidate, timeZone)) {
    return candidate;
  }
  const tomorrow = utcToWallTime(new Date(now.getTime() + DAY_MS), timeZone);
  return wallTimeToUtc({ ...tomorrow, ...DEMO_NEXT_MORNING_SAILING }, timeZone);
}

/** Latest local day-boat departure, in minutes after midnight. */
const DEMO_DAY_LAST_SAILING_MINUTE = 20 * 60;

/** Whether a departure starting at `startsAt` leaves after the day boats do, in shop time. */
export function sailsAfterDayBoats(startsAt: Date, timeZone: string = DEMO_SHOP_TIMEZONE): boolean {
  const wall = utcToWallTime(startsAt, timeZone);
  return wall.hour * 60 + wall.minute > DEMO_DAY_LAST_SAILING_MINUTE;
}

/** How long today's seeded departure runs, dock to dock (`trips.ts`). */
export const DEMO_TODAY_DEPARTURE_MS = 3.5 * 60 * 60 * 1000;

/** The cast's shift today: an hour before the departure to an hour after it is back, never past the shop's midnight. */
export function demoTodayShift(
  now = nowDate(),
  timeZone: string = DEMO_SHOP_TIMEZONE,
): { startsAt: Date; endsAt: Date } {
  const hour = 60 * 60 * 1000;
  const sails = demoTodayDepartureStart(now, timeZone);
  const startsAt = new Date(sails.getTime() - hour);
  const dayEnds = shopDayBounds(sails, timeZone).to;
  const endsAt = new Date(
    Math.min(sails.getTime() + DEMO_TODAY_DEPARTURE_MS + hour, dayEnds.getTime()),
  );
  return { startsAt, endsAt };
}

/**
 * Every shift one cast member works today. Crew also work the dawn boat (4:30 to 9:30) and the at-sea boat's
 * crew theirs; everyone else works around the readiness departure, or the desk's day when it sails tomorrow.
 * Touching or overlapping shifts merge.
 */
export function demoTodayShifts(
  now: Date,
  timeZone: string,
  { crew, atSea = false }: { crew: boolean; atSea?: boolean },
): { startsAt: Date; endsAt: Date }[] {
  const hour = 60 * 60 * 1000;
  const shared = demoTodayShift(now, timeZone);
  const sails = demoTodayDepartureStart(now, timeZone);
  const today = utcToWallTime(now, timeZone);
  const sailsToday = toDateInputValue(utcToWallTime(sails, timeZone)) === toDateInputValue(today);
  const shifts: { startsAt: Date; endsAt: Date }[] = [];
  if (crew) {
    shifts.push(shared, {
      startsAt: new Date(
        wallTimeToUtc({ ...today, ...DEMO_DAWN_BOAT.sails }, timeZone).getTime() - hour,
      ),
      endsAt: new Date(
        wallTimeToUtc({ ...today, ...DEMO_DAWN_BOAT.docks }, timeZone).getTime() + hour,
      ),
    });
  } else if (sailsToday) {
    shifts.push(shared);
  } else {
    shifts.push({
      startsAt: wallTimeToUtc({ ...today, ...DEMO_DESK_DAY.opens }, timeZone),
      endsAt: wallTimeToUtc({ ...today, ...DEMO_DESK_DAY.closes }, timeZone),
    });
  }
  const boat = atSea ? demoAtSeaDeparture(now, timeZone) : null;
  if (boat) {
    const dayEnds = shopDayBounds(boat.startsAt, timeZone).to;
    shifts.push({
      startsAt: new Date(boat.startsAt.getTime() - hour),
      endsAt: new Date(Math.min(boat.endsAt.getTime() + hour, dayEnds.getTime())),
    });
  }
  return mergeShifts(shifts);
}

/** Shifts in order, any two that touch or overlap made one. */
function mergeShifts(
  shifts: readonly { startsAt: Date; endsAt: Date }[],
): { startsAt: Date; endsAt: Date }[] {
  const merged: { startsAt: Date; endsAt: Date }[] = [];
  for (const shift of [...shifts].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime())) {
    const last = merged.at(-1);
    if (last && shift.startsAt.getTime() <= last.endsAt.getTime()) {
      last.endsAt = new Date(Math.max(last.endsAt.getTime(), shift.endsAt.getTime()));
    } else {
      merged.push({ startsAt: shift.startsAt, endsAt: shift.endsAt });
    }
  }
  return merged;
}

/** A dive's minutes in the water on the boat at sea, before its count. */
const AT_SEA_DIVE_ONE = { entered: 25, exited: 70, counted: 75 } as const;
/** How long before `now` the boat at sea's second dive went in. */
const AT_SEA_DIVE_TWO_ENTERED_BEFORE_NOW_MIN = 50;
/** How long after dive 2 went in the last pair is planned to be up. */
const AT_SEA_DIVE_TWO_LAST_UP_MIN = 60;
/** How far behind `now` her sailing is placed, before rounding down to a half hour. */
const AT_SEA_SAILED_BEFORE_NOW_MIN = 165;
/** The earliest local time the boat at sea sails. */
const AT_SEA_EARLIEST_SAILING = { hour: 6, minute: 30 } as const;
/** A day boat's last diver is up at least this long before sunset. */
const DAY_BOAT_UP_BEFORE_SUNSET_MIN = 30;
/** The dusk boat's first dive goes in within this long either side of sunset. */
const DUSK_ENTRY_WITHIN_SUNSET_MIN = 20;

/** The demo shop's dock, Key Largo, for its sunset. */
const DEMO_SHOP_LATITUDE = 25.09;
const DEMO_SHOP_LONGITUDE = -80.44;

/** Sunset at the demo dock on the shop-local day of `instant` (NOAA formulas, within minutes); decides day vs dusk boat. */
export function demoSunset(instant: Date, timeZone: string = DEMO_SHOP_TIMEZONE): Date {
  const day = utcToWallTime(instant, timeZone);
  const midnightUtc = Date.UTC(day.year, day.month - 1, day.day);
  const dayOfYear = Math.round((midnightUtc - Date.UTC(day.year, 0, 1)) / DAY_MS) + 1;
  const radians = (degrees: number) => (degrees * Math.PI) / 180;
  const g = ((2 * Math.PI) / 365) * (dayOfYear - 1);
  const equationOfTimeMin =
    229.18 *
    (0.000075 +
      0.001868 * Math.cos(g) -
      0.032077 * Math.sin(g) -
      0.014615 * Math.cos(2 * g) -
      0.040849 * Math.sin(2 * g));
  const declination =
    0.006918 -
    0.399912 * Math.cos(g) +
    0.070257 * Math.sin(g) -
    0.006758 * Math.cos(2 * g) +
    0.000907 * Math.sin(2 * g) -
    0.002697 * Math.cos(3 * g) +
    0.00148 * Math.sin(3 * g);
  const latitude = radians(DEMO_SHOP_LATITUDE);
  const hourAngleDeg =
    (Math.acos(
      Math.cos(radians(90.833)) / (Math.cos(latitude) * Math.cos(declination)) -
        Math.tan(latitude) * Math.tan(declination),
    ) *
      180) /
    Math.PI;
  const sunsetUtcMin = 720 - 4 * (DEMO_SHOP_LONGITUDE - hourAngleDeg) - equationOfTimeMin;
  return new Date(midnightUtc + Math.round(sunsetUtcMin * 60_000));
}

/** The boat at sea's hours and the moments her record is written at. */
export type DemoAtSeaDeparture = {
  startsAt: Date;
  endsAt: Date;
  diveOne: { enteredAt: Date; exitedAt: Date; countedAt: Date };
  /** When the second dive went in; its count is the one still open. */
  diveTwoEnteredAt: Date;
  /** Sails at dusk, so the second dive is in the dark. */
  afterDark: boolean;
};

/** A plausibly finished dusk departure; `finishedAt` is the last diver count. */
export type DemoFinishedDuskDeparture = Omit<DemoAtSeaDeparture, "afterDark"> & {
  afterDark: true;
  finishedAt: Date;
};

/**
 * The boat at sea, mid roll call: sailed ~2h45m ago on a half-hour slot, dive 1 counted, dive 2's count open, due
 * back at least 15 minutes from now; nothing is written ahead of `now`. Day boat or dusk boat by that day's sunset.
 * Null outside booth hours (8 AM to 6 PM), before a 6:30 AM sailing, or in the evening gap.
 */
export function demoAtSeaDeparture(
  now = nowDate(),
  timeZone: string = DEMO_SHOP_TIMEZONE,
): DemoAtSeaDeparture | null {
  const localNow = utcToWallTime(now, timeZone);
  if (localNow.hour < DESK_OPENS_HOUR || localNow.hour >= DESK_CLOSES_HOUR) return null;

  const minute = 60 * 1000;
  const step = 30 * minute;
  const startsAt = new Date(
    Math.floor((now.getTime() - AT_SEA_SAILED_BEFORE_NOW_MIN * minute) / step) * step,
  );
  const wall = utcToWallTime(startsAt, timeZone);
  const sailsAt = wall.hour * 60 + wall.minute;
  const earliest = AT_SEA_EARLIEST_SAILING.hour * 60 + AT_SEA_EARLIEST_SAILING.minute;
  if (sailsAt < earliest) return null;
  const after = (minutes: number) => new Date(startsAt.getTime() + minutes * minute);
  const diveTwoEnteredAt = new Date(
    now.getTime() - AT_SEA_DIVE_TWO_ENTERED_BEFORE_NOW_MIN * minute,
  );
  const sunset = demoSunset(startsAt, timeZone).getTime();
  const lastUpFromDiveTwo = diveTwoEnteredAt.getTime() + AT_SEA_DIVE_TWO_LAST_UP_MIN * minute;
  const dayBoat = lastUpFromDiveTwo <= sunset - DAY_BOAT_UP_BEFORE_SUNSET_MIN * minute;
  const duskBoat =
    Math.abs(after(AT_SEA_DIVE_ONE.entered).getTime() - sunset) <=
    DUSK_ENTRY_WITHIN_SUNSET_MIN * minute;
  if (!dayBoat && !duskBoat) return null;
  return {
    startsAt,
    endsAt: new Date(startsAt.getTime() + DEMO_TODAY_DEPARTURE_MS),
    diveOne: {
      enteredAt: after(AT_SEA_DIVE_ONE.entered),
      exitedAt: after(AT_SEA_DIVE_ONE.exited),
      countedAt: after(AT_SEA_DIVE_ONE.counted),
    },
    diveTwoEnteredAt,
    afterDark: !dayBoat,
  };
}

/** The last dusk boat's finished roll call, for outside booth hours; every mark stays behind `now`. */
export function demoFinishedDuskDeparture(
  now = nowDate(),
  timeZone: string = DEMO_SHOP_TIMEZONE,
): DemoFinishedDuskDeparture | null {
  const localNow = utcToWallTime(now, timeZone);
  if (localNow.hour >= DESK_OPENS_HOUR && localNow.hour < DESK_CLOSES_HOUR) return null;

  const onDay = (day: typeof localNow): DemoFinishedDuskDeparture => {
    const sunset = demoSunset(wallTimeToUtc({ ...day, hour: 12, minute: 0 }, timeZone), timeZone);
    // The first dive goes in 25 minutes after sailing, so place the lines at
    // the half-hour slot nearest 25 minutes before sunset.
    const target = utcToWallTime(new Date(sunset.getTime() - 25 * 60_000), timeZone);
    const roundedMinute = Math.round((target.hour * 60 + target.minute) / 30) * 30;
    const startsAt = wallTimeToUtc(
      {
        ...target,
        hour: Math.floor(roundedMinute / 60),
        minute: roundedMinute % 60,
      },
      timeZone,
    );
    const after = (minutes: number) => new Date(startsAt.getTime() + minutes * 60_000);
    const endsAt = after(DEMO_TODAY_DEPARTURE_MS / 60_000);
    return {
      startsAt,
      endsAt,
      diveOne: {
        enteredAt: after(25),
        exitedAt: after(70),
        countedAt: after(75),
      },
      diveTwoEnteredAt: after(115),
      afterDark: true,
      finishedAt: after(DEMO_TODAY_DEPARTURE_MS / 60_000 - 5),
    };
  };

  const today = onDay(localNow);
  return now.getTime() >= today.finishedAt.getTime() ? today : onDay(addCalendarDays(localNow, -1));
}

/** The desk's day, shop-local: open at 8 AM, last signature by 6 PM. */
const DESK_OPENS_HOUR = 8;
const DESK_CLOSES_HOUR = 18;

/**
 * Moves a staff-recorded signature outside desk hours back to the last open hour, keeping minute and millisecond, so
 * a paper release never reads as signed at midnight on the departure log an insurer reads.
 */
export function withinDeskHours(instant: Date, timeZone: string = DEMO_SHOP_TIMEZONE): Date {
  const wall = utcToWallTime(instant, timeZone);
  if (wall.hour >= DESK_OPENS_HOUR && wall.hour < DESK_CLOSES_HOUR) return instant;
  const day =
    wall.hour < DESK_OPENS_HOUR
      ? utcToWallTime(new Date(instant.getTime() - DAY_MS), timeZone)
      : wall;
  const closing = wallTimeToUtc(
    {
      year: day.year,
      month: day.month,
      day: day.day,
      hour: DESK_CLOSES_HOUR - 1,
      minute: wall.minute,
    },
    timeZone,
  );
  return new Date(closing.getTime() + (instant.getTime() % 1_000));
}
