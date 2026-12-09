import type { GroupList } from "@/db/schema";
import { formatCalendarDate } from "@/lib/time/calendar-date";

/** The trip in one line: its day, where, and the boat when the leader named one. */
export function GroupTripLine({
  list,
  locale,
}: {
  list: Pick<GroupList, "tripDate" | "place" | "boatName">;
  locale: string;
}) {
  return (
    <p className="text-muted">
      {[formatCalendarDate(list.tripDate, locale), list.place, list.boatName]
        .filter(Boolean)
        .join(" · ")}
    </p>
  );
}
