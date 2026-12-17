import type { WeekShift } from "@/features/crew-and-boats/staffing-week";
import { formatTimeRange } from "@/lib/time/format";

/** A shift at rest: the range, and the note if there is one. */

export function ShiftFace({
  shift,
  locale,
  timeZone,
  isPast,
}: {
  shift: WeekShift;
  locale: string;
  timeZone: string;
  isPast: boolean;
}) {
  return (
    <span className={`flex flex-col ${isPast ? "text-muted" : ""}`}>
      <span className="font-medium tabular-nums">
        {formatTimeRange(shift.startsAt, shift.endsAt, locale, timeZone)}
      </span>
      {shift.note ? <span className="font-medium text-muted">{shift.note}</span> : null}
    </span>
  );
}
