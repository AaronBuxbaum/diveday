"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useActionState, useCallback, useEffect, useRef, useState } from "react";
import { getReturningDiverServerTime } from "@/app/actions/returning-diver-memory";
import { BookingPartyFields, type JuniorFacts } from "@/components/BookingPartyFields";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { SectionCard } from "@/components/ui/card";
import { ChoiceRow, choiceClass, controlClass, Field, FieldGrid } from "@/components/ui/form";
import { ShopNotice } from "@/components/ui/outcome";
import { StatusInView } from "@/components/ui/StatusInView";
import { LEAD_TITLE_CLASS, SECTION_TITLE_CLASS } from "@/components/ui/typography";
import {
  DIVER_PARTICIPANT_CHOICE_KEYS,
  DIVER_PARTICIPANT_CHOICE_UNPRICED_KEYS,
} from "@/i18n/participant-labels";
import type { DeskPayment } from "@/lib/desk-payment";
import { embedCalendarPath } from "@/lib/embed-routes";
import { formatDateTimeTz, formatMoneyScanned } from "@/lib/format";
import type { ShopCurrency } from "@/lib/money";
import { type ParticipantType, rentsGear } from "@/lib/participant-types";
import type { PassThroughFee } from "@/lib/pass-through-fee";
import { publicSchedulePath } from "@/lib/public-routes";
import { hasAnyRentalPricing, type LastGear, type RentalPricing } from "@/lib/rentals";
import {
  getOrCreateReturningDiverDeviceToken,
  snapshotReturningDiverClearGenerations,
} from "@/lib/returning-diver";
import { capacityLabel, initialBookingPartySize, MAX_PUBLIC_PARTY_SIZE } from "@/lib/trips";
import type { BookingFormTrip } from "../_lib/booking-form-trip";
import { type BookingFormState, bookSpot, joinWaitlist, type TripRef } from "../actions";
import { BookingGearFields } from "./BookingGearFields";
import { BookingSubmit, TripCreditChoice } from "./BookingSubmit";
import { KnownDiverPanel, type KnownDiverPanelProps } from "./KnownDiverPanel";
import { MoneyBlock, type MoneyBlockSeatLine } from "./MoneyBlock";

/**
 * Why the booking was refused, rendered inside the form beside the button that
 * was pressed — never above the form, where a party of three's worth of fields
 * puts it off screen. The staff-side equivalent is `FormStatus`
 * (src/components/ui/form.tsx); this one keeps the diver-facing `ShopNotice`
 * box, which is the weight a refused *purchase* deserves.
 */
function ErrorNotice({ message }: { message?: string }) {
  if (!message) return null;
  return (
    <ShopNotice tone="danger" className="mt-4">
      {message}
    </ShopNotice>
  );
}

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return (
    <span id={id} className="text-xs font-normal text-danger">
      {message}
    </span>
  );
}

function PartySizeNotice({ requested, remaining }: { requested: number; remaining: number }) {
  const t = useTranslations("booking");
  return requested > remaining ? (
    <p role="status" className="text-base text-muted">
      {t("partyExceedsSeats", { requested, remaining })}
    </p>
  ) : null;
}

export function WaitlistConfirmation({
  firstName,
  shopSlug,
  embed,
}: {
  firstName: string;
  shopSlug: string;
  embed?: boolean;
}) {
  const t = useTranslations();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    // The submitted form (and its focused button) has gone. Give keyboard
    // users a place to continue, unless they have already focused elsewhere.
    // StatusInView owns the minimal reveal after preserved scroll settles.
    if (document.activeElement === document.body) {
      heading.current?.focus({ preventScroll: true });
    }
  }, []);
  return (
    // A wait-list join isn't the earned win the rationed accent is for
    // (design/principles.md #3) — a seat isn't held yet, so this sits on the
    // same sunken material as the full-boat state it came from: a place in
    // line, not a seat on the boat. Only a real confirmed booking gets coral.
    <>
      <section role="status" className="rise-in rounded-panel bg-surface-sunken p-6">
        <h2 ref={heading} tabIndex={-1} className={`${SECTION_TITLE_CLASS} text-balance`}>
          {t("booking.waitlistConfirmedHeading", { name: firstName })}
        </h2>
        <p className="mt-2 text-muted">{t("booking.waitlistConfirmedBody")}</p>
        <Link
          href={embed ? embedCalendarPath(shopSlug) : publicSchedulePath(shopSlug)}
          className="mt-3 inline-flex min-h-11 items-center text-base font-medium text-primary hover:underline"
        >
          {t("common.backToSchedule")}
        </Link>
      </section>
      <StatusInView />
    </>
  );
}

export function TripSailedNotice({ shopSlug, embed }: { shopSlug: string; embed?: boolean }) {
  const t = useTranslations("booking");
  return (
    // Type only, no card: a sailed trip has nothing to sell and nothing to do
    // here, so it must not wear the same box as a live booking form — a state
    // with no action gets no frame (design/principles.md #10, remove until it
    // breaks). The one link is the whole surface.
    <section>
      <h2 className={`${SECTION_TITLE_CLASS} text-muted`}>{t("sailedHeading")}</h2>
      <p className="mt-1 text-muted">
        <Link
          href={embed ? embedCalendarPath(shopSlug) : publicSchedulePath(shopSlug)}
          className="font-medium text-primary hover:underline"
        >
          {t("sailedCheckSchedule")}
        </Link>{" "}
        {t("sailedForNext")}
      </p>
    </section>
  );
}

/**
 * A cancelled trip's own soft landing (task 13) — before this it fell through
 * to the same `notFound()` as a typo'd URL, a bare 404 with no way back for a
 * diver who followed a saved or shared link. `contactEmail` is optional: a
 * shop that hasn't set one just gets the schedule link.
 */
export function CancelledTripNotice({
  shopSlug,
  embed,
  contactEmail,
}: {
  shopSlug: string;
  embed?: boolean;
  contactEmail?: string | null;
}) {
  const t = useTranslations("booking");
  return (
    // This is very nearly the whole page a saved link lands on, so it speaks
    // in the masthead's own type rather than from inside a small gray box —
    // and like the sailed state, a departure with nothing to do gets no frame.
    <section>
      <h2 className={`${LEAD_TITLE_CLASS} text-balance`}>{t("cancelledHeading")}</h2>
      <p className="mt-2 text-muted">
        <Link
          href={embed ? embedCalendarPath(shopSlug) : publicSchedulePath(shopSlug)}
          className="font-medium text-primary hover:underline"
        >
          {t("sailedCheckSchedule")}
        </Link>{" "}
        {t("cancelledBody")}
      </p>
      {contactEmail ? (
        <p className="mt-2 text-muted">{t("cancelledContact", { contact: contactEmail })}</p>
      ) : null}
    </section>
  );
}

export function ConditionsHoldSection() {
  const t = useTranslations("booking");
  return (
    // Quiet type, not a second warning box: the conditions-hold banner under
    // the masthead already carries the warning tone, and `holdBody` points
    // back up at it. Two amber cards saying adjacent things was the page
    // warning the diver twice about one fact (design/principles.md #9).
    <section>
      <h2 className={SECTION_TITLE_CLASS}>{t("holdHeading")}</h2>
      <p className="mt-1 text-muted">{t("holdBody")}</p>
    </section>
  );
}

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

const INITIAL_BOOKING_STATE: BookingFormState = {};

/** Stable per-slot keys for the gear fieldsets — mirrors `BookingPartyFields`'s `diverSlots`. */
const GEAR_SLOTS = Array.from({ length: MAX_PUBLIC_PARTY_SIZE }, (_, index) => `gear-${index}`);

/** Everything `BookSpotSection` draws, assembled once by its caller and handed over as one object. */
export type BookSpotSectionContext = {
  groupRequestHref?: string;
  trip: BookingFormTrip;
  tripRef: TripRef;
  remaining: number;
  requestedPartySize?: number;
  /** False when the page anchors the conditions and this section together. */
  withAnchor?: boolean;
  /**
   * The snorkeler and rider seats this departure sells publicly, each at its
   * own price and deposit, resolved server-side (ADR
   * 20261007-participant-types). Empty on a departure that sells diver seats
   * only, and then the form asks nothing new.
   */
  otherSeatOffers?: ReadonlyArray<Omit<MoneyBlockSeatLine, "count">>;
  errorMessage?: string;
  /**
   * Whether the booking takes the card now, and `"test-mode"` when the checkout
   * it hands off to is Stripe test mode: only ever the canonical demo's (ADR
   * 20261009-demo-test-mode-payments). The same form and the same Stripe page;
   * the line under the button tells a visitor which card to use and that
   * nothing is charged.
   */
  payAtBooking: boolean | "test-mode";
  /**
   * Whether a code could apply to this booking at all (`tripMayTakeACode`).
   * The code box shows only then: an empty box on every paid booking sends a
   * diver hunting for a discount the shop never made.
   */
  offerCodeField?: boolean;
  perDiverPriceCents: number | null;
  /** The shop's currency — this is a list price, so it follows the shop, not a payment row. */
  currency: ShopCurrency;
  locale: string;
  /** The shop's rental catalog and price list — a gear step only renders when both offer something priced. */
  rentalItems: string[];
  rentalPricing: RentalPricing;
  /** A shop-configured third-party charge, shown separately from shop fare. */
  passThroughFee?: PassThroughFee | null;
  /**
   * Whether Stripe Tax is on for this shop (ADR
   * 20260826-stripe-tax-is-opt-in-and-provider-owned). When it is, the figure
   * above is not what the card is charged: tax is exclusive, computed by Stripe
   * from an address this page does not have, and added on top. The one number a
   * booking page must not surprise anyone with is the one they commit to, so
   * the page says so rather than quoting a total it cannot compute (issue
   * #1019).
   */
  taxEnabled?: boolean;
  /**
   * How the shop takes money at the desk (fifth-loop ideas, item 21), said
   * under "Due at the shop". Null says nothing.
   */
  deskPayment?: DeskPayment | null;
  /**
   * A course session's two priced halves, per diver (`courseCharges`), resolved
   * by the page so the arithmetic stays server-side. Null on an ordinary
   * charter, and each hides its own line in `MoneyBlock`.
   */
  courseFeeCents?: number | null;
  eLearningFeeCents?: number | null;
  /**
   * The per-diver deposit this checkout takes (`checkoutCharge`), or null when
   * it charges the full fare. Read only when the diver is paying now.
   */
  depositCents?: number | null;
  /** When the remainder is owed — the departure's own day. */
  balanceDueAt?: Date | null;
  /** The shop's zone. A date rendered without one reads in the host's (UTC). */
  timeZone: string;
  /**
   * The one sentence of fine print under the button (`TripTerms`) — the free
   * cancellation window, server-rendered by the page. Null when the shop
   * states none. Every *figure* moved into `MoneyBlock`.
   */
  terms?: React.ReactNode;
  /**
   * What a boat departure says about depth, so "Under 18" can ask a child's
   * age and show the junior rule for it. Absent on a course session.
   */
  junior?: JuniorFacts;
  /**
   * The diver this page was opened by, through their own handoff (ADR
   * 20260906-before-you-ask, decision 3): the panel's worded facts plus the
   * lead fields' prefill. Null on every cold visit, where nothing renders.
   */
  knownDiver?:
    | (KnownDiverPanelProps & {
        lead: { fullName: string; email: string | null; phone: string | null };
        /** Their last trip's gear, to start their own (the first) gear step from (item 40). */
        lastGear?: LastGear | null;
      })
    | null;
  /**
   * A signed-in diver's trip credit, when it covers the full fare of a plain
   * seat here (ADR 20261125-diver-sign-in). The attempt id makes a resubmit of
   * this form the same spend. Null for everyone else.
   */
  tripCredit?: { balanceCents: number; fareCents: number; attemptId: string } | null;
  /**
   * H-20260906-diveday-fill-already-knows b: offer one link to a cold-typed lead email that matches a diver on
   * file. Fire-and-forget — the form never hears back.
   */
  offerHandoff?: (email: string) => void;
  /**
   * Who this trip is for, already worded ("This trip is for divers with
   * …"), or null. The form's first line: one sentence, no box, read with the
   * party-size control it governs rather than above the card (UX audit #25).
   */
  requirement?: string | null;
};

/**
 * **The form, terminal** — the last thing on the page, with the money resolved
 * once directly above the button (ADR 20260827-the-divers-thread, decision 2).
 *
 * Three things this composition is not allowed to drift back into:
 *
 * - **No nested boxes.** Party, gear and the rest are hairline-separated steps
 *   of one sheet. The card is the only edge; every bordered fieldset inside it
 *   read as a second frame around a third.
 * - **One figure.** `MoneyBlock` owns every amount this card states, and it
 *   states exactly one at or above `text-lg`, inside the live people/date/total
 *   summary. The hero states the per-diver price; this block states the booking
 *   total and preserves the itemized fees, gear, deposit and balance.
 * - **Nothing under the button but fine print.** The free-cancellation sentence
 *   (`TripTerms`) and the counter-payment reassurance sit below the action. The requirement note is the
 *   form's first line, one sentence with no box around it: a sunken box here
 *   was a box inside a box, and a line above the card floated free of the
 *   party-size control it governs (UX audit #25).
 */
export function BookSpotSection({ context }: { context: BookSpotSectionContext }) {
  const {
    trip,
    withAnchor = true,
    tripRef,
    remaining,
    errorMessage,
    payAtBooking,
    offerCodeField = false,
    perDiverPriceCents,
    currency,
    locale,
    rentalItems,
    rentalPricing,
    passThroughFee,
    taxEnabled,
    deskPayment = null,
    courseFeeCents,
    eLearningFeeCents,
    depositCents,
    balanceDueAt,
    timeZone,
    terms,
    junior,
    knownDiver,
    offerHandoff,
    requirement = null,
    otherSeatOffers = [],
    tripCredit = null,
  } = context;
  const t = useTranslations("booking");
  const tRoot = useTranslations();
  const money = (cents: number) => formatMoneyScanned(cents, currency, locale);
  const [state, formAction] = useActionState(bookSpot.bind(null, tripRef), INITIAL_BOOKING_STATE);
  // `BookingPartyFields` owns the party-count control, so it reports changes
  // back up rather than this section duplicating that state — `MoneyBlock`
  // multiplies the fare by it.
  const initialSize = initialBookingPartySize(context.requestedPartySize ?? 1, remaining);
  const [partySize, setPartySize] = useState(initialSize);
  const [holdChoice, setHoldChoice] = useState(false);
  const [creditChoice, setCreditChoice] = useState(true);
  const groupHold = Boolean(payAtBooking && partySize > 1 && holdChoice);
  // What each person in the party is coming as, reported up by
  // `BookingPartyFields` the same way the size is. Only read when the
  // departure sells more than diver seats.
  const [partyTypes, setPartyTypes] = useState<ParticipantType[]>(() =>
    Array.from({ length: initialSize }, () => "diver"),
  );
  const [memorySlotUnavailable, setMemorySlotUnavailable] = useState(false);
  const typesOffered = otherSeatOffers.length > 0;
  const typeOf = (index: number): ParticipantType =>
    typesOffered ? (partyTypes[index] ?? "diver") : "diver";
  const diverCount = typesOffered
    ? partyTypes.filter((type) => type === "diver").length
    : partySize;
  const moneySeats: MoneyBlockSeatLine[] = otherSeatOffers.map((offer) => ({
    ...offer,
    count: typesOffered ? partyTypes.filter((type) => type === offer.type).length : 0,
  }));
  const priceWords = (cents: number | null) =>
    cents === null ? null : cents === 0 ? tRoot("participants.free") : money(cents);
  const choiceLabel = (type: ParticipantType, cents: number | null) => {
    const price = priceWords(cents);
    return price === null
      ? tRoot(DIVER_PARTICIPANT_CHOICE_UNPRICED_KEYS[type])
      : tRoot(DIVER_PARTICIPANT_CHOICE_KEYS[type], { price });
  };
  const participantChoices = typesOffered
    ? [
        {
          type: "diver" as const,
          label: choiceLabel("diver", perDiverPriceCents),
        },
        ...otherSeatOffers.map((offer) => ({
          type: offer.type,
          label: choiceLabel(offer.type, offer.fareCents),
        })),
      ]
    : undefined;
  // Per-diver gear subtotal, reported up by each `BookingGearFields` slot
  // (docs ADR 20260801-checkout-upsells-rental-gear) — summed into the running
  // total below so "3 divers × $120" becomes accurate once gear is added.
  const [gearSubtotals, setGearSubtotals] = useState<Record<number, number>>({});
  const onGearSubtotalChange = useCallback((index: number, cents: number) => {
    setGearSubtotals((current) =>
      current[index] === cents ? current : { ...current, [index]: cents },
    );
  }, []);
  const showGearFields = !groupHold && payAtBooking && hasAnyRentalPricing(rentalPricing);
  const passThroughTotalCents = (passThroughFee?.amountCents ?? 0) * partySize;
  // Shrinking the party leaves a stale subtotal behind for the dropped slot
  // (BookingGearFields unmounts, but its last report stays in state) — sum
  // only the indexes still in play.
  const activeGearIndexes = new Set(
    Array.from({ length: partySize }, (_, index) => index)
      .filter((index) => rentsGear(typeOf(index)))
      .map(String),
  );
  const gearTotalCents = showGearFields
    ? Object.entries(gearSubtotals)
        .filter(([index]) => activeGearIndexes.has(index))
        .reduce((sum, [, cents]) => sum + cents, 0)
    : 0;
  // Credit covers one plain diver seat with nothing added (ADR
  // 20261125-diver-sign-in); anything else books and pays as it always has.
  const creditOffered =
    tripCredit !== null && partySize === 1 && typeOf(0) === "diver" && gearTotalCents === 0;
  const usesCredit = creditOffered && creditChoice;
  const capacityLabelValue = capacityLabel(trip);
  const capacityText =
    capacityLabelValue.kind === "full"
      ? tRoot("fallback.full")
      : tRoot("fallback.spotsLeft", { count: capacityLabelValue.remaining });
  return (
    // The page's one neutral raised card: the booking form is what this page
    // exists for. Every supporting section sits flatter than this, sunken into
    // the page. The two weather warnings stand on the bed as tone panels, but
    // never beside this card: a conditions hold replaces it, and conditions
    // changed is shown only to a diver already booked.
    <SectionCard
      id={withAnchor ? "book" : undefined}
      // `padding="lg"` is `p-5 sm:p-6` — the exact spelling this card already
      // carried by hand, so the one raised card on the page keeps its geometry
      // and only its heading steps to the shared size.
      padding="lg"
      // No top margin, here or on any state that stands in this slot: the
      // page's `space-y-10` sets the distance above (pixel-craft class 4,
      // K-162), where each state used to carry a top margin of its own.
      className="scroll-mt-4"
      title={t(trip.course ? "courseHeading" : "heading")}
      actions={
        <span className="text-sm font-medium text-primary tabular-nums">{capacityText}</span>
      }
    >
      {/* No `description` any more. It quoted the per-diver price under the
          heading — the second of the five places this card said the money, on a
          page whose hero had already said it at figure scale. */}
      <form
        action={formAction}
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          const form = event.currentTarget;
          const remember = form.elements.namedItem("rememberBooker");
          if (!(remember instanceof HTMLInputElement) || !remember.checked || tripRef.embed) return;
          const token = getOrCreateReturningDiverDeviceToken(tripRef.shopSlug);
          const tokenField = form.elements.namedItem("returningDiverDeviceToken");
          const generationField = form.elements.namedItem("returningDiverDeviceGeneration");
          if (tokenField instanceof HTMLInputElement) tokenField.value = token ?? "";
          if (generationField instanceof HTMLInputElement) {
            generationField.value =
              snapshotReturningDiverClearGenerations()?.[tripRef.shopSlug] ?? "";
          }
          setMemorySlotUnavailable(!token);
        }}
      >
        <PartySizeNotice requested={context.requestedPartySize ?? 1} remaining={remaining} />
        {requirement ? <p className="text-sm text-muted">{requirement}</p> : null}
        <input type="hidden" name="returningDiverDeviceToken" defaultValue="" />
        <input type="hidden" name="returningDiverDeviceGeneration" defaultValue="" />
        {knownDiver ? (
          <KnownDiverPanel
            name={knownDiver.name}
            lines={knownDiver.lines}
            blankHref={knownDiver.blankHref}
            handoff={knownDiver.handoff}
            signOut={knownDiver.signOut}
          />
        ) : null}
        <BookingPartyFields
          maxPartySize={remaining}
          initialSize={initialSize}
          countControl="stepper"
          groupRequestHref={context.groupRequestHref}
          leadPhone
          fieldErrors={state.fieldErrors}
          rememberForShop={!tripRef.embed ? tripRef.shopSlug : null}
          getTrustedServerTime={getReturningDiverServerTime}
          onSizeChange={setPartySize}
          lead={knownDiver?.lead ?? null}
          onLeadEmailSettled={knownDiver || tripRef.embed ? undefined : offerHandoff}
          participantChoices={participantChoices}
          onTypesChange={setPartyTypes}
          junior={junior}
        />
        {!tripRef.embed ? (
          <ChoiceRow
            type="checkbox"
            name="rememberBooker"
            value="on"
            className="border-t border-border pt-3"
            onChange={(event) => {
              if (event.currentTarget.checked) {
                const token = getOrCreateReturningDiverDeviceToken(tripRef.shopSlug);
                setMemorySlotUnavailable(!token);
              } else {
                setMemorySlotUnavailable(false);
              }
            }}
          >
            {t("rememberOnDevice")}
          </ChoiceRow>
        ) : null}
        {memorySlotUnavailable ? (
          <p role="status" className="text-sm text-muted">
            {t("rememberUnavailable")}
          </p>
        ) : null}
        {/* A rider stays aboard and rents nothing, so no gear step. */}
        {showGearFields
          ? Array.from({ length: partySize }, (_, index) => index)
              .filter((index) => rentsGear(typeOf(index)))
              .map((index) => (
                <BookingGearFields
                  key={GEAR_SLOTS[index]}
                  participantType={typeOf(index)}
                  index={index}
                  showDiverLabel={partySize > 1}
                  rentalItems={rentalItems}
                  course={trip.course}
                  pricing={rentalPricing}
                  plannedDives={trip.plannedDives}
                  currency={currency}
                  onSubtotalChange={onGearSubtotalChange}
                  asLastTime={index === 0 ? (knownDiver?.lastGear ?? null) : null}
                />
              ))
          : null}
        {/* This anonymous booking form does not collect certification. After
            booking, the scoped `/ready/<token>` link lets its bearer submit
            pending evidence for that booking. */}
        {/* Browser-required acknowledgement only: it is not persisted, does not
            verify age, and does not add a server-side age refusal (H-20260724-minimum-age-gate-fail). */}
        {trip.course?.minimumAge ? (
          <label className="flex min-h-11 items-start gap-2 border-t border-border pt-4 text-sm">
            <input
              type="checkbox"
              name="ageAttestation"
              required
              className={`${choiceClass} mt-0.5`}
            />
            {t("ageAttestation", { age: trip.course.minimumAge })}
          </label>
        ) : null}
        {/* After booking, each diver's `/ready/<token>` link can be used to
            provide dive intent. */}
        {creditOffered && tripCredit ? (
          <TripCreditChoice
            attemptId={tripCredit.attemptId}
            balance={money(tripCredit.balanceCents)}
            fare={money(tripCredit.fareCents)}
            checked={creditChoice}
            onChange={setCreditChoice}
          />
        ) : null}
        {payAtBooking && !groupHold && !usesCredit && offerCodeField ? (
          <FieldGrid columns={1} className="max-w-64 border-t border-border pt-4">
            {/* A shop-wide code and a trip-scoped last-minute deal are typed
                  into the same box — the diver has no idea which kind they were
                  handed, and the server resolves both (docs ADR
                  20260729-shop-promo-codes). */}
            <Field
              label={t("promoLabel")}
              hint={t("promoHint")}
              description={
                <FieldError id="promoCode-error" message={state.fieldErrors?.promoCode} />
              }
            >
              <input
                name="promoCode"
                autoComplete="off"
                maxLength={40}
                aria-invalid={state.fieldErrors?.promoCode ? "true" : undefined}
                aria-describedby={state.fieldErrors?.promoCode ? "promoCode-error" : undefined}
                className={`${controlClass} uppercase`}
              />
            </Field>
          </FieldGrid>
        ) : null}
        {/* The money, said once, immediately above the button that commits to
            it. Five `text-sm` siblings scattered through this form did this job
            before — see `MoneyBlock`. */}
        {payAtBooking && partySize > 1 ? (
          <div className="border-t border-border pt-4">
            <ChoiceRow
              type="checkbox"
              name="groupHold"
              checked={holdChoice}
              onChange={(event) => setHoldChoice(event.target.checked)}
            >
              {t("holdGroup")}
            </ChoiceRow>
            {groupHold ? <p className="mt-1 text-base text-muted">{t("holdGroupNote")}</p> : null}
          </div>
        ) : null}
        {/* On credit, the note above already states the fare and what covers it. */}
        {perDiverPriceCents === null || groupHold || usesCredit ? null : (
          <MoneyBlock
            summary={
              balanceDueAt
                ? { people: partySize, when: formatDateTimeTz(balanceDueAt, locale, timeZone) }
                : undefined
            }
            context={{
              fareCents: perDiverPriceCents,
              partySize: diverCount,
              otherSeats: moneySeats,
              gearCents: gearTotalCents,
              courseFeeCents: courseFeeCents ?? null,
              eLearningFeeCents: eLearningFeeCents ?? null,
              passThroughFeeLine: passThroughFee
                ? t("passThroughFee", {
                    name: passThroughFee.name,
                    price: money(passThroughFee.amountCents),
                  })
                : null,
              passThroughTotalCents,
              // When Stripe Tax is enabled, tax is added at checkout;
              // counter-payment bookings have no checkout tax line.
              taxLine: taxEnabled && payAtBooking ? "checkout" : "none",
              dueNow: payAtBooking ? "checkout" : "at_shop",
              deskPayment,
              depositCents: depositCents ?? null,
              balanceDueAt: balanceDueAt ?? null,
              currency,
              locale,
              timeZone,
            }}
            className="border-t border-border pt-4"
          />
        )}
        <BookingSubmit
          payAtBooking={payAtBooking}
          groupHold={groupHold}
          usesCredit={usesCredit}
          course={Boolean(trip.course)}
          remaining={remaining}
          partySize={partySize}
          terms={terms}
        >
          <ErrorNotice message={state.error ?? errorMessage} />
        </BookingSubmit>
      </form>
    </SectionCard>
  );
}
