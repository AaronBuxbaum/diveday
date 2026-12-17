"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useActionState } from "react";
import type { BookingFormTrip } from "@/app/s/[shopSlug]/trips/[id]/_lib/booking-form-trip";
import { joinWaitlist, type TripRef } from "@/app/s/[shopSlug]/trips/[id]/actions";
import { BookingPartyFields } from "@/components/BookingPartyFields";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { SECTION_TITLE_CLASS } from "@/components/ui/typography";
import { embedCalendarPath } from "@/lib/public-site/embed-routes";
import { publicSchedulePath } from "@/lib/public-site/public-routes";
import { MAX_PUBLIC_PARTY_SIZE } from "@/lib/trips/trips";
import { ErrorNotice } from "./BookingNotices";
import { INITIAL_BOOKING_STATE } from "./BookSpotSection";

export function TripFullSection({
  requestedPartySize = 1,
  shopSlug,
  trip,
  tripRef,
  errorMessage,
  alternatives = [],
  terms,
  offerWaitlist = true,
  requirement = null,
  withAnchor = true,
}: {
  requestedPartySize?: number;
  shopSlug: string;
  trip: BookingFormTrip;
  tripRef: TripRef;
  errorMessage?: string;
  /** The same money fine print (`TripTerms`) the open form renders beside its button. */
  terms?: React.ReactNode;
  /** Whether the shop keeps a last-minute list to point a diver at. */
  /** Whether the shop keeps a wait list (the Features page); off, no form to join one. */
  offerWaitlist?: boolean;
  /** Who this trip is for, already worded ("This trip is for divers with …"), or null. */
  requirement?: string | null;
  /** False when the page anchors the conditions and this section together. */
  withAnchor?: boolean;
  /**
   * Up to two departures worth offering instead, already chosen by `similarDepartures` and dated in
   * the shop's own zone.
   */
  alternatives?: readonly {
    tripId: string;
    title: string;
    href: string;
    when: string;
    reason: "same_run" | "same_course" | "same_site";
  }[];
}) {
  const waitlistLimit = Math.min(trip.capacity, MAX_PUBLIC_PARTY_SIZE);
  const waitlistTooSmall = requestedPartySize > waitlistLimit;
  // A refusal answers in place, so what the diver typed stays (diver-public-12).
  const [waitlistState, waitlistAction] = useActionState(
    joinWaitlist.bind(null, tripRef),
    INITIAL_BOOKING_STATE,
  );
  const t = useTranslations("booking");
  const tTrip = useTranslations("trip");
  return (
    // Same `#book` anchor as `BookSpotSection` below — the sticky mobile CTA (trips/[id]/page.tsx)
    // targets it whether or not the trip is full, so a full boat still lands the diver on a real
    // next step (the wait list) instead of nowhere.
    <section
      id={withAnchor ? "book" : undefined}
      className="scroll-mt-4 rounded-panel bg-surface-sunken p-5 sm:p-6"
    >
      <h2 className={SECTION_TITLE_CLASS}>{t("fullHeading")}</h2>
      {alternatives.length === 0 && !offerWaitlist ? (
        <p className="mt-2">
          <Link
            href={tripRef.embed ? embedCalendarPath(shopSlug) : publicSchedulePath(shopSlug)}
            className="font-medium text-primary hover:underline"
          >
            {t("findAnotherTrip")}
          </Link>
        </p>
      ) : null}
      {alternatives.length > 0 ? (
        <ul className="mt-4 flex flex-col gap-2">
          {alternatives.map((alternative) => (
            <li key={alternative.tripId} className="text-sm">
              <Link href={alternative.href} className="font-medium text-primary hover:underline">
                {alternative.title}
              </Link>{" "}
              <span className="text-muted">
                {t(
                  alternative.reason === "same_run"
                    ? "alternativeSameRun"
                    : alternative.reason === "same_course"
                      ? "alternativeSameCourse"
                      : "alternativeSameSite",
                  { date: alternative.when },
                )}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {offerWaitlist ? (
        <form
          action={waitlistAction}
          className="mt-6 flex flex-col gap-4 border-t border-border pt-6"
        >
          <div>
            <h3 className="font-semibold">{t("waitlistHeading")}</h3>
            <p className="mt-1 text-sm text-muted">{t("waitlistBody")}</p>
            {requirement ? <p className="mt-1 text-sm text-muted">{requirement}</p> : null}
            {trip.course?.minimumAge ? (
              <p className="mt-1 text-sm text-muted">
                {tTrip("minimumAge", { age: trip.course.minimumAge })}
              </p>
            ) : null}
          </div>
          {/* Name and email, and the party's count: no phone (and so no
              texting consent) and no certification question for a seat
              that may never open. Booking
              asks both when a seat does. */}
          {waitlistTooSmall ? (
            <p className="text-base text-muted">
              {t("waitlistPartyExceedsLimit", {
                requested: requestedPartySize,
                limit: waitlistLimit,
              })}
            </p>
          ) : null}
          <BookingPartyFields
            maxPartySize={trip.capacity}
            initialSize={requestedPartySize}
            leadOnly
            fieldErrors={waitlistState.fieldErrors}
          />
          {trip.capacity > 1 ? (
            <p className="text-sm text-muted">{t("waitlistPartyHint")}</p>
          ) : null}
          <div>
            <SubmitButton
              pendingLabel={t("waitlistJoining")}
              className={buttonClass({ busy: true })}
            >
              {t("waitlistHeading")}
            </SubmitButton>
            {/* Same placement as the open form: the fine print sits under the
              button it qualifies. */}
            {terms}
            <ErrorNotice message={waitlistState.error ?? errorMessage} />
          </div>
        </form>
      ) : null}
    </section>
  );
}
