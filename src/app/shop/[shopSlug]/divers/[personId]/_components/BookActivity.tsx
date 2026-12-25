import { seatExistingDiverAction } from "@/app/actions/seat-diver";
import { AutoOpenDetails } from "@/components/AutoOpenDetails";
import { Pager, staffPagerWords } from "@/components/Pager";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { sectionCardClass } from "@/components/ui/card";
import { DisclosureCaret } from "@/components/ui/DisclosureCaret";
import { controlClass, Field, FieldGrid } from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { formatCalendarDate, groupByLocalDay } from "@/lib/time/calendar-date";
import { formatTime } from "@/lib/time/format";
import { bookingPageHref } from "../_lib/record-query";
import { DiverFormStatus, type DiverNotice } from "./NoticeBanner";
import type { DiverProfile, Shop, UpcomingTrip } from "./shared";

/**
 * **"Add a booking" — the record's one primary act**, and the picker it discloses in place (ADR
 * 20260827-people-not-lists, decision 1).
 */
export function BookActivity({
  diver,
  shop,
  locale,
  t,
  status,
  upcoming,
  shopSlug,
  personId,
  pagination,
  query,
}: {
  diver: DiverProfile;
  shop: Shop;
  locale: string;
  t: StaffTranslator;
  /** This form's own outcome: the seat that landed, or the gate that refused it. */
  status?: DiverNotice;
  upcoming: UpcomingTrip[];
  shopSlug: string;
  personId: string;
  pagination?: { page: number; pageCount: number };
  query?: Record<string, string | string[] | undefined>;
}) {
  const page = pagination?.page ?? 1;
  return (
    <AutoOpenDetails
      openOnHash="book-departure"
      open={Boolean(status) || page > 1}
      className="group open:w-full"
    >
      <summary
        id="book-departure"
        className={buttonClass({
          className: "w-fit cursor-pointer list-none [&::-webkit-details-marker]:hidden",
        })}
      >
        {t("divers.bookActivity.bookDeparture")}
        <DisclosureCaret direction="down" className="group-open:rotate-180" />
      </summary>
      <form
        action={seatExistingDiverAction.bind(null, "diver")}
        className={sectionCardClass({ className: "mt-3 w-full" })}
      >
        <input type="hidden" name="personId" value={personId} />
        {upcoming.length > 0 ? (
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <FieldGrid columns={1} className="flex-1">
              <Field label={t("divers.bookActivity.courseOrDiveLabel")}>
                <Select key={page} name="tripId" required defaultValue="" className={controlClass}>
                  <option value="" disabled>
                    {t("divers.bookActivity.chooseActivity")}
                  </option>
                  {groupByLocalDay(upcoming, shop.timezone, (trip) => trip.startsAt).map(
                    (group) => (
                      <optgroup key={group.day} label={formatCalendarDate(group.day, locale)}>
                        {group.items.map((trip) => (
                          <option key={trip.id} value={trip.id}>
                            {formatTime(trip.startsAt, locale, shop.timezone)} ·{" "}
                            {trip.course ? `${trip.course.title} — ` : ""}
                            {trip.title}
                          </option>
                        ))}
                      </optgroup>
                    ),
                  )}
                </Select>
              </Field>
            </FieldGrid>
            <SubmitButton
              pendingLabel={t("divers.bookActivity.booking")}
              className={buttonClass({ variant: "secondary" })}
            >
              {t("divers.bookActivity.bookActivityButton")}
            </SubmitButton>
          </div>
        ) : (
          <p className="text-base text-muted">{t("divers.bookActivity.noOpenActivities")}</p>
        )}
        <Pager
          page={page}
          pageCount={pagination?.pageCount ?? 1}
          href={(target) => bookingPageHref(shopSlug, personId, query ?? {}, target)}
          words={{
            ...staffPagerWords(t),
            previous: t("divers.bookActivity.earlierDepartures"),
            next: t("divers.bookActivity.laterDepartures"),
          }}
        />
        <DiverFormStatus status={status} className="mt-3" />
        {upcoming.length > 0 && !diver.person.email ? (
          <p className="mt-3 text-sm text-muted">{t("divers.bookActivity.noEmailNote")}</p>
        ) : null}
      </form>
    </AutoOpenDetails>
  );
}
