import { isDiver, type ParticipantType, rentsGear } from "@/lib/bookings/participant-types";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { hasReturned } from "@/lib/trips/trips";
import type { ChecklistState, DiverChecklistItem } from "./readiness-summary";

/**
 * The diver's thread as a fixed spine of steps (ADR 20260827-the-divers-thread, decision 3). Every
 * emitted step is countable and finishable so the figure can fill; optional questions fold into
 * day-of. Decides nothing about readiness; ids resolve via `src/i18n/thread-labels.ts`.
 */

/** The fixed order a diver walks; `gear` and `changes` are one slot filled two ways ({@link buildThreadSteps}). */
export const THREAD_STEP_ORDER = [
  "sign",
  "certification",
  "pay",
  "gear",
  "changes",
  "dayof",
] as const;

export type ThreadStepId = (typeof THREAD_STEP_ORDER)[number];

/**
 * Done, the diver's turn, or the shop's. No "upcoming": an unissued waiver is the shop's; dimming
 * later steps is rendering off `current`.
 */
export type ThreadStepState = "done" | "your_turn" | "with_shop";

export type ThreadStep = {
  id: ThreadStepId;
  state: ThreadStepState;
  /** The checklist item re-voiced; absent on `gear`, `changes`, `dayof`, which must never become blockers. */
  item?: DiverChecklistItem;
};

export type ThreadSpine = {
  /** In `THREAD_STEP_ORDER`, filtered to the ones this booking actually has. */
  steps: ThreadStep[];
  /** How many have settled. */
  done: number;
  /** How many there are — every emitted step counts, so `done` can reach it. */
  countable: number;
  /** The first step that is the diver's to do: the one open at rest. Null when nothing is. */
  current: ThreadStepId | null;
  /**
   * The checklist collapsed to one setup item: no spine, and the item's own line is shown, never the
   * generic one (`under_minimum_age` carries H-20260724-minimum-age-gate-fail's wording).
   */
  setupItem?: DiverChecklistItem;
};

/** The engine's three states, in the thread's vocabulary. */
const STATE_FROM_CHECKLIST: Record<ChecklistState, ThreadStepState> = {
  done: "done",
  action: "your_turn",
  waiting: "with_shop",
};

export type ThreadStepsInput = {
  /** `buildDiverChecklist`'s output for this booking, unchanged. */
  checklist: readonly DiverChecklistItem[];
  /** Money is owed or settled; false renders no Pay step. */
  hasPayableOrder: boolean;
  /** `fitStatedAt != null`; "bringing my own" is a complete answer. */
  rentalFitComplete: boolean;
  /** The recency question is answered; pickup and the note never gate it. */
  dayOfComplete: boolean;
  /** The shop held this diver's fit before this booking existed (`fit_stated_at` < `created_at`). */
  carriedFacts: boolean;
  /** `bookings.carried_facts_confirmed_at` is set. */
  carriedFactsConfirmed: boolean;
  /** ADR 20261007-participant-types: a rider has no gear step; a non-diving seat's day-of is already done. */
  participantType: ParticipantType;
  /** Course form owed (ADR 20261008-course-forms); keeps the sign step the diver's turn while forms are warn-only. */
  courseFormsOwed?: boolean;
};

export function buildThreadSteps(input: ThreadStepsInput): ThreadSpine {
  const setupItem = input.checklist.find((item) => item.category === "setup");
  if (setupItem) {
    return { steps: [], done: 0, countable: 0, current: null, setupItem };
  }

  const byCategory = new Map(input.checklist.map((item) => [item.category, item]));
  const steps: ThreadStep[] = [];

  // Sign only when the departure has a waiver at all.
  const waiver = byCategory.get("waiver");
  if (waiver) {
    const state = STATE_FROM_CHECKLIST[waiver.state];
    steps.push({
      id: "sign",
      state: state === "done" && input.courseFormsOwed ? "your_turn" : state,
      item: waiver,
    });
  }

  // Certification only where the engine emitted the category.
  const certification = byCategory.get("certification");
  if (certification) {
    steps.push({
      id: "certification",
      state: STATE_FROM_CHECKLIST[certification.state],
      item: certification,
    });
  }

  // Pay on any booking with an order, so a settled payment still renders.
  const payment = byCategory.get("payment");
  if (payment) {
    steps.push({ id: "pay", state: STATE_FROM_CHECKLIST[payment.state], item: payment });
  } else if (input.hasPayableOrder) {
    steps.push({ id: "pay", state: "done" });
  }

  // One slot, filled two ways (ADR 20260904-reef-all-the-way-down, D15): a returning diver is asked
  // "anything changed?", a first-timer gives sizes; never both. A rider has neither.
  if (rentsGear(input.participantType) && input.carriedFacts) {
    steps.push({ id: "changes", state: input.carriedFactsConfirmed ? "done" : "your_turn" });
  } else if (rentsGear(input.participantType)) {
    steps.push({ id: "gear", state: input.rentalFitComplete ? "done" : "your_turn" });
  }
  const dayOfSettled = input.dayOfComplete || !isDiver(input.participantType);
  steps.push({ id: "dayof", state: dayOfSettled ? "done" : "your_turn" });

  return {
    steps,
    done: steps.filter((step) => step.state === "done").length,
    countable: steps.length,
    current: steps.find((step) => step.state === "your_turn")?.id ?? null,
  };
}

/**
 * "Everyone's set": every seat claimed and waiver signed, plus the lead's own signing; never
 * per-member readiness over a bearer link. Never for a party of one, while anything is outstanding,
 * or once the boat sails today.
 */
export function partyIsAllSet(input: {
  /** Every seat this booking leads, excluding the lead's own. */
  seats: readonly { claimed: boolean; waiverSigned: boolean }[];
  /** The reader's own Sign step has settled — or the departure asks for no waiver. */
  ownSignSettled: boolean;
  /** The departure is today (see {@link isDiveDay}). */
  diveDay: boolean;
}): boolean {
  if (input.diveDay || input.seats.length === 0) return false;
  return input.ownSignSettled && input.seats.every((seat) => seat.claimed && seat.waiverSigned);
}

/**
 * The departure is today in the shop's zone and the boat is not yet home: from 00:00 shop time to
 * the end plus the one-hour late-arrival buffer.
 */
export function isDiveDay(input: {
  startsAt: Date;
  endsAt: Date;
  /** `shops.timezone` — the zone the shop's day is measured in. */
  timeZone: string;
  now?: Date;
}): boolean {
  const now = input.now ?? nowDate();
  if (theBoatIsHome({ endsAt: input.endsAt, now })) return false;
  return (
    calendarDateInTimezone(input.startsAt, input.timeZone) ===
    calendarDateInTimezone(now, input.timeZone)
  );
}

/**
 * The boat is scheduled home (end plus the one-hour late buffer): "has the day finished", never
 * "did this person dive it". `isAfterTheDive` starts from here.
 */
export function theBoatIsHome(input: { endsAt: Date; now?: Date }): boolean {
  const now = input.now ?? nowDate();
  return hasReturned(input.endsAt, now);
}
