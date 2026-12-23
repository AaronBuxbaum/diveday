import { buttonClass } from "@/components/ui/button";
import type { LiveReadyPage } from "@/features/boarding/ready-page";
import type { DiverTranslator } from "@/i18n/messages";
import { checklistDetailText } from "@/i18n/readiness-summary-labels";
import type { DiverLocale } from "@/i18n/settings";
import { threadNextKey } from "@/i18n/thread-labels";
import { buildThreadSteps, type ThreadStep } from "@/lib/boarding/thread-steps";
import { seatRentalItems } from "@/lib/bookings/participant-types";
import { nitroxAvailableOn } from "@/lib/gear/rentals";
import { formatMoneyCents } from "@/lib/time/format";
import { confirmCarriedFactsFromReady, saveTanksFromReady } from "../gear-actions";
import { saveEmergencyContactFromReady } from "../paperwork-actions";
import { AtShopMoney } from "./AtShopMoney";
import { BoatStageLine } from "./BoatStageLine";
import { CertificationEntries } from "./CertificationEntries";
import { ChangedFacts, fitRecallFrom } from "./ChangedFacts";
import { DayOfDetails } from "./DayOfDetails";
import { OwnTripCredit } from "./OwnTripCredit";
import { PayStepBody } from "./PayStepBody";
import { packageDiveBreakdown, payStepIsPayable, payStepLines } from "./pay-step-lines";
import { ReadyFitForm } from "./ReadyFitForm";
import { SignStepActions } from "./SignStepActions";
import { ThreadSpine, ThreadStatus, threadSpineSteps } from "./ThreadSpine";
import { readyBoatStageLine, readyStepLine, readyThreadFacts } from "./thread-facts";
import type { readReadyThread } from "./thread-reads";

export function liveThreadSpine({
  token,
  data,
  locale,
  t,
  saved,
  reads: {
    partySeatClaims,
    fullShop,
    fullTrip,
    boatStage,
    paymentReceipt,
    courseForms,
    packageDives,
  },
}: {
  token: string;
  data: LiveReadyPage;
  locale: DiverLocale;
  t: DiverTranslator;
  saved: string | undefined;
  reads: Awaited<ReturnType<typeof readReadyThread>>;
}): { opening: React.ReactNode; ownSignSettled: boolean } {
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

  const currentStep = spine.steps.find((step) => step.id === spine.current);

  /** A money figure in the currency it was actually charged in, never today's shop setting. */
  const money = (cents: number, currency: string) => formatMoneyCents(cents, currency, locale);
  const paid = payStepLines(t, money, paymentReceipt, packageDives, data.shop.deskPayment);
  const packageBreakdown = packageDiveBreakdown(t, locale, packageDives.groups);

  /** One step's fact, and one step's form. The two things the spine cannot derive. */
  const stepLine = (step: ThreadStep): string | null =>
    readyStepLine(step, { t, facts, lastDivedBand: data.lastDivedBand, paidLine: paid.paidLine });

  /**
   * The step's form, or nothing. A settled step returns nothing and renders as a line — with two
   * deliberate exceptions, gear and Day-of, whose answers a diver genuinely revisits (a fin size
   * the night before, a recency band they mistyped).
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

  const fitRecall = fitRecallFrom(data.diver);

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
            notYet={data.diver.certificationNotYet}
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
            balancePayable={paymentReceipt?.balancePayableHere}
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
            fit={data.diver.rentalFit}
            wantsNitrox={data.wantsNitrox}
            // Re-derived here, not read off the fit form: the tanks row may only
            // ask what the shop can actually answer.
            offerNitrox={nitroxAvailableOn(seatItems, data.trip.course)}
            emergencyContact={data.diver.emergencyContact}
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

  return {
    ownSignSettled: (spine.steps.find((step) => step.id === "sign")?.state ?? "done") === "done",
    opening: spine.setupItem ? (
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
        <AtShopMoney {...{ t, locale, data, trip: fullTrip, partySeats: partySeatClaims }} />
        <OwnTripCredit token={token} locale={locale} t={t} />
      </>
    ),
  };
}
