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
  type WaiverBatchCode,
  waiverBatchLabelText,
} from "@/i18n/today-labels";
import {
  owedRefundDetailText,
  owedRefundGroupDetailText,
  owedRefundGroupSubjectText,
} from "@/i18n/today-office-labels";
import type { Role } from "@/lib/accounts/authz";
import {
  BLOCKER_ACTIONS,
  blockerDestination,
  isWaiverCode,
  primaryBlocker,
} from "@/lib/boarding/blockers";
import type { ReadinessBlocker } from "@/lib/boarding/readiness";
import type { RollCallGapReason } from "@/lib/boarding/roll-call-gaps";
import type { AgencyCheckableCard } from "@/lib/certifications/agency-check-queue";
import { KIND_AUDIENCE, KIND_SEVERITY, type TodayActionKind } from "@/lib/day/today-kinds";
import { resolveCopy } from "@/lib/platform/copy";
import { formatMoneyCents } from "@/lib/time/format";
import { hasReturned, hasSailed } from "@/lib/trips/trips";
import { rowTone, sortStationRows, toneRank } from "./day-spine";

/**
 * The Today page is a work queue, not a dashboard. Everything on it is either
 * something staff can act on right now, or a timely fact that no other surface
 * makes obvious in one click. Counts that only describe the shop ("upcoming
 * trips", "open seats") belong on Schedule; navigation belongs in the nav.
 *
 * This module is the framework-free half: it turns source-of-truth evidence
 * into ranked, human-readable actions. It never queries; `src/features/day/today/today-reader.ts`
 * gathers the facts and calls in here.
 *
 * How far out the queue looks is *not* decided here: the horizon is shared with
 * Not ready and Check-in and lives in `src/lib/day/operational-window.ts`. The
 * urgency bands below slice that horizon into "how soon"; they never widen it.
 *
 * Words live in the message bundles, not here — `src/i18n/today-labels.ts`
 * maps every code this file produces to its staff-bundle key, and the
 * `src/app`/`src/components` caller does the `t()` call. The one exception is
 * `diverBlockerAction`/`oneRowPerDiver` below: they compose a single
 * rendered `TodayAction.detail`/`actionLabel` string, a field several other
 * call sites (`src/features/day/today/today-reader.ts`) also fill with a plain string, so it stays
 * `string` rather than forking into a second, code-carrying shape. Those two
 * take a `StaffTranslator`, defaulted to English, and resolve through the same
 * `src/i18n/today-labels.ts` helpers (`blockerRowText` for the blocker's own
 * words) rather than calling `t()` inline.
 */

/**
 * Filters the action queue for the viewer's roles, taking the union for multi-role staff.
 * Owners and managers see everything.
 *
 * **What is withheld is not counted**. A captain's
 * Today used to open on "22 jobs for the front desk", a number about rows the
 * role cannot see or act on, 60px above the fold of rows it can ("1 more for
 * other boats and the desk"). Two desk numbers on one screen; the one that
 * stays is the one the reader can open.
 *
 * **No roles means no viewer, not an empty audience.** Every surface that
 * renders this queue passes `session.user.roles`, which `requireStaffSession`
 * guarantees is non-empty. A caller that passes nothing is reading the shop's
 * whole day rather than one person's screen, so nothing is withheld from it.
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
 * How urgent each gap is. The four after-dive kinds — divers' and crew's alike
 * — are pinned to the top band: there is no "before it sails" left to derive
 * from, and a person may be in the water. The dock-count kinds land in "before
 * today's boats": real work, not an emergency.
 *
 * A `stale` gap (one the shop never closed and can no longer settle on the
 * dock) drops a band rather than disappearing — see `ROLL_CALL_RESIDUE_MS` in
 * `src/features/day/today/today-reader.ts`. A signal that self-clears is not a signal. Crew gaps age
 * on exactly the same 48h dock-work / 30-day residue schedule divers' do; a
 * crew member is not less findable than a customer.
 */
export function rollCallGapUrgency(reason: RollCallGapReason, stale: boolean): TodayUrgency {
  if (reason === "departure_uncounted" || reason === "no_roll_call") return "now";
  return stale ? "soon" : "imminent";
}

/**
 * **Where a crew clash stands, for Today** (H-20260916-may-one-hull-carry).
 *
 * Asked of the subject departure's own legs the clash falls on, not of the
 * departure: a three-day course clashing on its third morning has a clash to
 * fix on days one and two and a boat out with it on day three.
 *
 * - `"out"` — some clashing leg has left and is not home. "Left" is
 *   `hasSailed` (the buffered hour every "has the boat gone" question
 *   shares, `.claude/rules/domain.md`), or earlier when the crew have already
 *   recorded the departure roll call: their tap beats the clock, as in
 *   `tripPhaseOf`. The roll call is the departure's, so it only speaks for its
 *   first leg.
 * - `"ahead"` — no clashing leg is out, and one is still to sail.
 * - `null` — every clashing leg is home (`hasReturned`): permanent and
 *   unfixable, said nowhere.
 */
export type CrewClashPhase = "ahead" | "out";

export function crewClashPhase(input: {
  legs: readonly { startsAt: Date; endsAt: Date }[];
  /** The departure's own `startsAt`, which names its first leg. */
  departureStartsAt: Date;
  /** Somebody has been recorded at this departure's `departure` checkpoint. */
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
  /** A bundle key when the usual kind label would misstate the cause. */
  kindLabelKey?: StaffMessageKey;
  urgency: TodayUrgency;
  /** Who or what the work is about — usually a diver's name. */
  subject: string;
  /** Where and when it lands. The reason this is timely. */
  context: string | null;
  /**
   * The boat this work hangs off, when there is one. The queue groups rows
   * under one departure header per boat and drops each row's own copy of the
   * trip name — a fact shared by every row belongs to the group, not the rows
   * (design/principles.md §9). `label` is the header line, already composed
   * with the departure's local time. Rows with no boat (a stuck payment
   * operation, a media chore) leave this unset and stand alone.
   */
  departure?: { tripId: string; label: string };
  /**
   * True when `subject` *is* the departure (prep gaps, open seats, crew
   * gaps) — under a departure header the row leads with its detail, because
   * repeating the header as the row's subject says the boat twice.
   */
  aboutDeparture?: boolean;
  /** Same warning without meeting context; only when the group heading covers every row. */
  detailWithoutMeetingDay?: string;
  /** Meeting identity for conservative grouping; absent for non-course rows. */
  meetingDayNumber?: number;
  /**
   * What is wrong, in staff language.
   *
   * **Empty when the subject already is the whole row.** The desk's two
   * counting rows — "3 messages are waiting on an answer", "1 review is
   * waiting on you" — carried a second sentence that taught the feature to
   * somebody who had already found it, and the surfaces render no separator
   * and no paragraph for an empty one.
   */
  detail: string;
  /**
   * The button label. A verb *only* when the tap performs that verb (waiver
   * sends do; everything else points — "Open Priya's record", "Open roster").
   */
  actionLabel: string;
  href: string;
  /**
   * Present when the tap issues and sends a waiver in place rather than
   * navigating. `href` stays the row's real destination — a pre-hydration tap,
   * a middle-click and an open-in-new-tab all still land on the roster row.
   */
  waiver?: { bookingIds: string[] };
  /**
   * Present when the tap re-sends failed booking confirmations in place — one,
   * or every one a batched row stands for. `href` stays the row's real
   * destination (pre-hydration tap, middle-click, open-in-new-tab), the trip.
   */
  resend?: { bookingIds: string[] };
  /**
   * Present on a `seat_wanted` row: the diver who asked first plus the context
   * the one-tap offer needs for its composer fallback, so staff can offer the
   * seat straight from the queue instead of navigating to the trip. `href`
   * stays the row's real destination (pre-hydration tap, middle-click,
   * open-in-new-tab), the trip's `#who-wants-in` panel.
   */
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
  /**
   * Present on a single-diver `payment` row (payment_due/payment_refunded).
   * `orderId`/`hostedInvoiceUrl` start unset here — this module has no DB
   * access — and `src/features/day/today/today-shop-rows.ts` fills them in only when that
   * booking was actually invoiced through Stripe and the invoice is still open. The
   * queue renders the inline "copy link"/"resend invoice" control only once
   * `orderId` is present; otherwise the row keeps its `href` fallback to the
   * roster (never a dead button). A collapsed multi-diver row has no single
   * booking to act on, so it never carries this.
   */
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
  /**
   * Present on the evening's rental-fit question: the tap
   * writes the size onto the diver's fit in place rather than navigating.
   * `href` stays the row's real destination — the diver's record — so a
   * pre-hydration tap, a middle-click and an open-in-new-tab all still land
   * somewhere the staffer can finish the job by hand.
   *
   * The reservation is the whole payload. It carried the diver, the kind and
   * the size until a `security-reviewer` pass read what that
   * meant on the wire: the control binds these into the action, so a bound
   * size is a size any staff role could post for any diver. The action
   * re-proves all three from the desk's own `fit_adjusted` return instead, and
   * the detail a staffer reads is already rendered into `detail` above.
   */
  rentalFit?: { reservationId: string };
  /**
   * A lone diver whose headline is a card still waiting for its check
   * (`certification_pending`): who, so the shop home can offer the agency check
   * from the row (H-20261008-cert-check-extension). `cards` is empty as the queue words the row and filled
   * by the read (`withAgencyChecks`, `src/features/day/today/today-reader.ts`); a row whose diver holds
   * no card the extension can check has none.
   */
  agencyCheck?: { personId: string; cards: readonly AgencyCheckableCard[] };
  /**
   * The staff member a staff row is about (`staff_credential_due`), so the crew
   * lens can keep a reader's own row open rather than fold it with the desk's.
   */
  staffPersonId?: string;
  /**
   * Who a `crew_away` row names: the week line counts these people, once each
   * however many departures they are away for, and the row
   * offers each a "working it anyway".
   */
  crewAway?: { people: readonly { personId: string; fullName: string }[] };
  /**
   * **The diver a row is about, and the short name of each gap it says is
   * open for them** ("waiver", "emergency contact"), worst first. Set on every
   * row about one diver's own gap on one boat, so `oneRowPerDiver` can name
   * each diver once under their boat with every item open for them.
   */
  diver?: {
    personId: string;
    items: readonly string[];
    /** Raised from a readiness blocker: it leads a merged row and keeps its own fix and sentence. */
    readiness?: true;
  };
  /**
   * A row that acts on divers already named in rows of their own (the boat's
   * one-tap waiver send): it is not counted again as a job.
   */
  batch?: true;
  /**
   * A tone louder than the kind's own, when a merged diver row folds in a row
   * that was (`oneRowPerDiver`): a payment lead with an ungated nitrox request
   * reads as the warning the nitrox row was. Read through `rowTone`.
   */
  tone?: "danger" | "warning";
  /** The departure this hangs off; drives urgency and ordering. */
  dueAt: Date | null;
};

/**
 * **The headline for a diver who is already aboard, worst first by what it
 * means in the water** — not by how long the fix takes, which is the ashore
 * order above. Once the diver is on the boat an unsigned waiver is a missing
 * medical declaration, so it outranks a card that does not reach the site:
 * a crew told only "Not certified" plans a shallower dive for somebody who has
 * never answered a medical question. The
 * same order the departure card's aboard line used (`aboardBlockerKind`,
 * `src/lib/boarding/readiness/`), with payment last.
 */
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
    ABOARD_HEADLINE_RANK[BLOCKER_ACTIONS[blocker.code].kind] ?? Number.MAX_SAFE_INTEGER;
  let best: ReadinessBlocker | null = null;
  for (const blocker of blockers) if (!best || rank(blocker) < rank(best)) best = blocker;
  return best;
}

/**
 * Which blocker a diver's row leads with, and whether it is an `Aboard` row.
 * **Money owed never makes one**: it is the one blocker that changes nothing
 * in the water, and a danger-toned row beside the missing-diver rows saying
 * "Payment due." is how the red rows become wallpaper (DOM-H3). That diver
 * keeps an ordinary payment row.
 */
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
    aboard: Boolean(diver.aboard) && BLOCKER_ACTIONS[blocker.code].kind !== "payment",
  };
}

/**
 * Whether a blocked diver aboard a boat that is out keeps a `blocked_aboard`
 * row: any open blocker but money alone, which changes nothing in the water.
 * The nav badge counts exactly these divers (`blockedOnNextBoatDay`).
 */
export function isBlockedAboard(blockers: readonly ReadinessBlocker[]): boolean {
  return headlineFor({ blockers, aboard: true })?.aboard === true;
}

/** A diver's other blockers, the one that takes longest to clear first (`KIND_SEVERITY`). */
function worstFirst(blockers: readonly ReadinessBlocker[]): ReadinessBlocker[] {
  const rank = (blocker: ReadinessBlocker) => KIND_SEVERITY[BLOCKER_ACTIONS[blocker.code].kind];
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
  /**
   * Their departure result is `boarded`: the diver is on the boat with the
   * blocker still open. The row keeps its fix and takes the `blocked_aboard`
   * kind, which is what says so — the departure card used to carry that as a
   * sentence of its own, beside this row telling the same blocker as if the
   * diver were still on the dock.
   */
  aboard?: boolean;
};

/**
 * One action per blocked diver, pointed at the surface that clears the
 * headline blocker, in a few words (`blockerRowText`). The full sentence and
 * every other blocker the diver owes are one tap away on the record.
 *
 * `t` is the request-locale translator; the caller passes its own.
 */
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
    // Every blocker the diver owes, the headline first, so the one row that
    // names them under their boat can say all of it (`oneRowPerDiver`).
    diver: {
      personId: input.personId,
      items: [blocker, ...worstFirst(input.blockers.filter((each) => each !== blocker))].map(
        (each) => blockerItemText(t, each),
      ),
      readiness: true,
    },
    // Never on a held seat (H-20260724-one-person-per-email): the human on this booking may not be the
    // one whose cards are on file, so nobody checks that person's card from
    // here until a staffer confirms who it is. Said outright, not left to
    // which blocker heads the row.
    ...(blocker.code === "certification_pending" &&
    !input.blockers.some((each) => each.code === "identity_unconfirmed")
      ? { agencyCheck: { personId: input.personId, cards: [] } }
      : {}),
    dueAt: input.startsAt,
  };
}

/**
 * **Every blocked diver is a row of their own**. The queue used to fold a boat's
 * divers with the
 * same headline blocker into one counted row ("3 waivers not signed"), so the
 * desk tapped through to the roster to find out who. Now each blocked diver
 * is named; `oneRowPerDiver` then folds a diver's other gaps on the same boat
 * into that one row, and the boat's group caps a long list behind
 * "and N more" (`NeedsYouGroups`), so a busy boat still cannot bury the rest.
 *
 * Readiness is a safety surface: this drops nobody. Every diver with an open
 * blocker yields exactly one row, and a diver with none yields nothing.
 */
export function blockedDiverActions(
  divers: readonly DiverBlockerInput[],
  shopSlug: string,
  now: Date,
  t: StaffTranslator,
): TodayAction[] {
  return divers.flatMap((diver) => diverBlockerAction(diver, shopSlug, now, t) ?? []);
}

/**
 * **One tap still sends a boat's waivers** (coordinator): the
 * divers stay named one row each, and when two or more ashore on one boat lead
 * with the same waiver gap, one row about the boat sends them all — "3 waivers
 * not signed, not sent yet · Send waivers" — the batch the counted rows used to
 * carry. Grouped by headline, as that batch was, so a held seat
 * (`identity_unconfirmed` leads) never gets a waiver from it. Aboard divers keep
 * their own rows: a send cannot reach somebody already on the boat.
 */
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
        // Built like the open-orders row: a row about the departure renders
        // its detail, never its subject (layer 3 auditor review, B1).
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
 * **Needs you names each diver once per boat**. Every row about one diver's own gap on one boat
 * (`diver` set) is
 * folded into one row: the most pressing of them, by the list's own order
 * (`sortStationRows`), keeps its kind, its fix and its door, and its detail
 * becomes every item open for that diver — "waiver, emergency contact". A
 * diver with one gap keeps the row they had, sentence and all.
 *
 * Grouped **by diver inside each boat**: a diver on two boats
 * is a row under each, because the fix for one departure is not the other's.
 * Rows that cannot name a person (orders, open seats, crew) pass through.
 *
 * Runs after `filterActionsForRoles`, so a row names only the items its reader
 * may see. The merged row sits where the diver's first row stood.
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
    // The group is written where its first row stood, then forgotten.
    if (!rows) continue;
    byDiver.delete(key);
    out.push(diverRow(rows, t));
  }
  return out;
}

/**
 * One diver's rows on one boat as the one row that names every item.
 *
 * **A readiness blocker leads** whatever the list's rank says (layer 3 desk
 * review, B1): a payment blocker under a rental size lost its invoice control
 * and its door. And **it keeps its own sentence**, the other gaps after it
 * (auditor review, B2): "Not cleared to dive by a physician; also waiver" —
 * never a list of topics that reads a physician's no as paperwork. A row of
 * boat work alone says its items: "rental size, emergency contact".
 */
function diverRow(rows: readonly TodayAction[], t: StaffTranslator): TodayAction {
  const sorted = sortStationRows(rows);
  const lead = sorted.find((row) => row.diver?.readiness) ?? sorted[0];
  if (!lead?.diver) throw new Error("diverRow takes rows about one diver");
  const items = [
    ...new Set(
      [lead, ...sorted.filter((row) => row !== lead)].flatMap((row) => row.diver?.items ?? []),
    ),
  ];
  // The row is as loud as the loudest row it stands for.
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

/** One email that never reached a diver, with the departure it was about. */
export type EmailDeliveryIssueInput = {
  deliveryId: string;
  bookingId: string;
  personId?: string;
  fullName: string;
  isWaiver: boolean;
  status: "sent" | "failed" | "not_configured";
  trip: { id: string; startsAt: Date; label: string };
};

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * **Emails that failed for several people are one row**.
 * Batched by what was sent and why it did not arrive — a waiver link and a
 * confirmation resend through different paths, and an unconfigured sender is
 * a different fix from a bounce — across the whole window, so one bad morning
 * of mail is one job, not a screen of identical rows.
 *
 * A lone email keeps its diver's name as the subject. A batch says the count
 * as its whole sentence, resends every one of them in one tap, and names its
 * boat only when it has a single one.
 */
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
    // Departure, then its label, then the ids, so a batch over two boats at the
    // same minute points at the same one whatever order it arrived in.
    // Code-unit comparison: the key is a tiebreak, not a reading order.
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
      // One tap resends in place. A waiver reuses the WP-1 issue-and-deliver
      // path (a fresh link, since the token is never stored); a confirmation
      // retries from the stored booking. `href` stays the row's real
      // destination — the roster row, or the trip, or for a batch over several
      // boats the earliest one's roster.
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

/** One diver owed money for a departure the shop cancelled. Dates already formatted by the caller. */
export type OwedRefundInput = {
  bookingId: string;
  diverName: string;
  tripId: string;
  tripTitle: string;
  /** The departure’s date, formatted in the shop’s own zone by the caller. */
  when: string;
  amountCents: number | null;
  currency: string;
};

/**
 * **Five refunds owed on one cancelled boat is one job, not five.**
 *
 * The folding the queue once applied to blocked divers, applied
 * to the money a cancelled departure owes: a shop that pulls a charter off the
 * board owes every seat on it, so the queue drew one row per diver and each one
 * repeated "You cancelled the departure and the money couldn’t go back by
 * card" — one fact at equal weight, five times (principle 9, and the
 * cross-out test it ends on).
 *
 * A lone owed seat keeps the row it always had, down to its `owed-refund:<id>`
 * and the diver as its subject: a named person is more useful than "1 refund",
 * and there is nothing to say twice.
 *
 * The total is only stated when every seat in the group carries an amount **in
 * one currency**. A missing amount is a real state here — `owedRefundDetailText`
 * has a whole message for it — so summing around one would print a total that
 * is quietly short, which is the one thing a money figure may never be.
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
        // The departure it was cancelled from: where the seat is, and where
        // the payment gets marked refunded once the cash is back in a hand.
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

/**
 * Which lens Today leads with for the signed-in staffer
 * (20260721-role-aware-landing). Owners and managers triage the whole shop, so
 * they get no lens; instructors lead with their sessions; assistant instructors,
 * divemasters and captains lead with their boat. Instructor wins for people
 * holding both, matching the demo switcher's precedence — an Assistant
 * Instructor is a certified assistant in the water, not the person whose
 * sessions these are.
 */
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
