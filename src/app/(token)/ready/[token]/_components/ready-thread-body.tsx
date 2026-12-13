import { buttonClass } from "@/components/ui/button";
import type { AppDb } from "@/db/client";
import type { ReadyPageData } from "@/features/boarding/ready";
import type { DiverTranslator } from "@/i18n/messages";
import { checklistDetailText } from "@/i18n/readiness-summary-labels";
import type { DiverLocale } from "@/i18n/settings";
import { threadNextKey } from "@/i18n/thread-labels";
import { buildThreadSteps, partyIsAllSet, type ThreadStep } from "@/lib/boarding/thread-steps";
import { seatRentalItems } from "@/lib/bookings/participant-types";
import { nitroxAvailableOn } from "@/lib/gear/rentals";
import { formatMoneyCents } from "@/lib/time/format";
import { confirmCarriedFactsFromReady, saveTanksFromReady } from "../gear-actions";
import { saveEmergencyContactFromReady } from "../paperwork-actions";
import { AtShopMoney } from "./AtShopMoney";
import { BoatStageLine } from "./BoatStageLine";
import { CertificationEntries } from "./CertificationEntries";
import { ChangedFacts, fitRecallFrom } from "./ChangedFacts";
import { CourseNextStepNote } from "./CourseNextStepNote";
import { DayOfDetails } from "./DayOfDetails";
import { OwnTripCredit } from "./OwnTripCredit";
import { PayStepBody } from "./PayStepBody";
import { packageDiveBreakdown, payStepIsPayable, payStepLines } from "./pay-step-lines";
import { ReadyFitForm } from "./ReadyFitForm";
import type { ReadyActionReads } from "./ready-date-actions";
import { SignStepActions } from "./SignStepActions";
import { ThreadSections } from "./ThreadSections";
import { ThreadSpine, ThreadStatus, threadSpineSteps } from "./ThreadSpine";
import { readyBoatStageLine, readyStepLine, readyThreadFacts } from "./thread-facts";
import { readReadyThread } from "./thread-reads";

/**
 * The thread below the confirmation, as one promise the page hands to a
 * `<Suspense>` boundary rather than awaits (UX audit #5): a diver who has
 * just booked sees their seat confirmed while these reads are still in
 * flight. A Server Component renders a promise child as soon as it settles.
 * It reads nothing the masthead does not already hold authority for: the
 * same verified `bookingId`, the same shop scope.
 */
export async function readyThreadBody({
  db,
  token,
  bookingId,
  delivered,
  data,
  locale,
  t,
  search: { saved, pay, justBooked },
  diveDay,
  yourDays,
  reads: { partyClaimsPromise, groupClaimPromise },
}: {
  db: AppDb;
  token: string;
  bookingId: string;
  delivered: boolean;
  data: ReadyPageData;
  locale: DiverLocale;
  t: DiverTranslator;
  search: { saved?: string; pay?: string; justBooked: boolean };
  diveDay: boolean;
  yourDays: React.ReactNode;
  reads: Pick<ReadyActionReads, "partyClaimsPromise" | "groupClaimPromise">;
}) {
  const { shop } = data;
  // Read here in the page, not in a layout: `instant = true` holds because
  // every one of these sits inside this segment's own `loading.tsx` boundary
  // (ADR 20260804-instant-navigation).
  const {
    partySeatClaims,
    fullShop,
    fullTrip,
    tripDives,
    changeEvents,
    publicCrew,
    boatStage,
    paymentReceipt,
    courseForms,
    packageDives,
    flySafePlan,
  } = await readReadyThread(db, {
    data,
    bookingId,
    partyClaimsPromise,
    paymentMayBeInFlight: justBooked || pay === "paid",
    delivered,
  });
  const courseFormsOwed = (courseForms?.outstanding.length ?? 0) > 0;

  const stageLine = readyBoatStageLine(boatStage, data, locale, t);

  const facts = readyThreadFacts(data, Boolean(fullTrip), locale);
  const { items, hasRentalFit, hasLastDived, nitroxCardEntryOffered, carriedFacts } = facts;

  /**
   * **The spine** (ADR 20260827-the-divers-thread, decision 3). Every step it
   * emits is finishable, so the figure over it can always fill — which is the
   * whole reason the optional questions (the note, hotel pickup) live
   * *inside* Day-of details rather than beside it as rows of their
   * own that moved no number when answered.
   */
  const spine = buildThreadSteps({
    checklist: items,
    // Money is owed, or money has settled. The receipt matters on its own:
    // a departure whose requirement does not gate on payment can still have
    // taken a card at booking, and that payment has to render somewhere.
    hasPayableOrder: items.some((item) => item.category === "payment") || paymentReceipt !== null,
    rentalFitComplete: hasRentalFit,
    dayOfComplete: hasLastDived,
    carriedFacts,
    carriedFactsConfirmed: data.carriedFactsConfirmedAt != null,
    participantType: data.participantType,
    courseFormsOwed,
  });

  /** "Everyone's set — see you at the dock." The rule is `partyIsAllSet`'s. */
  const currentStep = spine.steps.find((step) => step.id === spine.current);
  const partyAllSet = partyIsAllSet({
    seats: partySeatClaims,
    ownSignSettled: (spine.steps.find((step) => step.id === "sign")?.state ?? "done") === "done",
    diveDay,
  });

  /** A money figure in the currency it was actually charged in, never today's shop setting. */
  const money = (cents: number, currency: string) => formatMoneyCents(cents, currency, locale);
  const paid = payStepLines(t, money, paymentReceipt, packageDives, data.shop.deskPayment);
  const packageBreakdown = packageDiveBreakdown(t, locale, packageDives.groups);

  /** One step's fact, and one step's form. The two things the spine cannot derive. */
  const stepLine = (step: ThreadStep): string | null =>
    readyStepLine(step, { t, facts, lastDivedBand: data.lastDivedBand, paidLine: paid.paidLine });

  /**
   * The step's form, or nothing.
   *
   * A settled step returns nothing and renders as a line — with two deliberate
   * exceptions, gear and Day-of, whose answers a diver genuinely revisits (a
   * fin size the night before, a recency band they mistyped). Those stay
   * openable, and "collapses to a check line" is what their closed summary
   * already is.
   */
  // What this seat may rent: a snorkeler sees surface kit only, so no nitrox or
  // tanks either (ADR 20261007-participant-types; a rider has no gear step).
  const seatItems = seatRentalItems(data.participantType, data.shop.rentalItems);
  /**
   * The sizes form, composed once and opened from either spelling of its step:
   * as the whole of `gear`, or behind the Sizes door of `changes`. One node so
   * the two can never drift into asking for sizes differently — and so the
   * "Change" door opens the form that already owns every size column and posts
   * all of them, rather than a partial that would blank what it did not carry.
   */
  const fitForm = (
    <ReadyFitForm
      token={token}
      data={data}
      seatItems={seatItems}
      nitroxCardEntryOffered={nitroxCardEntryOffered}
      saved={saved === "fit"}
    />
  );

  const fitRecall = fitRecallFrom(data);

  const stepBody = (step: ThreadStep): React.ReactNode => {
    // Every step's one action is the primary button: only one step is open at rest, so the
    // page still shows one, and a step opened by hand reads as the act it is.
    const actionButton = buttonClass({ variant: "primary" });
    switch (step.id) {
      case "sign":
        return (
          <SignStepActions
            token={token}
            item={step.item}
            courseFormsOwed={courseFormsOwed}
            actionButton={actionButton}
            t={t}
          />
        );
      case "certification":
        if (!step.item) return null;
        return (
          <CertificationEntries
            token={token}
            item={step.item}
            offerNitrox={nitroxCardEntryOffered}
            notYet={data.certificationNotYet}
            t={t}
          />
        );
      case "pay": {
        const payable = payStepIsPayable(data.canPay, step.item?.code);
        if (!payable && !paid.depositBalanceLine && !packageBreakdown) return null;
        return (
          <PayStepBody
            token={token}
            payable={payable}
            depositBalanceLine={paid.depositBalanceLine}
            packageBreakdown={packageBreakdown}
            actionButton={actionButton}
            fullShop={fullShop}
            fullTrip={fullTrip}
            locale={locale}
            t={t}
          />
        );
      }
      case "gear":
        return fitForm;
      case "changes":
        return (
          <ChangedFacts
            t={t}
            locale={locale}
            fit={data.rentalFit}
            wantsNitrox={data.wantsNitrox}
            // Re-derived here, not read off the fit form: the tanks row may only
            // ask what the shop can actually answer.
            offerNitrox={nitroxAvailableOn(seatItems, data.trip.course)}
            emergencyContact={data.emergencyContact}
            fitRecall={fitRecall}
            fitForm={fitForm}
            actions={{
              confirm: confirmCarriedFactsFromReady.bind(null, token),
              saveTanks: saveTanksFromReady.bind(null, token),
              saveContact: saveEmergencyContactFromReady.bind(null, token),
            }}
          />
        );
      case "dayof":
        return <DayOfDetails token={token} data={data} saved={saved === "day-of"} t={t} />;
    }
  };

  const spineSteps = threadSpineSteps(spine, t, stepLine, stepBody);

  return (
    <>
      {spine.setupItem ? (
        // Nothing on this booking is the diver's until the shop finishes its
        // own configuration, so there is no spine and no figure — one
        // reassuring line, in the engine's own words. Deliberately the
        // item's *own* sentence rather than the generic setup one: H-20260724-minimum-age-gate-fail's
        // minimum-age wording says something a diver can act on, and
        // collapsing to "still finalizing" would throw it away.
        <p className="mt-8 text-base text-muted">{checklistDetailText(t, spine.setupItem)}</p>
      ) : (
        <>
          {stageLine ? <BoatStageLine {...stageLine} /> : null}
          <ThreadStatus
            lead={
              spine.done === spine.countable
                ? t("ready.allSetHeading")
                : currentStep
                  ? t(threadNextKey(currentStep))
                  : t("thread.withShopHead")
            }
            progress={t("thread.stepsDone", { done: spine.done, total: spine.countable })}
            settled={spine.done === spine.countable}
          />
          <ThreadSpine steps={spineSteps} heading={t("ready.checklistHeading")} />
          <AtShopMoney {...{ t, locale, data, fullTrip, partySeatClaims }} />
          <OwnTripCredit token={token} locale={locale} t={t} />
        </>
      )}
      <CourseNextStepNote db={db} shopId={shop.id} bookingId={bookingId} t={t} />
      <ThreadSections
        context={{
          token,
          data,
          locale,
          t,
          fullShop,
          fullTrip,
          tripDives,
          changeEvents,
          publicCrew,
          ...{ partySeatClaims, groupClaim: await groupClaimPromise },
          partyAllSet,
          flySafePlan,
        }}
      />
      {yourDays}
    </>
  );
}
