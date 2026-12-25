import {
  type BoatWork,
  type BoatWorkDiver,
  type BoatWorkItem,
  boatWorkFor,
  boatWorkItems,
  boatWorkSentence,
} from "@/features/crew-and-boats/boat-work";
import { urgencyFor } from "@/features/day/today-urgency";
import type { StaffTranslator } from "@/i18n/staff-messages";
import {
  boatWorkItemText,
  helpRequestActionText,
  helpRequestDetailText,
  kitUnaskedGroupDetailText,
  missingContactGroupDetailText,
  missingContactNamedDetailText,
  missingFitNamedDetailText,
  missingSizeGroupDetailText,
  offerSeatActionText,
  openTripActionText,
  seatWantedDetailText,
  ungatedNitroxGroupDetailText,
  ungatedNitroxNamedDetailText,
} from "@/i18n/today-labels";
import { openOrdersActionText, openPrepListActionText } from "@/i18n/today-office-labels";
import { lastMinuteEntryMatchesTripDate } from "@/lib/bookings/interests";
import { shopPath } from "@/lib/platform/staff-notices";
import { publicTripPath } from "@/lib/public-site/public-routes";
import { PREP_SECTION_ID } from "@/lib/trips/element-id";
import { whoWantsInHref } from "@/lib/trips/trip-clock";
import {
  blockedDiverActions,
  collapseEmailDeliveries,
  type TodayAction,
  waiverBatchActions,
} from "./today";
import { pushCrewGapRows } from "./today-crew-gap-rows";
import type { TodayRowsContext } from "./today-rows-context";
import { at, shopDay } from "./today-shared";

type DepartureRow = {
  trip: TodayRowsContext["inWindow"][number];
  when: string;
  /** Rows share one departure header, so they never repeat the boat's name. */
  departure: { tripId: string; label: string };
  tripHref: string;
};

function pushHelpRequestRows(
  actions: TodayAction[],
  ctx: TodayRowsContext,
  { trip, when, departure, tripHref }: DepartureRow,
): void {
  const { t, now, helpRequestsByTrip } = ctx;
  for (const request of helpRequestsByTrip.get(trip.id) ?? []) {
    actions.push({
      id: `help-request:${request.id}`,
      kind: "help_request",
      urgency: urgencyFor(trip.startsAt, now),
      subject: request.personName,
      context: when,
      departure,
      detail: helpRequestDetailText(t, {
        kind: request.kind,
        status: request.status,
        helperPersonName: request.helperPersonName,
      }),
      actionLabel: helpRequestActionText(t, request.helperPersonName),
      href: `${tripHref}#booking-${request.bookingId}`,
      helpRequest: {
        requestId: request.id,
        revision: request.revision,
        status: request.status,
        helperPersonId: request.helperPersonId,
        helperPersonName: request.helperPersonName,
        crew: request.crew,
        meetingInstructions: request.meetingInstructions,
      },
      dueAt: trip.startsAt,
    });
  }
}

function pushBlockedDiverRows(
  actions: TodayAction[],
  ctx: TodayRowsContext,
  { trip, when }: DepartureRow,
): void {
  const { readinessByTrip, shopSlug, t, now } = ctx;
  const { boardedAnywhere } = ctx.wave;
  const blockedDivers = (readinessByTrip.get(trip.id) ?? [])
    .filter((row) => row.readiness.status === "blocked")
    .map((row) => ({
      bookingId: row.booking.id,
      personId: row.person.id,
      fullName: row.person.fullName,
      tripId: trip.id,
      tripTitle: `${trip.title} · ${when}`,
      startsAt: trip.startsAt,
      blockers: row.readiness.blockers,
      aboard: boardedAnywhere.get(trip.id)?.has(row.booking.id) === true,
    }));
  actions.push(
    ...waiverBatchActions(blockedDivers, shopSlug, now, t),
    ...blockedDiverActions(blockedDivers, shopSlug, now, t),
  );
}

function pushBoatWorkRows(
  actions: TodayAction[],
  ctx: TodayRowsContext,
  { trip, when, departure, tripHref }: DepartureRow,
): void {
  const { shopSlug, t, now } = ctx;
  const { boatWork } = ctx.wave;
  // The boat's work, from the reader the trip's own band reads (`boatWorkItems`); `oneRowPerDiver` folds each diver's gaps; orders stay one row.
  const work = boatWorkFor(boatWork, trip.id);
  for (const item of boatWorkItems(
    {
      missingSize: work.missingSize.length,
      kitUnasked: work.kitUnasked.length,
      ungatedNitrox: work.ungatedNitrox.length,
      missingContact: work.missingContact.length,
      openOrders: work.openOrders,
    },
    { startsAt: trip.startsAt, now },
  )) {
    if (item.code === "open_orders") {
      actions.push({
        id: `orders:${trip.id}`,
        kind: "payment",
        urgency: urgencyFor(trip.startsAt, now),
        subject: trip.title,
        context: when,
        departure,
        aboutDeparture: true,
        detail: boatWorkSentence(t, item),
        actionLabel: openOrdersActionText(t),
        href: `${shopPath(shopSlug, "orders")}?tripId=${trip.id}&status=open&range=all`,
        dueAt: trip.startsAt,
      });
      continue;
    }
    // Two or more divers with the same gap share one row; one diver keeps their own.
    const groups = boatWorkGroups(item.code, work, { tripHref, t });
    for (const group of groups) {
      actions.push({
        id: `${group.idPrefix}:${trip.id}`,
        kind: group.kind,
        urgency: urgencyFor(trip.startsAt, now),
        subject: trip.title,
        context: when,
        departure,
        aboutDeparture: true,
        detail: group.detail,
        actionLabel: group.actionLabel,
        href: group.href,
        dueAt: trip.startsAt,
      });
    }
    const grouped = new Set(groups.map((group) => group.list));
    for (const gap of boatWorkGaps(item.code, work, { tripHref, t, grouped })) {
      actions.push({
        id: `${gap.idPrefix}:${trip.id}:${gap.diver.personId}`,
        kind: gap.kind,
        urgency: urgencyFor(trip.startsAt, now),
        subject: gap.diver.fullName,
        context: when,
        departure,
        detail: gap.namedDetail,
        actionLabel: gap.actionLabel,
        href: gap.href,
        diver: { personId: gap.diver.personId, items: [gap.item] },
        dueAt: trip.startsAt,
      });
    }
  }
}

function pushSeatWantedRow(
  actions: TodayAction[],
  ctx: TodayRowsContext,
  { trip, when, departure, tripHref }: DepartureRow,
): void {
  const { shopSlug, timeZone, t, now } = ctx;
  const { seatWanted, lastMinuteWindows } = ctx.wave;
  // Against the seats on sale, as the booking transaction counts.
  const openSeats = Math.max(0, trip.sellableCapacity - trip.booked);
  const front = seatWanted.get(trip.id);
  // One item for everyone who wants in (ADR 20261017-one-interest-with-a-scope). The reach test scans a list, so it goes last.
  const waiting = front?.count ?? 0;
  // To the first asker whose whole party fits; none fitting leaves only the panel link.
  const fits = front?.interests.find((interest) => interest.partySize <= openSeats);
  const around =
    openSeats > 0 && urgencyFor(trip.startsAt, now) !== "later"
      ? lastMinuteWindows.filter((entry) =>
          lastMinuteEntryMatchesTripDate(entry, shopDay(trip.startsAt, timeZone)),
        ).length
      : 0;
  if (openSeats > 0 && waiting + around > 0) {
    actions.push({
      id: `seat-wanted:${trip.id}`,
      kind: "seat_wanted",
      urgency: urgencyFor(trip.startsAt, now),
      subject: trip.title,
      context: when,
      departure,
      aboutDeparture: true,
      detail: seatWantedDetailText(t, openSeats, waiting + around),
      // The href stays the real destination for a pre-hydration tap or new tab.
      actionLabel: offerSeatActionText(t),
      href: whoWantsInHref(tripHref),
      ...(fits
        ? {
            offer: {
              tripId: trip.id,
              interestId: fits.interestId,
              personName: fits.personName,
              personEmail: fits.personEmail,
              offeredAt: fits.invitedAt,
              bookingPath: publicTripPath(shopSlug, trip.id),
              tripTitle: trip.title,
              tripWhen: when,
            },
          }
        : {}),
      dueAt: trip.startsAt,
    });
  }
}

export function pushDepartureRows(actions: TodayAction[], ctx: TodayRowsContext): void {
  const { inWindow, shopSlug, timeZone, locale, t, now } = ctx;
  const { deliveryIssues } = ctx.wave;
  for (const trip of inWindow) {
    const when = at(trip.startsAt, timeZone, locale);
    const row = {
      trip,
      when,
      departure: { tripId: trip.id, label: `${trip.title} · ${when}` },
      tripHref: `/shop/${shopSlug}/trips/${trip.id}`,
    };
    pushHelpRequestRows(actions, ctx, row);
    pushBlockedDiverRows(actions, ctx, row);
    pushBoatWorkRows(actions, ctx, row);
    pushCrewGapRows(actions, ctx, row);
    pushSeatWantedRow(actions, ctx, row);
  }

  actions.push(
    ...collapseEmailDeliveries(
      deliveryIssues.map((issue) => ({
        deliveryId: issue.delivery.id,
        bookingId: issue.booking.id,
        fullName: issue.person.fullName,
        personId: issue.person.id,
        isWaiver: issue.delivery.kind !== "booking_confirmation",
        status: issue.delivery.status,
        trip: {
          id: issue.trip.id,
          startsAt: issue.trip.startsAt,
          label: `${issue.trip.title} · ${at(issue.trip.startsAt, timeZone, locale)}`,
        },
      })),
      shopSlug,
      now,
      t,
    ),
  );
}

type BoatWorkGap = {
  idPrefix: string;
  kind: TodayAction["kind"];
  diver: BoatWorkDiver;
  namedDetail: string;
  item: string;
  actionLabel: string;
  href: string;
};

type BoatWorkList = "missingSize" | "kitUnasked" | "ungatedNitrox" | "missingContact";

type BoatWorkGroup = {
  list: BoatWorkList;
  idPrefix: string;
  kind: TodayAction["kind"];
  detail: string;
  actionLabel: string;
  href: string;
};

/** Every name is said: the row has no "and N more". */
function boatWorkGroups(
  code: Exclude<BoatWorkItem["code"], "open_orders">,
  work: BoatWork,
  { tripHref, t }: { tripHref: string; t: StaffTranslator },
): BoatWorkGroup[] {
  const prepHref = `${tripHref}/prep#${PREP_SECTION_ID}`;
  const names = (divers: readonly BoatWorkDiver[]) => divers.map((diver) => diver.fullName);
  const groups: BoatWorkGroup[] = [];
  if (code === "missing_sizes") {
    if (work.missingSize.length > 1) {
      groups.push({
        list: "missingSize",
        idPrefix: "size-missing",
        kind: "dive_prep",
        detail: missingSizeGroupDetailText(t, names(work.missingSize)),
        actionLabel: openPrepListActionText(t),
        href: prepHref,
      });
    }
    if (work.kitUnasked.length > 1) {
      groups.push({
        list: "kitUnasked",
        idPrefix: "kit-unasked",
        kind: "dive_prep",
        detail: kitUnaskedGroupDetailText(t, names(work.kitUnasked)),
        actionLabel: openPrepListActionText(t),
        href: prepHref,
      });
    }
  }
  if (code === "ungated_nitrox" && work.ungatedNitrox.length > 1) {
    groups.push({
      list: "ungatedNitrox",
      idPrefix: "nitrox-group",
      kind: "nitrox_gate",
      detail: ungatedNitroxGroupDetailText(t, names(work.ungatedNitrox)),
      actionLabel: openPrepListActionText(t),
      href: prepHref,
    });
  }
  if (code === "missing_contact" && work.missingContact.length > 1) {
    groups.push({
      list: "missingContact",
      idPrefix: "contact-group",
      kind: "emergency_contact",
      detail: missingContactGroupDetailText(t, names(work.missingContact)),
      actionLabel: openTripActionText(t),
      href: tripHref,
    });
  }
  return groups;
}

function boatWorkGaps(
  code: Exclude<BoatWorkItem["code"], "open_orders">,
  work: BoatWork,
  {
    tripHref,
    t,
    grouped,
  }: { tripHref: string; t: StaffTranslator; grouped: ReadonlySet<BoatWorkList> },
): BoatWorkGap[] {
  const prepHref = `${tripHref}/prep#${PREP_SECTION_ID}`;
  switch (code) {
    case "missing_sizes":
      return [
        ...(grouped.has("missingSize") ? [] : work.missingSize).map((diver) => ({
          idPrefix: "prep",
          kind: "dive_prep" as const,
          diver,
          namedDetail: missingFitNamedDetailText(t, false),
          item: boatWorkItemText(t, "missing_size"),
          actionLabel: openPrepListActionText(t),
          href: prepHref,
        })),
        ...(grouped.has("kitUnasked") ? [] : work.kitUnasked).map((diver) => ({
          idPrefix: "prep",
          kind: "dive_prep" as const,
          diver,
          namedDetail: missingFitNamedDetailText(t, true),
          item: boatWorkItemText(t, "kit_unasked"),
          actionLabel: openPrepListActionText(t),
          href: prepHref,
        })),
      ];
    case "ungated_nitrox":
      return (grouped.has("ungatedNitrox") ? [] : work.ungatedNitrox).map((diver) => ({
        idPrefix: "nitrox",
        kind: "nitrox_gate" as const,
        diver,
        namedDetail: ungatedNitroxNamedDetailText(t),
        item: boatWorkItemText(t, "ungated_nitrox"),
        actionLabel: openPrepListActionText(t),
        href: prepHref,
      }));
    case "missing_contact":
      return (grouped.has("missingContact") ? [] : work.missingContact).map((diver) => ({
        idPrefix: "contact",
        kind: "emergency_contact" as const,
        diver,
        namedDetail: missingContactNamedDetailText(t),
        item: boatWorkItemText(t, "missing_contact"),
        actionLabel: openTripActionText(t),
        href: tripHref,
      }));
  }
}
