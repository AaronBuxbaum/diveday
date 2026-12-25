"use client";

import { type RefObject, useState } from "react";
import { useFormValue } from "@/components/use-form-value";
import type { MeetingDayHours } from "@/lib/trips/trip-days";

/** A day after day one: its date, the hours it shows, and its own hours, null while it follows day one's. */
export type LaterMeetingDay = {
  date: string;
  hours: MeetingDayHours;
  ownHours: MeetingDayHours | null;
};

/** Whole days from `from` to `to`, both `YYYY-MM-DD`; NaN when either is not a date. */
function daysBetween(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000);
}

/** `date` moved by `days`, as `YYYY-MM-DD`; empty when `date` is not one. */
function shifted(date: string, days: number): string {
  const at = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(at)) return "";
  return new Date(at + days * 86_400_000).toISOString().slice(0, 10);
}

/** Each day's offset from day one; a day with no date yet is the day after the one before it. */
function offsetsFor(days: number, chosen: readonly number[]): number[] {
  const offsets: number[] = [];
  for (let index = 0; index < days; index += 1) {
    offsets.push(chosen[index] ?? (offsets[index - 1] ?? 0) + 1);
  }
  return offsets;
}

/**
 * **The later days of a departure, held as offsets from the form's own `date`** and seeded from
 * the stored dates and hours once the form's first day has been read. No day is offered before then.
 */
export function useMeetingDays(
  anchor: RefObject<HTMLInputElement | null>,
  {
    maxDays,
    defaultCount,
    defaultLaterDates,
    defaultLaterHours,
  }: {
    maxDays: number;
    defaultCount: number;
    defaultLaterDates: readonly string[];
    defaultLaterHours: readonly MeetingDayHours[];
  },
) {
  const firstDate = useFormValue(anchor, "date");
  const firstStart = useFormValue(anchor, "startTime");
  const firstEnd = useFormValue(anchor, "endTime");
  const [count, setCount] = useState(defaultCount);
  // What is in the box while it is typed into: empty is a moment, not a zero.
  const [typed, setTyped] = useState(String(defaultCount));
  const [offsets, setOffsets] = useState<number[] | null>(null);
  const [hours, setHours] = useState<(MeetingDayHours | null)[] | null>(null);

  if (hours === null && firstStart !== null && firstEnd !== null) {
    setHours(
      defaultLaterHours.map((day) =>
        day.start === firstStart && day.end === firstEnd ? null : day,
      ),
    );
  }
  if (offsets === null && firstDate) {
    setOffsets(
      defaultLaterDates.map((date) => daysBetween(firstDate, date)).filter(Number.isFinite),
    );
  }

  const laterOffsets = offsetsFor(Math.max(0, Math.min(count, maxDays) - 1), offsets ?? []);
  const ownHours = hours ?? [];
  const firstHours = { start: firstStart ?? "", end: firstEnd ?? "" };

  return {
    typed,
    days: firstDate
      ? laterOffsets.map((offset, index): LaterMeetingDay => {
          const own = ownHours[index] ?? null;
          return { date: shifted(firstDate, offset), hours: own ?? firstHours, ownHours: own };
        })
      : [],
    typeCount(text: string) {
      setTyped(text);
      // Nothing to commit until it parses; the later days wait.
      if (text.trim() === "" || !Number.isFinite(Number(text))) return;
      const value = Number(text);
      setCount(value);
      setOffsets(laterOffsets.slice(0, Math.max(0, value - 1)));
      setHours(ownHours.slice(0, Math.max(0, value - 1)));
    },
    settleCount: () => setTyped(String(count)),
    setDate(index: number, date: string) {
      if (!firstDate) return;
      const offset = daysBetween(firstDate, date);
      if (!Number.isFinite(offset)) return;
      setOffsets(laterOffsets.with(index, offset));
    },
    setHour(index: number, edge: "start" | "end", value: string) {
      const next = laterOffsets.map((_, day) => ownHours[day] ?? null);
      next[index] = { ...(next[index] ?? firstHours), [edge]: value };
      setHours(next);
    },
  };
}
