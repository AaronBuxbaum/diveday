import Link from "next/link";
import { buttonClass } from "@/components/ui/button";
import { DateField, Field } from "@/components/ui/form";
import type { StaffTranslator } from "@/i18n/staff-messages";
import type { CalendarDate } from "@/lib/time/calendar-date";

/**
 * **Which days the picker shows, and the way to any other**. The picker opens on today and tomorrow
 * (`departurePickerWindow`); a caller asking for the 23rd is one date away rather than three pages
 * of departures away. A plain GET form, so it works before React owns the page and the chosen day
 * is a URL a staffer can come back to.
 */
export function DepartureDayNav({
  action,
  day,
  today,
  carry,
  t,
  className = "",
}: {
  /** The page's own path, without a query. */
  action: string;
  day: CalendarDate;
  today: CalendarDate;
  /** Query the page keeps across a jump: name to value. */
  carry: Record<string, string>;
  t: StaffTranslator;
  className?: string;
}) {
  return (
    <form action={action} method="get" className={`flex items-end gap-2 ${className}`}>
      {Object.entries(carry).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <Field label={t("bookings.new.day.label")} markRequired={false} className="w-44">
        <DateField name="from" defaultValue={day} min={today} required />
      </Field>
      <button type="submit" className={buttonClass({ variant: "secondary" })}>
        {t("bookings.new.day.show")}
      </button>
    </form>
  );
}

/**
 * The two steps through the days, under the list the way a pager sits under a page: a staffer reads
 * today and tomorrow first and only then wants the next two.
 */
export function DepartureDaySteps({
  earlierHref,
  laterHref,
  t,
  className = "",
}: {
  earlierHref: string | null;
  laterHref: string;
  t: StaffTranslator;
  className?: string;
}) {
  return (
    <div className={`flex items-center justify-between gap-3 ${className}`}>
      {earlierHref ? (
        <Link href={earlierHref} className={buttonClass({ variant: "secondary" })}>
          {t("bookings.new.day.earlier")}
        </Link>
      ) : (
        <span />
      )}
      <Link href={laterHref} className={buttonClass({ variant: "secondary" })}>
        {t("bookings.new.day.later")}
      </Link>
    </div>
  );
}
