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
  /**
   * The same money fine print (`TripTerms`) the open form renders beside its
   * button. A wait-list join commits the diver to these terms the moment a
   * seat opens, so a full boat states them too — before this they rendered
   * only on the open state, and a deposit-taking trip's cancellation window
   * vanished the moment it sold out.
   */
  terms?: React.ReactNode;
  /** Whether the shop keeps a last-minute list to point a diver at. */
  /** Whether the shop keeps a wait list (the Features page); off, no form to join one. */
  offerWaitlist?: boolean;
  /**
   * Who this trip is for, already worded ("This trip is for divers with
   * …"), or null. One unboxed line inside the form it governs (UX audit #25).
   */
  requirement?: string | null;
  /** False when the page anchors the conditions and this section together. */
  withAnchor?: boolean;
  /**
   * Up to two departures worth offering instead (issue #1166, D06), already
   * chosen by `similarDepartures` and dated in the shop's own zone. Empty
   * whenever nothing is genuinely similar, which is most of the time — the
   * boundary is "relevant alternatives or none", and the link to the whole
   * schedule above already covers "show me anything".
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
    // Same `#book` anchor as `BookSpotSection` below — the sticky mobile CTA
    // (trips/[id]/page.tsx) targets it whether or not the trip is full
    // (task 12), so a full boat still lands the diver on a real next step
    // (the wait list) instead of nowhere.
    //
    // Sunken material, no border, on purpose: the open state is the page's one
    // raised card, and a boat with no seats must not wear the same surface —
    // full *feels* like less is on offer before a word is read. The wait list
    // is still a real form, so it keeps the full form treatment inside.
    //
    // The heading is `text-lg`, the one size `SectionCard` renders, because
    // this section and the open booking form are alternates in the same slot:
    // when the open form moved onto the shared card, the four states that
    // replace it were briefly a size louder — "This trip is full" shouting
    // over "Grab a spot".
    <section
      id={withAnchor ? "book" : undefined}
      className="scroll-mt-4 rounded-panel bg-surface-sunken p-5 sm:p-6"
    >
      {/* The panel leads with the fact, then the alternatives, then the
          wait list (visual review 2026-10-24, B57). */}
      <h2 className={SECTION_TITLE_CLASS}>{t("fullHeading")}</h2>
      {/* With no other boat to name and no list to join, the panel still
          leaves a way on rather than ending on its heading. */}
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
      {/* **The shop's own better answer**, above the wait list rather than
          under it: a diver who would happily take Thursday should meet
          Thursday before they queue for a seat that may never open (issue
          #1166). Two at most, each saying why it is here — an unexplained list
          of other boats is the schedule page with extra steps. */}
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
            {/* The open form states the age with its attestation checkbox; the
              wait list has no such checkbox, so a course's minimum age is said
              here in plain words — a parent deciding whether to queue their
              kid needs the answer before a seat opens, not after (task 23). */}
            {trip.course?.minimumAge ? (
              <p className="mt-1 text-sm text-muted">
                {tTrip("minimumAge", { age: trip.course.minimumAge })}
              </p>
            ) : null}
          </div>
          {/* A party waits together as one lead with a count, invited when that
            many seats are free (fourth review, item 34). Up to the boat's own
            seats: a party bigger than the boat is a charter, and the line
            under the count says to ask the shop. Nobody else's name is asked
            for a seat that may never open, nor the lead's "Under 18": nothing
            is signed until a seat is booked. */}
          {/* Name and email, and the party's count: no phone (and so no
              texting consent) and no certification question for a seat
              that may never open (visual review 2026-10-24, B57). Booking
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
          {/* Two joiners from one couple would each count the couple, so the
            shop reads demand that is not there (dive-domain review r4-4, N8). */}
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
