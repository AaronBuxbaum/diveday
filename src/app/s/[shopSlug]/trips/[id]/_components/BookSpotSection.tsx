"use client";

import { useTranslations } from "next-intl";
import { useActionState, useCallback, useReducer, useState } from "react";
import { getReturningDiverServerTime } from "@/app/actions/returning-diver-memory";
import type { BookingFormTrip } from "@/app/s/[shopSlug]/trips/[id]/_lib/booking-form-trip";
import {
  type BookingFormState,
  bookSpot,
  type TripRef,
} from "@/app/s/[shopSlug]/trips/[id]/actions";
import { BookingPartyFields } from "@/components/BookingPartyFields";
import type { JuniorFacts } from "@/components/PartyMemberChoices";
import { SectionCard } from "@/components/ui/card";
import { ChoiceRow, choiceClass, controlClass, Field, FieldGrid } from "@/components/ui/form";
import type { DiverTranslator } from "@/i18n/messages";
import {
  type BookingParty,
  type BookingPartyEvent,
  changeBookingParty,
  type GearChoice,
  type GearStart,
  gearOf,
  holdsGroup,
  partyGearCents,
  startingGear,
} from "@/lib/bookings/booking-party";
import { type ParticipantType, rentsGear } from "@/lib/bookings/participant-types";
import {
  getOrCreateReturningDiverDeviceToken,
  snapshotReturningDiverClearGenerations,
} from "@/lib/bookings/returning-diver";
import { hasAnyRentalPricing, type LastGear, type RentalPricing } from "@/lib/gear/rentals";
import type { DeskPayment } from "@/lib/money/desk-payment";
import type { ShopCurrency } from "@/lib/money/money";
import type { PassThroughFee } from "@/lib/money/pass-through-fee";
import type { TaxLine } from "@/lib/money/tax";
import { formatDateTimeTz, formatMoneyScanned } from "@/lib/time/format";
import { capacityLabel, initialBookingPartySize, MAX_PUBLIC_PARTY_SIZE } from "@/lib/trips/trips";
import { BookingGearFields } from "./BookingGearFields";
import { ErrorNotice, FieldError, PartySizeNotice } from "./BookingNotices";
import { BookingSubmit, TripCreditChoice } from "./BookingSubmit";
import { KnownDiverPanel, type KnownDiverPanelProps } from "./KnownDiverPanel";
import { MoneyBlock, type MoneyBlockSeatLine } from "./MoneyBlock";

export const INITIAL_BOOKING_STATE: BookingFormState = {};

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
   * The snorkeler and rider seats this departure sells publicly, each at its own price and deposit,
   * resolved server-side (ADR 20261007-participant-types).
   */
  otherSeatOffers?: ReadonlyArray<Omit<MoneyBlockSeatLine, "count">>;
  errorMessage?: string;
  /**
   * Whether the booking takes the card now, and `"test-mode"` when the checkout it hands off to is
   * Stripe test mode: only ever the canonical demo's (ADR 20261009-demo-test-mode-payments).
   */
  payAtBooking: boolean | "test-mode";
  /** Whether a code could apply to this booking at all (`tripMayTakeACode`). */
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
   * Whether Stripe Tax is on for this shop (ADR 20260826-stripe-tax-is-opt-in-and-provider-owned).
   */
  taxLine?: TaxLine;
  /** How the shop takes money at the desk, said under "Due at the shop". */
  deskPayment?: DeskPayment | null;
  /**
   * A course session's two priced halves, per diver (`courseCharges`), resolved by the page so the
   * arithmetic stays server-side.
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
   * The one sentence of fine print under the button (`TripTerms`) — the free cancellation window,
   * server-rendered by the page.
   */
  terms?: React.ReactNode;
  /**
   * What a boat departure says about depth, so "Under 18" can ask a child's
   * age and show the junior rule for it. Absent on a course session.
   */
  junior?: JuniorFacts;
  /**
   * The diver this page was opened by, through their own handoff (ADR 20260906-before-you-ask,
   * decision 3): the panel's worded facts plus the lead fields' prefill.
   */
  knownDiver?:
    | (KnownDiverPanelProps & {
        lead: { fullName: string; email: string | null; phone: string | null };
        /** Their last trip's gear, to start their own (the first) gear step from (item 40). */
        lastGear?: LastGear | null;
      })
    | null;
  /**
   * A signed-in diver's trip credit, when it covers the full fare of a plain seat here (ADR
   * 20261125-diver-sign-in).
   */
  tripCredit?: { balanceCents: number; fareCents: number; attemptId: string } | null;
  /**
   * H-20260906-diveday-fill-already-knows b: offer one link to a cold-typed lead email that matches a diver on
   * file. Fire-and-forget — the form never hears back.
   */
  offerHandoff?: (email: string) => void;
  /** Who this trip is for, already worded ("This trip is for divers with …"), or null. */
  requirement?: string | null;
};

type SeatOffers = NonNullable<BookSpotSectionContext["otherSeatOffers"]>;

/** "Diver · $120", one for each seat the party may choose between. */
function seatChoices(
  diverCents: number | null,
  offers: SeatOffers,
  money: (cents: number) => string,
  t: DiverTranslator,
) {
  const priceWords = (cents: number | null) =>
    cents === null ? null : cents === 0 ? t("participants.free") : money(cents);
  const choiceLabel = (type: ParticipantType, cents: number | null) => {
    const price = priceWords(cents);
    return price === null
      ? t(`participants.choiceUnpriced.${type}`)
      : t(`participants.choice.${type}`, { price });
  };
  return [
    { type: "diver" as const, label: choiceLabel("diver", diverCents) },
    ...offers.map((offer) => ({
      type: offer.type,
      label: choiceLabel(offer.type, offer.fareCents),
    })),
  ];
}

/**
 * Post this device's token with a booking whose lead asked to be remembered. False when the device
 * would not keep one; null when nobody asked.
 */
function postDeviceMemory(form: HTMLFormElement, shopSlug: string): boolean | null {
  const remember = form.elements.namedItem("rememberBooker");
  if (!(remember instanceof HTMLInputElement) || !remember.checked) return null;
  const token = getOrCreateReturningDiverDeviceToken(shopSlug);
  const tokenField = form.elements.namedItem("returningDiverDeviceToken");
  const generationField = form.elements.namedItem("returningDiverDeviceGeneration");
  if (tokenField instanceof HTMLInputElement) tokenField.value = token ?? "";
  if (generationField instanceof HTMLInputElement) {
    generationField.value = snapshotReturningDiverClearGenerations()?.[shopSlug] ?? "";
  }
  return Boolean(token);
}

function RememberOnDevice({
  shopSlug,
  unavailable,
  onUnavailable,
}: {
  /** Null in the frame, which remembers nobody. */
  shopSlug: string | null;
  unavailable: boolean;
  onUnavailable: (unavailable: boolean) => void;
}) {
  const t = useTranslations("booking");
  return (
    <>
      {shopSlug ? (
        <ChoiceRow
          type="checkbox"
          name="rememberBooker"
          value="on"
          className="border-t border-border pt-3"
          onChange={(event) => {
            if (event.currentTarget.checked) {
              const token = getOrCreateReturningDiverDeviceToken(shopSlug);
              onUnavailable(!token);
            } else {
              onUnavailable(false);
            }
          }}
        >
          {t("rememberOnDevice")}
        </ChoiceRow>
      ) : null}
      {unavailable ? (
        <p role="status" className="text-sm text-muted">
          {t("rememberUnavailable")}
        </p>
      ) : null}
    </>
  );
}

function PromoCodeField({ error }: { error: string | undefined }) {
  const t = useTranslations("booking");
  return (
    <FieldGrid columns={1} className="max-w-64 border-t border-border pt-4">
      {/* A shop-wide code and a trip-scoped last-minute deal are typed
                  into the same box — the diver has no idea which kind they were
                  handed, and the server resolves both (docs ADR
                  20260729-shop-promo-codes). */}
      <Field
        label={t("promoLabel")}
        hint={t("promoHint")}
        description={<FieldError id="promoCode-error" message={error} />}
      >
        <input
          name="promoCode"
          autoComplete="off"
          maxLength={40}
          aria-invalid={error ? "true" : undefined}
          aria-describedby={error ? "promoCode-error" : undefined}
          className={`${controlClass} uppercase`}
        />
      </Field>
    </FieldGrid>
  );
}

/** The party as the form has it: `BookingPartyFields` owns the count and types and reports them up. */
function useBookingParty(context: BookSpotSectionContext) {
  const { trip, rentalItems, rentalPricing, remaining, knownDiver } = context;
  const initialSize = initialBookingPartySize(context.requestedPartySize ?? 1, remaining);
  const gearStart: GearStart = {
    terms: {
      rentalItems,
      course: trip.course,
      pricing: rentalPricing,
      plannedDives: trip.plannedDives,
    },
    lastGear: knownDiver?.lastGear ?? null,
  };
  const [party, changeParty] = useReducer(
    (current: BookingParty, event: BookingPartyEvent) =>
      changeBookingParty(gearStart, current, event),
    null,
    (): BookingParty => ({
      types: Array.from({ length: initialSize }, () => "diver"),
      hold: false,
      gear: {},
    }),
  );
  const onTypesChange = useCallback(
    (types: ParticipantType[]) => changeParty({ type: "typesChanged", types }),
    [],
  );
  return { initialSize, gearStart, party, changeParty, onTypesChange };
}

/** A rider stays aboard and rents nothing, so no gear step. */
function GearSteps({
  party,
  typeOf,
  gearStart,
  currency,
  onChange,
}: {
  party: BookingParty;
  typeOf: (index: number) => ParticipantType;
  gearStart: GearStart;
  currency: ShopCurrency;
  onChange: (index: number, choice: GearChoice) => void;
}) {
  return Array.from({ length: party.types.length }, (_, index) => index)
    .filter((index) => rentsGear(typeOf(index)))
    .map((index) => (
      <BookingGearFields
        key={GEAR_SLOTS[index]}
        participantType={typeOf(index)}
        index={index}
        showDiverLabel={party.types.length > 1}
        terms={gearStart.terms}
        currency={currency}
        choice={gearOf(party, index, gearStart)}
        onChange={(choice) => onChange(index, choice)}
        asLastTime={
          index === 0 && startingGear(gearStart.terms, typeOf(0), gearStart.lastGear).wantsGear
        }
      />
    ));
}

function HoldGroupChoice({ held, onChange }: { held: boolean; onChange: (held: boolean) => void }) {
  const t = useTranslations("booking");
  return (
    <div className="border-t border-border pt-4">
      <ChoiceRow
        type="checkbox"
        name="groupHold"
        checked={held}
        onChange={(event) => onChange(event.target.checked)}
      >
        {t("holdGroup")}
      </ChoiceRow>
      {held ? <p className="mt-1 text-base text-muted">{t("holdGroupNote")}</p> : null}
    </div>
  );
}

function BookingMoney({
  context,
  seatFareCents,
  partySize,
  diverCount,
  otherSeats,
  gearCents,
}: {
  context: BookSpotSectionContext;
  seatFareCents: number;
  partySize: number;
  diverCount: number;
  otherSeats: MoneyBlockSeatLine[];
  gearCents: number;
}) {
  const {
    payAtBooking,
    currency,
    locale,
    passThroughFee,
    taxLine = "none",
    deskPayment = null,
    courseFeeCents,
    eLearningFeeCents,
    depositCents,
    balanceDueAt,
    timeZone,
  } = context;
  const t = useTranslations("booking");
  const money = (cents: number) => formatMoneyScanned(cents, currency, locale);
  const passThroughTotalCents = (passThroughFee?.amountCents ?? 0) * partySize;
  return (
    <MoneyBlock
      summary={
        balanceDueAt
          ? { people: partySize, when: formatDateTimeTz(balanceDueAt, locale, timeZone) }
          : undefined
      }
      context={{
        fareCents: seatFareCents,
        partySize: diverCount,
        otherSeats,
        gearCents,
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
        taxLine: taxLine === "checkout" && !payAtBooking ? "none" : taxLine,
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
  );
}

/** Who sits in each seat, and how many of each the money block prices. */
function seatsOf(offers: SeatOffers, types: readonly ParticipantType[]) {
  const typesOffered = offers.length > 0;
  const typeOf = (index: number): ParticipantType =>
    typesOffered ? (types[index] ?? "diver") : "diver";
  const diverCount = typesOffered ? types.filter((type) => type === "diver").length : types.length;
  const moneySeats: MoneyBlockSeatLine[] = offers.map((offer) => ({
    ...offer,
    count: typesOffered ? types.filter((type) => type === offer.type).length : 0,
  }));
  return { typesOffered, typeOf, diverCount, moneySeats };
}

function SeatsLeft({ trip }: { trip: BookingFormTrip }) {
  const tRoot = useTranslations();
  const capacityLabelValue = capacityLabel(trip);
  const capacityText =
    capacityLabelValue.kind === "full"
      ? tRoot("fallback.full")
      : tRoot("fallback.spotsLeft", { count: capacityLabelValue.remaining });
  return <span className="text-sm font-medium text-primary tabular-nums">{capacityText}</span>;
}

/** Who is coming: the known diver's standing facts, then the count and each person's details. */
function PartyStep({
  context,
  initialSize,
  fieldErrors,
  participantChoices,
  onTypesChange,
}: {
  context: BookSpotSectionContext;
  initialSize: number;
  fieldErrors: BookingFormState["fieldErrors"];
  participantChoices: ReturnType<typeof seatChoices> | undefined;
  onTypesChange: (types: ParticipantType[]) => void;
}) {
  const { tripRef, remaining, junior, knownDiver, offerHandoff, requirement = null } = context;
  return (
    <>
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
        fieldErrors={fieldErrors}
        rememberForShop={!tripRef.embed ? tripRef.shopSlug : null}
        getTrustedServerTime={getReturningDiverServerTime}
        lead={knownDiver?.lead ?? null}
        onLeadEmailSettled={knownDiver || tripRef.embed ? undefined : offerHandoff}
        participantChoices={participantChoices}
        onTypesChange={onTypesChange}
        junior={junior}
      />
    </>
  );
}

function AgeAttestation({ age }: { age: number }) {
  const t = useTranslations("booking");
  return (
    <label className="flex min-h-11 items-start gap-2 border-t border-border pt-4 text-sm">
      <input type="checkbox" name="ageAttestation" required className={`${choiceClass} mt-0.5`} />
      {t("ageAttestation", { age: age })}
    </label>
  );
}

/**
 * **The form, terminal** — the last thing on the page, with the money resolved once directly above
 * the button (ADR 20260827-the-divers-thread, decision 2). The hero states the per-diver price;
 * this block states the booking total and preserves the itemized fees, gear, deposit and balance.
 * Nothing under the button but fine print.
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
    rentalPricing,
    terms,
    otherSeatOffers = [],
    tripCredit = null,
  } = context;
  const t = useTranslations("booking");
  const tRoot = useTranslations();
  const money = (cents: number) => formatMoneyScanned(cents, currency, locale);
  const [state, formAction] = useActionState(bookSpot.bind(null, tripRef), INITIAL_BOOKING_STATE);
  const { initialSize, gearStart, party, changeParty, onTypesChange } = useBookingParty(context);
  const partyTypes = party.types;
  const partySize = partyTypes.length;
  const [creditChoice, setCreditChoice] = useState(true);
  const groupHold = Boolean(payAtBooking && holdsGroup(party));
  const [memorySlotUnavailable, setMemorySlotUnavailable] = useState(false);
  const { typesOffered, typeOf, diverCount, moneySeats } = seatsOf(otherSeatOffers, partyTypes);
  const participantChoices = typesOffered
    ? seatChoices(perDiverPriceCents, otherSeatOffers, money, tRoot)
    : undefined;
  const showGearFields = !groupHold && payAtBooking && hasAnyRentalPricing(rentalPricing);
  const gearTotalCents = showGearFields ? partyGearCents(party, gearStart) : 0;
  // Credit covers one plain diver seat with nothing added (ADR
  // 20261125-diver-sign-in); anything else books and pays as it always has.
  const creditOffered =
    tripCredit !== null && partySize === 1 && typeOf(0) === "diver" && gearTotalCents === 0;
  const usesCredit = creditOffered && creditChoice;
  return (
    // The page's one neutral raised card: the booking form is what this page exists for.
    <SectionCard
      id={withAnchor ? "book" : undefined}
      // `padding="lg"` is `p-5 sm:p-6` — the exact spelling this card already
      // carried by hand, so the one raised card on the page keeps its geometry
      // and only its heading steps to the shared size.
      padding="lg"
      // No top margin, here or on any state that stands in this slot: the page's `space-y-10` sets
      // the distance above.
      className="scroll-mt-4"
      title={t(trip.course ? "courseHeading" : "heading")}
      actions={<SeatsLeft trip={trip} />}
    >
      {/* No `description` any more. It quoted the per-diver price under the
          heading — the second of the five places this card said the money, on a
          page whose hero had already said it at figure scale. */}
      <form
        action={formAction}
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          if (!tripRef.embed) {
            const kept = postDeviceMemory(event.currentTarget, tripRef.shopSlug);
            if (kept !== null) setMemorySlotUnavailable(!kept);
          }
        }}
      >
        <PartyStep
          context={context}
          initialSize={initialSize}
          fieldErrors={state.fieldErrors}
          participantChoices={participantChoices}
          onTypesChange={onTypesChange}
        />
        <RememberOnDevice
          shopSlug={tripRef.embed ? null : tripRef.shopSlug}
          unavailable={memorySlotUnavailable}
          onUnavailable={setMemorySlotUnavailable}
        />
        {showGearFields ? (
          <GearSteps
            party={party}
            typeOf={typeOf}
            gearStart={gearStart}
            currency={currency}
            onChange={(index, choice) => changeParty({ type: "gearChosen", index, choice })}
          />
        ) : null}
        {/* This anonymous booking form does not collect certification. After
            booking, the scoped `/ready/<token>` link lets its bearer submit
            pending evidence for that booking. */}
        {/* Browser-required acknowledgement only: it is not persisted, does not
            verify age, and does not add a server-side age refusal (H-20260724-minimum-age-gate-fail). */}
        {trip.course?.minimumAge ? <AgeAttestation age={trip.course.minimumAge} /> : null}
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
          <PromoCodeField error={state.fieldErrors?.promoCode} />
        ) : null}
        {/* The money, said once, immediately above the button that commits to
            it. Five `text-sm` siblings scattered through this form did this job
            before — see `MoneyBlock`. */}
        {payAtBooking && partySize > 1 ? (
          <HoldGroupChoice
            held={party.hold}
            onChange={(hold) => changeParty({ type: "holdChosen", hold })}
          />
        ) : null}
        {/* On credit, the note above already states the fare and what covers it. */}
        {perDiverPriceCents === null || groupHold || usesCredit ? null : (
          <BookingMoney
            context={context}
            seatFareCents={perDiverPriceCents}
            partySize={partySize}
            diverCount={diverCount}
            otherSeats={moneySeats}
            gearCents={gearTotalCents}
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
