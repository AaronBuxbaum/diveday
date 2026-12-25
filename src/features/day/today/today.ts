import type { NotificationDeliveryStatus } from "@/db/schema";
import { type TodayUrgency, urgencyFor } from "@/features/day/today-urgency";
import type { StaffMessageKey, StaffTranslator } from "@/i18n/staff-messages";
import {
  blockerItemText,
  blockerLabelCopy,
  blockerRowText,
  diverAlsoText,
  diverItemsText,
  emailDeliveryDetailText,
  emailResendActionText,
  nameListText,
  openTripActionText,
  waiverBatchLabelText,
} from "@/i18n/today-labels";
import {
  owedRefundDetailText,
  owedRefundGroupDetailText,
  owedRefundGroupSubjectText,
} from "@/i18n/today-office-labels";
import type { Role } from "@/lib/accounts/authz";
import { blockerDestination, isWaiverCode, primaryBlocker } from "@/lib/boarding/blockers";
import type { ReadinessBlocker } from "@/lib/boarding/readiness";
import { READINESS_BLOCKERS, type WaiverBatchCode } from "@/lib/boarding/readiness-blocker-codes";
import type { RollCallGapReason } from "@/lib/boarding/roll-call-gaps";
import type { AgencyCheckableCard } from "@/lib/certifications/agency-check-queue";
import { KIND_AUDIENCE, KIND_SEVERITY, type TodayActionKind } from "@/lib/day/today-kinds";
import { resolveCopy } from "@/lib/platform/copy";
import { formatMoneyCents } from "@/lib/time/format";
import { hasReturned, hasSailed } from "@/lib/trips/trips";
import { rowTone, sortStationRows, toneRank } from "./day-spine";

/**
 * Today is a work queue, not a dashboard: something staff can act on now, or a timely fact no other surface makes obvious.
 * This half never queries; `today-reader.ts` gathers the facts. The horizon lives in `src/lib/day/operational-window.ts`; bands slice it, never widen it.
 * Words come from `src/i18n/today-labels.ts`; `diverBlockerAction`/`oneRowPerDiver` compose a `string` detail through the same helpers with a passed `StaffTranslator`.
 */

/**
 * Union for multi-role staff; owners and managers see everything. What is withheld is not counted.
 * No roles means no viewer (a whole-day reader), so nothing is withheld; every rendering surface passes a non-empty `session.user.roles`.
 */
export function filterActionsForRoles(
  actions: readonly TodayAction[],
  roles?: readonly Role[],
): TodayAction[] {
  if (!roles || roles.length === 0 || roles.includes("owner") || roles.includes("manager")) {
    return [...actions];
  }
  const roleSet = new Set(roles);
  return actions.filter((action) => {
    const audience = KIND_AUDIENCE[action.kind];
    return audience ? audience.some((r) => roleSet.has(r)) : true;
  });
}

/**
 * After-dive kinds, divers' and crew's, pin to the top band: a person may be in the water. Dock-count kinds land in "before today's boats".
 * A `stale` gap drops a band rather than disappearing (`ROLL_CALL_RESIDUE_MS`, `src/features/boarding/roll-call-gaps.ts`); crew age on the same schedule as divers.
 */
export function rollCallGapUrgency(reason: RollCallGapReason, stale: boolean): TodayUrgency {
  if (reason === "departure_uncounted" || reason === "no_roll_call") return "now";
  return stale ? "soon" : "imminent";
}

/**
 * Where a crew clash stands (H-20260916-may-one-hull-carry), asked of the clashing legs, not the departure.
 * - `"out"`: a clashing leg has left (`hasSailed`, or the departure roll call for the first leg) and is not home.
 * - `"ahead"`: none out, one still to sail.
 * - `null`: every clashing leg is home; unfixable, said nowhere.
 */
export type CrewClashPhase = "ahead" | "out";

export function crewClashPhase(input: {
  legs: readonly { startsAt: Date; endsAt: Date }[];
  departureStartsAt: Date;
  departureRollCallRecorded: boolean;
  now: Date;
}): { phase: CrewClashPhase; leg: { startsAt: Date; endsAt: Date } } | null {
  const { legs, departureStartsAt, departureRollCallRecorded, now } = input;
  const live = legs.filter((leg) => !hasReturned(leg.endsAt, now));
  const left = (leg: { startsAt: Date }) =>
    hasSailed(leg.startsAt, now) ||
    (departureRollCallRecorded && leg.startsAt.getTime() === departureStartsAt.getTime());
  const out = live.find(left);
  if (out) return { phase: "out", leg: out };
  const ahead = live[0];
  return ahead ? { phase: "ahead", leg: ahead } : null;
}

export type TodayAction = {
  /** Stable across renders so the list can be diffed and tested. */
  id: string;
  kind: TodayActionKind;
  kindLabelKey?: StaffMessageKey;
  urgency: TodayUrgency;
  subject: string;
  context: string | null;
  /** The boat this hangs off; rows group under one header per boat and drop their own trip name. Rows with no boat stand alone. */
  departure?: { tripId: string; label: string };
  /** The subject is the departure, so under its header the row leads with its detail. */
  aboutDeparture?: boolean;
  /** Same warning without meeting context; only when the group heading covers every row. */
  detailWithoutMeetingDay?: string;
  /** Meeting identity for conservative grouping; absent for non-course rows. */
  meetingDayNumber?: number;
  /** Empty when the subject is the whole row; the surfaces render no separator for it. */
  detail: string;
  /** A verb only when the tap performs it; otherwise "Open …". */
  actionLabel: string;
  href: string;
  /** The tap sends a waiver in place; `href` stays the real destination for a pre-hydration tap or new tab. */
  waiver?: { bookingIds: string[] };
  /** The tap re-sends failed confirmations in place; `href` stays the trip. */
  resend?: { bookingIds: string[] };
  /** A `seat_wanted` row's first asker and composer fallback context; `href` stays the trip's `#who-wants-in` panel. */
  offer?: {
    tripId: string;
    interestId: string;
    personName: string;
    personEmail: string | null;
    offeredAt: Date | null;
    bookingPath: string;
    tripTitle: string;
    tripWhen: string;
  };
  /** A single-diver payment row; `today-shop-rows.ts` fills `orderId` only for an open Stripe invoice, else the roster `href`. Never on a collapsed row. */
  payment?: { bookingId: string; orderId?: string; hostedInvoiceUrl?: string | null };
  /** A one-choice day-of request and its visible staff hand-off state. */
  helpRequest?: {
    requestId: string;
    revision: number;
    status: "requested" | "acknowledged";
    helperPersonId: string | null;
    helperPersonName: string | null;
    crew: readonly { personId: string; fullName: string }[];
    meetingInstructions: string | null;
  };
  /** The tap writes the size onto the diver's fit in place. Only the reservation travels: the action re-proves diver, kind and size from the desk's own `fit_adjusted` return, so no staff role can post a size for any diver. */
  rentalFit?: { reservationId: string };
  /** A lone `certification_pending` headline (H-20261008-cert-check-extension); `cards` is filled by `withAgencyChecks`. */
  agencyCheck?: { personId: string; cards: readonly AgencyCheckableCard[] };
  /** So the crew lens keeps a reader's own row open. */
  staffPersonId?: string;
  /** Counted once each on the week line, each offered "working it anyway". */
  crewAway?: { people: readonly { personId: string; fullName: string }[] };
  /** The diver and each gap's short name, worst first, so `oneRowPerDiver` names each diver once per boat. */
  diver?: {
    personId: string;
    items: readonly string[];
    /** Raised from a readiness blocker: it leads a merged row and keeps its own fix and sentence. */
    readiness?: true;
  };
  /** Acts on divers already named in their own rows, so it is not counted again. */
  batch?: true;
  /** Louder than the kind's own when a merged row folds one in (`oneRowPerDiver`); read through `rowTone`. */
  tone?: "danger" | "warning";
  /** The departure this hangs off; drives urgency and ordering. */
  dueAt: Date | null;
};

/** Aboard, worst by what it means in the water: an unsigned waiver is a missing medical declaration, so it outranks a card. The `aboardBlockerKind` order, payment last. */
const ABOARD_HEADLINE_RANK: Partial<Record<TodayActionKind, number>> = {
  medical_review: 0,
  medical_not_cleared: 0,
  readiness_unavailable: 1,
  identity: 2,
  requirements: 3,
  waiver: 4,
  certification: 5,
  payment: 6,
};

function aboardPrimaryBlocker(blockers: readonly ReadinessBlocker[]): ReadinessBlocker | null {
  const rank = (blocker: ReadinessBlocker) =>
    ABOARD_HEADLINE_RANK[READINESS_BLOCKERS[blocker.code].todayKind] ?? Number.MAX_SAFE_INTEGER;
  let best: ReadinessBlocker | null = null;
  for (const blocker of blockers) if (!best || rank(blocker) < rank(best)) best = blocker;
  return best;
}

/** Money owed never makes an `Aboard` row: it changes nothing in the water, and a red "Payment due." makes the danger rows wallpaper (DOM-H3). */
function headlineFor(diver: {
  blockers: readonly ReadinessBlocker[];
  aboard?: boolean;
}): { blocker: ReadinessBlocker; aboard: boolean } | null {
  const blocker = diver.aboard
    ? aboardPrimaryBlocker(diver.blockers)
    : primaryBlocker(diver.blockers);
  if (!blocker) return null;
  return {
    blocker,
    aboard: Boolean(diver.aboard) && READINESS_BLOCKERS[blocker.code].todayKind !== "payment",
  };
}

/** Any open blocker but money alone. The nav badge counts exactly these (`blockedOnNextBoatDay`). */
export function isBlockedAboard(blockers: readonly ReadinessBlocker[]): boolean {
  return headlineFor({ blockers, aboard: true })?.aboard === true;
}

function worstFirst(blockers: readonly ReadinessBlocker[]): ReadinessBlocker[] {
  const rank = (blocker: ReadinessBlocker) =>
    KIND_SEVERITY[READINESS_BLOCKERS[blocker.code].todayKind];
  return [...blockers].sort((a, b) => rank(a) - rank(b));
}

export type DiverBlockerInput = {
  bookingId: string;
  personId: string;
  fullName: string;
  tripId: string;
  tripTitle: string;
  startsAt: Date;
  blockers: readonly ReadinessBlocker[];
  /** Departure result `boarded`: on the boat with the blocker open, so the row takes the `blocked_aboard` kind. */
  aboard?: boolean;
};

/** One action per blocked diver, pointed at what clears the headline blocker (`blockerRowText`). `t` is the caller's request-locale translator. */
export function diverBlockerAction(
  input: DiverBlockerInput,
  shopSlug: string,
  now: Date,
  t: StaffTranslator,
): TodayAction | null {
  const headline = headlineFor(input);
  if (!headline) return null;
  const destination = blockerDestination([headline.blocker], {
    shopSlug,
    tripId: input.tripId,
    personId: input.personId,
    bookingId: input.bookingId,
    fullName: input.fullName,
  });
  if (!destination) return null;
  const { blocker, kind, sendsWaiver } = destination;
  return {
    id: `blocker:${input.bookingId}:${blocker.code}`,
    kind: headline.aboard ? "blocked_aboard" : kind,
    urgency: urgencyFor(input.startsAt, now),
    subject: input.fullName,
    context: input.tripTitle,
    departure: { tripId: input.tripId, label: input.tripTitle },
    detail: blockerRowText(t, blocker),
    actionLabel: resolveCopy(t, blockerLabelCopy(destination.label)),
    href: destination.href,
    ...(sendsWaiver ? { waiver: { bookingIds: [input.bookingId] } } : {}),
    ...(kind === "payment" ? { payment: { bookingId: input.bookingId } } : {}),
    diver: {
      personId: input.personId,
      items: [blocker, ...worstFirst(input.blockers.filter((each) => each !== blocker))].map(
        (each) => blockerItemText(t, each),
      ),
      readiness: true,
    },
    // Never on a held seat (H-20260724-one-person-per-email): the person here may not be the one whose cards are on file.
    ...(blocker.code === "certification_pending" &&
    !input.blockers.some((each) => each.code === "identity_unconfirmed")
      ? { agencyCheck: { personId: input.personId, cards: [] } }
      : {}),
    dueAt: input.startsAt,
  };
}

/** Every blocked diver is their own row; `oneRowPerDiver` folds their other gaps. Readiness is a safety surface: every diver with an open blocker yields exactly one row. */
export function blockedDiverActions(
  divers: readonly DiverBlockerInput[],
  shopSlug: string,
  now: Date,
  t: StaffTranslator,
): TodayAction[] {
  return divers.flatMap((diver) => diverBlockerAction(diver, shopSlug, now, t) ?? []);
}

/** When two or more ashore on one boat lead with the same waiver gap, one boat row sends them all. Grouped by headline, so a held seat never gets one; aboard divers keep their own rows. */
export function waiverBatchActions(
  divers: readonly DiverBlockerInput[],
  shopSlug: string,
  now: Date,
  t: StaffTranslator,
): TodayAction[] {
  const byTripAndCode = new Map<string, { code: WaiverBatchCode; rows: DiverBlockerInput[] }>();
  for (const diver of divers) {
    const headline = headlineFor(diver);
    if (!headline || headline.aboard || !isWaiverCode(headline.blocker.code)) continue;
    const key = `${diver.tripId}:${headline.blocker.code}`;
    const bucket = byTripAndCode.get(key);
    if (bucket) bucket.rows.push(diver);
    else byTripAndCode.set(key, { code: headline.blocker.code, rows: [diver] });
  }
  return [...byTripAndCode].flatMap(([key, { code, rows }]) => {
    const [first] = rows;
    if (!first || rows.length < 2) return [];
    return [
      {
        id: `waivers:${key}`,
        kind: "waiver" as const,
        urgency: urgencyFor(first.startsAt, now),
        // A row about the departure renders its detail, never its subject.
        subject: first.tripTitle,
        context: first.tripTitle,
        departure: { tripId: first.tripId, label: first.tripTitle },
        aboutDeparture: true,
        batch: true as const,
        detail: blockerRowText(t, { code }, rows.length),
        actionLabel: waiverBatchLabelText(t, code),
        href: `/shop/${shopSlug}/trips/${first.tripId}`,
        waiver: { bookingIds: rows.map((row) => row.bookingId) },
        dueAt: first.startsAt,
      },
    ];
  });
}

/**
 * Every row about one diver's gap on one boat folds into one: the most pressing (`sortStationRows`) keeps its kind and door; the detail lists every open item.
 * By diver inside each boat; rows that cannot name a person pass through. Runs after `filterActionsForRoles`, so a row names only what its reader may see.
 */
export function oneRowPerDiver(actions: readonly TodayAction[], t: StaffTranslator): TodayAction[] {
  const keyOf = (action: TodayAction) =>
    action.diver && action.departure ? `${action.departure.tripId}:${action.diver.personId}` : null;
  const byDiver = new Map<string, TodayAction[]>();
  for (const action of actions) {
    const key = keyOf(action);
    if (key === null) continue;
    const rows = byDiver.get(key);
    if (rows) rows.push(action);
    else byDiver.set(key, [action]);
  }
  const out: TodayAction[] = [];
  for (const action of actions) {
    const key = keyOf(action);
    if (key === null) {
      out.push(action);
      continue;
    }
    const rows = byDiver.get(key);
    if (!rows) continue;
    byDiver.delete(key);
    out.push(diverRow(rows, t));
  }
  return out;
}

/** A readiness blocker leads and keeps its own sentence, the other gaps after it, so a physician's no never reads as paperwork. */
function diverRow(rows: readonly TodayAction[], t: StaffTranslator): TodayAction {
  const sorted = sortStationRows(rows);
  const lead = sorted.find((row) => row.diver?.readiness) ?? sorted[0];
  if (!lead?.diver) throw new Error("diverRow takes rows about one diver");
  const items = [
    ...new Set(
      [lead, ...sorted.filter((row) => row !== lead)].flatMap((row) => row.diver?.items ?? []),
    ),
  ];
  const loudest = sorted.reduce((worst, row) => (toneRank(row) < toneRank(worst) ? row : worst));
  const loudestTone = rowTone(loudest);
  const louder =
    toneRank(loudest) < toneRank(lead) && loudestTone !== "neutral" ? { tone: loudestTone } : {};
  if (items.length <= 1) return { ...lead, ...louder };
  const diver = { ...lead.diver, items };
  if (!lead.diver.readiness) return { ...lead, ...louder, detail: diverItemsText(items), diver };
  return {
    ...lead,
    ...louder,
    detail: diverAlsoText(t, lead.detail, items.slice(1)),
    diver,
  };
}

export type EmailDeliveryIssueInput = {
  deliveryId: string;
  bookingId: string;
  personId?: string;
  fullName: string;
  isWaiver: boolean;
  status: NotificationDeliveryStatus;
  trip: { id: string; startsAt: Date; label: string };
};

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Failed emails batch by what was sent and why, across the window. A lone email keeps the diver's name; a batch resends all in one tap. */
export function collapseEmailDeliveries(
  issues: readonly EmailDeliveryIssueInput[],
  shopSlug: string,
  now: Date,
  t: StaffTranslator,
): TodayAction[] {
  const batches = new Map<string, EmailDeliveryIssueInput[]>();
  for (const issue of issues) {
    const key = `${issue.isWaiver ? "waiver" : "confirmation"}:${issue.status}`;
    const batch = batches.get(key);
    if (batch) batch.push(issue);
    else batches.set(key, [issue]);
  }

  const actions: TodayAction[] = [];
  for (const [key, batch] of batches) {
    // A total order, so a batch over two same-minute boats points at the same one; code-unit comparison, a tiebreak.
    const sorted = [...batch].sort(
      (a, b) =>
        a.trip.startsAt.getTime() - b.trip.startsAt.getTime() ||
        compareCodeUnits(a.trip.label, b.trip.label) ||
        compareCodeUnits(a.trip.id, b.trip.id) ||
        compareCodeUnits(a.bookingId, b.bookingId),
    );
    const first = sorted[0];
    if (!first) continue;
    const { isWaiver, status } = first;
    const bookingIds = sorted.map((issue) => issue.bookingId);
    const tripIds = new Set(sorted.map((issue) => issue.trip.id));
    const departure =
      tripIds.size === 1 ? { tripId: first.trip.id, label: first.trip.label } : undefined;
    const grouped = sorted.length > 1;
    actions.push({
      id: grouped ? `emails:${key}` : `email:${first.deliveryId}`,
      kind: "email_delivery",
      urgency: urgencyFor(first.trip.startsAt, now),
      subject: grouped
        ? emailDeliveryDetailText(t, isWaiver, status, sorted.length)
        : first.fullName,
      context: departure?.label ?? null,
      ...(departure ? { departure } : {}),
      detail: grouped ? "" : emailDeliveryDetailText(t, isWaiver, status, 1),
      // A waiver resend mints a fresh link (the token is never stored); a confirmation retries from the stored booking.
      actionLabel: emailResendActionText(t, isWaiver, grouped),
      ...(isWaiver ? { waiver: { bookingIds } } : { resend: { bookingIds } }),
      href: grouped
        ? `/shop/${shopSlug}/trips/${first.trip.id}`
        : first.personId
          ? `/shop/${shopSlug}/divers/${first.personId}`
          : `/shop/${shopSlug}/trips/${first.trip.id}#booking-${first.bookingId}`,
      dueAt: first.trip.startsAt,
    });
  }
  return actions;
}

export type OwedRefundInput = {
  bookingId: string;
  diverName: string;
  tripId: string;
  tripTitle: string;
  when: string;
  amountCents: number | null;
  currency: string;
};

/**
 * Refunds owed on one cancelled boat are one row; a lone seat keeps its `owed-refund:<id>` row and the diver as subject.
 * A total only when every seat carries an amount in one currency: a money figure may never be quietly short.
 */
export function collapseOwedRefunds(
  rows: readonly OwedRefundInput[],
  shopSlug: string,
  locale: string,
  t: StaffTranslator,
): TodayAction[] {
  const byTrip = new Map<string, OwedRefundInput[]>();
  for (const row of rows) {
    const bucket = byTrip.get(row.tripId);
    if (bucket) bucket.push(row);
    else byTrip.set(row.tripId, [row]);
  }

  const actions: TodayAction[] = [];
  for (const [tripId, seats] of byTrip) {
    const first = seats[0];
    if (!first) continue;
    const href = `/shop/${shopSlug}/trips/${tripId}`;
    if (seats.length === 1) {
      actions.push({
        id: `owed-refund:${first.bookingId}`,
        kind: "owed_refund",
        urgency: "now",
        subject: first.diverName,
        context: first.tripTitle,
        detail: owedRefundDetailText(t, {
          amount:
            first.amountCents === null
              ? null
              : formatMoneyCents(first.amountCents, first.currency, locale),
          tripTitle: first.tripTitle,
          when: first.when,
        }),
        actionLabel: openTripActionText(t),
        href,
        dueAt: null,
      });
      continue;
    }
    const currency = first.currency;
    const total = seats.every((seat) => seat.amountCents !== null && seat.currency === currency)
      ? seats.reduce((sum, seat) => sum + (seat.amountCents ?? 0), 0)
      : null;
    const names = seats.map((seat) => seat.diverName).sort((a, b) => a.localeCompare(b));
    actions.push({
      id: `owed-refunds:${tripId}`,
      kind: "owed_refund",
      urgency: "now",
      subject: owedRefundGroupSubjectText(t, seats.length),
      context: first.tripTitle,
      detail: owedRefundGroupDetailText(t, {
        amount: total === null ? null : formatMoneyCents(total, currency, locale),
        tripTitle: first.tripTitle,
        when: first.when,
        names: nameListText(t, names, names.length),
      }),
      actionLabel: openTripActionText(t),
      href,
      dueAt: null,
    });
  }
  return actions;
}

export type RoleLens = "boat" | "sessions" | null;

/** Lens per role (20260721-role-aware-landing): owners and managers none; instructors their sessions; assistant instructors, divemasters and captains their boat. Instructor wins when both. */
export function roleLensFor(roles: readonly Role[]): RoleLens {
  if (roles.includes("owner") || roles.includes("manager")) return null;
  if (roles.includes("instructor")) return "sessions";
  if (
    roles.includes("assistant_instructor") ||
    roles.includes("divemaster") ||
    roles.includes("captain")
  ) {
    return "boat";
  }
  return null;
}
