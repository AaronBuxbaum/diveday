import type { Metadata } from "next";
import { canPersonCallDayBlowout } from "@/db/trips/blowouts";
import { isValidCalendarDate } from "@/lib/time/calendar-date";
import { staffPage } from "../../../../_components/declare-staff-page";
import { DayBlowoutPageBody } from "./page-body";

// The blow-out family's contract (ADR 20260804-instant-navigation): this
// segment's `loading.tsx` paints first, and nothing above it reads the request.
export const instant = true;

export const metadata: Metadata = {
  title: "Weather blow-out for the day — DiveDay",
};

export default staffPage(DayBlowoutPageBody, {
  allow: canPersonCallDayBlowout,
  refusal: { notice: "day-blowout-not-authorized" },
  segments: { date: isValidCalendarDate },
});
