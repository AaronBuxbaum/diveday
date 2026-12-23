import { z } from "zod";
import { CERTIFICATION_LEVELS } from "@/lib/certifications/certification-levels";
import { CERTIFICATION_AGENCIES } from "@/lib/certifications/certification-options";
import { RENTAL_FIT_TEXT_LIMITS } from "@/lib/gear/rentals";
import { DIVER_EMAIL_MAX } from "@/lib/people/person-fields";
import { isOneOf } from "@/lib/platform/is-one-of";
import { calendarDateInTimezone, isValidCalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { isValidTimeZone } from "@/lib/time/format";
import { GROUP_RENTABLE_KINDS } from "./diver-status";

/**
 * **What the group list's forms accept**, read field by field into codes: the
 * page words each code, and a refusal hands back what was typed. Lengths are
 * the ones every other DiveDay form holds the same kind of text to.
 */

export const GROUP_TEXT_MAX = 120;
export const GROUP_PLACE_MAX = 200;
const PHONE_MAX = 40;
const CARD_NUMBER_MAX = 60;

export const START_FIELDS = [
  "name",
  "leaderName",
  "leaderEmail",
  "tripDate",
  "timeZone",
  "place",
  "boatName",
] as const;
export type StartField = (typeof START_FIELDS)[number];
export type GroupFieldError = "required" | "invalid" | "email" | "past";

const emailShape = z.email().max(DIVER_EMAIL_MAX);

/** One line of text: a typed line break never reaches an email's subject. */
function oneLine(value: string, max: number): string {
  return value.replace(/\s+/g, " ").trim().slice(0, max);
}

function text(values: Record<string, string>, field: string, max: number): string {
  return oneLine(values[field] ?? "", max);
}

/** The leader's start form. A trip already behind the leader's own zone is refused. */
export function parseStartForm(values: Record<StartField, string>) {
  const errors: Partial<Record<StartField, GroupFieldError>> = {};
  const data = {
    name: text(values, "name", GROUP_TEXT_MAX),
    leaderName: text(values, "leaderName", GROUP_TEXT_MAX),
    leaderEmail: text(values, "leaderEmail", DIVER_EMAIL_MAX).toLowerCase(),
    tripDate: text(values, "tripDate", 10),
    timeZone: text(values, "timeZone", 80),
    place: text(values, "place", GROUP_PLACE_MAX),
    boatName: text(values, "boatName", GROUP_TEXT_MAX) || null,
  };
  for (const field of ["name", "leaderName", "leaderEmail", "tripDate", "place"] as const) {
    if (!data[field]) errors[field] = "required";
  }
  if (data.leaderEmail && !emailShape.safeParse(data.leaderEmail).success) {
    errors.leaderEmail = "email";
  }
  if (!isValidTimeZone(data.timeZone)) errors.timeZone = "invalid";
  if (data.tripDate && !isValidCalendarDate(data.tripDate)) errors.tripDate = "invalid";
  else if (
    data.tripDate &&
    !errors.timeZone &&
    data.tripDate < calendarDateInTimezone(nowDate(), data.timeZone)
  ) {
    errors.tripDate = "past";
  }
  return Object.keys(errors).length > 0
    ? ({ ok: false, errors } as const)
    : ({ ok: true, data } as const);
}

/** The shared link's two boxes. */
export function parseJoinForm(values: { fullName: string; email: string }) {
  const fullName = oneLine(values.fullName, GROUP_TEXT_MAX);
  const email = values.email.trim().toLowerCase();
  const errors: Partial<Record<"fullName" | "email", GroupFieldError>> = {};
  if (!fullName) errors.fullName = "required";
  if (!email) errors.email = "required";
  else if (!emailShape.safeParse(email).success) errors.email = "email";
  return Object.keys(errors).length > 0
    ? ({ ok: false, errors } as const)
    : ({ ok: true, data: { fullName, email } } as const);
}

function oneOf<T extends string>(list: readonly T[], value: string | undefined): T | null {
  return isOneOf(list, value) ? value : null;
}

/**
 * The diver's answers. Every answer may be left blank, so a diver can save
 * half and come back; only a name is required. A month typed from the
 * future is refused: a last dive has happened.
 */
export function parseAnswersForm(form: Record<string, string | string[] | undefined>) {
  const one = (field: string) => {
    const value = form[field];
    return typeof value === "string" ? value.trim() : "";
  };
  const many = (field: string) => {
    const value = form[field];
    return Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
  };
  const errors: Partial<Record<"fullName" | "lastDiveMonth", GroupFieldError>> = {};
  const fullName = oneLine(one("fullName"), GROUP_TEXT_MAX);
  if (!fullName) errors.fullName = "required";
  const month = one("lastDiveMonth");
  let lastDiveMonth: string | null = null;
  if (month) {
    const first = `${month}-01`;
    if (!/^\d{4}-\d{2}$/.test(month) || !isValidCalendarDate(first))
      errors.lastDiveMonth = "invalid";
    else if (first > calendarDateInTimezone(nowDate(), "UTC")) errors.lastDiveMonth = "invalid";
    else lastDiveMonth = first;
  }
  const gear = one("gear");
  const rents =
    gear === "own"
      ? []
      : gear === "rent"
        ? GROUP_RENTABLE_KINDS.filter((kind) => many("rents").includes(kind))
        : null;
  const size = (field: string) =>
    rents && rents.length > 0 ? one(field).slice(0, RENTAL_FIT_TEXT_LIMITS.size) || null : null;
  const nitrox = one("nitrox");
  const data = {
    fullName,
    cardAgency: oneOf(CERTIFICATION_AGENCIES, one("cardAgency")),
    cardLevel: oneOf(CERTIFICATION_LEVELS, one("cardLevel")),
    cardNumber: one("cardNumber").slice(0, CARD_NUMBER_MAX) || null,
    nitrox: nitrox === "yes" ? true : nitrox === "no" ? false : null,
    lastDiveMonth,
    rents,
    bcdSize: size("bcdSize"),
    wetsuitSize: size("wetsuitSize"),
    bootSize: size("bootSize"),
    finSize: size("finSize"),
    weightPreference:
      one("weightPreference").slice(0, RENTAL_FIT_TEXT_LIMITS.weightPreference) || null,
    emergencyName: one("emergencyName").slice(0, GROUP_TEXT_MAX) || null,
    emergencyPhone: one("emergencyPhone").slice(0, PHONE_MAX) || null,
  };
  return Object.keys(errors).length > 0
    ? ({ ok: false, errors } as const)
    : ({ ok: true, data } as const);
}
