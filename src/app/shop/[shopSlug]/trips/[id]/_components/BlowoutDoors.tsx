import Link from "next/link";
import { Suspense } from "react";
import { buttonClass } from "@/components/ui/button";
import { canPerson } from "@/db/accounts/authz";
import { getDb } from "@/db/client";
import { shopPath } from "@/lib/platform/staff-notices";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { blowoutPath } from "./blowout/blowout-path";

const DOOR_CLASS = buttonClass({ variant: "danger-ghost", flush: true });

/**
 * The departure's two doors to a weather call, on Edit trip: this boat
 * alone (ADR 20260804-blowout-cascade), or every boat of its day (ADR
 * 20261009-day-weather-call) — a front that closes the harbour closes it for
 * every boat that morning. The day door shows only to the roles that may call
 * a whole day (`can(…, "callDayBlowout")`: owner, manager, captain).
 *
 * Neither carries a caption, because the page each opens is one: its lead says
 * what calling it does, and it is the confirm.
 *
 * The trip door paints with the page; the day door waits on one role read, so
 * it streams in its own `<Suspense>` beside it rather than holding the card
 * (and the page above it) until the read lands. Nothing stands in for it.
 */
export function BlowoutDoors({
  shop,
  personId,
  tripId,
  startsAt,
  tripLabel,
  dayLabel,
}: {
  shop: { id: string; slug: string; timezone: string };
  personId: string;
  tripId: string;
  startsAt: Date;
  tripLabel: string;
  dayLabel: string;
}) {
  return (
    <>
      <Link href={blowoutPath(shop.slug, tripId)} className={DOOR_CLASS}>
        {tripLabel}
      </Link>
      <Suspense fallback={null}>
        <DayBlowoutDoor shop={shop} personId={personId} startsAt={startsAt} label={dayLabel} />
      </Suspense>
    </>
  );
}

/** The whole-day door, for the roles that may call a day (`canPerson(…, "callDayBlowout")`). */
async function DayBlowoutDoor({
  shop,
  personId,
  startsAt,
  label,
}: {
  shop: { id: string; slug: string; timezone: string };
  personId: string;
  startsAt: Date;
  label: string;
}) {
  if (!(await canPerson(await getDb(), shop.id, personId, "callDayBlowout"))) return null;
  const day = calendarDateInTimezone(startsAt, shop.timezone);
  return (
    <Link href={shopPath(shop.slug, "schedule", "blowout", "day", day)} className={DOOR_CLASS}>
      {label}
    </Link>
  );
}
