import { and, asc, desc, eq, gt, lt } from "drizzle-orm";
import { keysOf } from "@/lib/platform/typed-record";
import { anElement, callComponent, elementOf, onlyDrawn } from "@/test/element-of";
import { instance, text } from "@/test/narrow";
import "@/test/harness";
import Link from "next/link";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@/test/fake-next-server";
import "@/test/fake-i18n-request";
import { RetryReturningDiverMemory } from "@/app/_components/RetryReturningDiverMemory";
import { SubmitButton } from "@/components/SubmitButton";
import {
  bookings,
  peopleWithRemoved,
  rentalFitProfiles,
  trips,
  tripsWithDeleted,
} from "@/db/schema";
import { setTripStatus } from "@/db/trips/trips";
import type { LiveReadyPage, ReadyPageData } from "@/features/boarding/ready-page";
import { diverTranslator } from "@/i18n/messages";
import { READINESS_BLOCKERS, type ReadinessBlockerCode } from "@/lib/boarding/readiness";
import { HOUR_MS, nowDate } from "@/lib/time/clock";
import { aCourseFormsReading } from "@/test/course-forms";
import { fileScopedShopContext } from "@/test/db";
import { aCancelledReadyPage, liveSeat } from "@/test/ready-page";
import { AddSeat } from "./_components/AddSeat";
import { HeldAfterDiveCard, NoShowCard } from "./_components/AfterDiveDoors";
import { AfterState } from "./_components/AfterState";
import { ChangedFacts } from "./_components/ChangedFacts";
import { DiverReadinessPage } from "./_components/DiverReadinessPage";
import { UnavailableReadyLink } from "./_components/ExpiredLink";
import { OwnPhotoAndDays } from "./_components/OwnPhotoAndDays";
import { PartyClaimPanel } from "./_components/PartyClaimPanel";
import { PartySection, partyClaimSeats } from "./_components/PartySection";
import { ReadyBookedPage } from "./_components/ReadyBookedPage";
import { ReadyBookedShell } from "./_components/ReadyBookedShell";
import { ReadyThreadPage } from "./_components/ReadyMasthead";
import { SignStepActions } from "./_components/SignStepActions";
import { ThreadSections } from "./_components/ThreadSections";
import { ThreadSpine, type ThreadSpineStep, ThreadStatus } from "./_components/ThreadSpine";
import { TripCancelledCard } from "./_components/TripCancelledCard";
import {
  drawn,
  type Element,
  elementsOf,
  everyElement,
  readinessToken,
  readyLayout,
  readyPage,
} from "./page.test-support";

const inFlight: Promise<unknown>[] = [];

vi.mock("@/features/platform/render-connection", () => ({
  connectionForRoute: vi.fn(async () => undefined),
}));
vi.mock("@/features/boarding/ready", async (original) => {
  const real = await original<typeof import("@/features/boarding/ready")>();
  return {
    ...real,
    getBookedCard: vi.fn(real.getBookedCard),
    getReadyPageData: vi.fn(real.getReadyPageData),
  };
});
vi.mock("@/features/after-the-dive/recap", async (original) => {
  const real = await original<typeof import("@/features/after-the-dive/recap")>();
  return {
    ...real,
    getRecapPageState: vi.fn(real.getRecapPageState),
    readDockEvidence: vi.fn(real.readDockEvidence),
  };
});
vi.mock("./_components/ready-date-actions", async (original) => {
  const real = await original<typeof import("./_components/ready-date-actions")>();
  return {
    ...real,
    readReadyActions: vi.fn((...args: Parameters<typeof real.readReadyActions>) => {
      const reads = real.readReadyActions(...args);
      inFlight.push(...Object.values(reads));
      return reads;
    }),
  };
});
vi.mock("@/features/bookings/seat-claims", async (original) => {
  const real = await original<typeof import("@/features/bookings/seat-claims")>();
  return { ...real, issuePartySeatClaims: vi.fn(real.issuePartySeatClaims) };
});
vi.mock("@/db/training/course-forms-enrollment", async (original) => {
  const real = await original<typeof import("@/db/training/course-forms-enrollment")>();
  return { ...real, getCourseFormsForBooking: vi.fn(real.getCourseFormsForBooking) };
});
vi.mock("./booking-actions", async (original) => ({
  ...(await original<typeof import("./booking-actions")>()),
  addSeatFromReady: vi.fn(),
}));
vi.mock("./gear-actions", async (original) => ({
  ...(await original<typeof import("./gear-actions")>()),
  confirmCarriedFactsFromReady: vi.fn(),
  saveTanksFromReady: vi.fn(),
}));
vi.mock("./paperwork-actions", async (original) => ({
  ...(await original<typeof import("./paperwork-actions")>()),
  saveEmergencyContactFromReady: vi.fn(),
}));
vi.mock("./day-of-actions", async (original) => ({
  ...(await original<typeof import("./day-of-actions")>()),
  saveDayOfDetailsFromReady: vi.fn(),
}));

vi.mock("@/app/(token)/recap/[token]/actions", async (original) => ({
  ...(await original<typeof import("@/app/(token)/recap/[token]/actions")>()),
  startTipAction: vi.fn(),
  submitRecapPulseAction: vi.fn(),
  submitReviewAction: vi.fn(),
  unshareRecapPhotoAction: vi.fn(),
}));
vi.mock("./recap-photo-actions", () => ({ uploadRecapPhotoFromReadyAction: vi.fn() }));
vi.mock("@/features/boarding/wallet-pass", async (original) => ({
  ...(await original<typeof import("@/features/boarding/wallet-pass")>()),
  walletUrlForToken: vi.fn((token: string, enabled: boolean) =>
    enabled ? `/pass/${token}` : undefined,
  ),
}));

const ctx = fileScopedShopContext({ history: true });

import * as recapActions from "@/app/(token)/recap/[token]/actions";
import { recapTokenFor } from "@/db/after-the-dive/recap-links";
import * as courseForms from "@/db/training/course-forms-enrollment";
import * as recap from "@/features/after-the-dive/recap";
import * as ready from "@/features/boarding/ready";
import * as seatClaims from "@/features/bookings/seat-claims";
import * as bookingActions from "./booking-actions";
import * as dayOfActions from "./day-of-actions";
import * as gearActions from "./gear-actions";
import * as paperworkActions from "./paperwork-actions";
import * as recapPhotoActions from "./recap-photo-actions";

const realReady = await vi.importActual<typeof import("@/features/boarding/ready")>(
  "@/features/boarding/ready",
);
const realRecap = await vi.importActual<typeof import("@/features/after-the-dive/recap")>(
  "@/features/after-the-dive/recap",
);
const t = diverTranslator("en-US");

afterEach(async () => {
  await Promise.allSettled(inFlight.splice(0));
  vi.clearAllMocks();
});

type Seat = { bookingId: string; tripId: string; token: string };
type BookedCard = NonNullable<Awaited<ReturnType<typeof ready.getBookedCard>>>;

async function seatBeforeTheDive(): Promise<Seat> {
  const [seat] = await ctx.db
    .select({ bookingId: bookings.id, tripId: trips.id })
    .from(bookings)
    .innerJoin(trips, eq(trips.id, bookings.tripId))
    .where(
      and(
        eq(bookings.shopId, ctx.shop.id),
        eq(bookings.status, "booked"),
        eq(trips.status, "scheduled"),
        gt(trips.startsAt, new Date(nowDate().getTime() + 48 * HOUR_MS)),
      ),
    )
    .orderBy(asc(trips.startsAt), asc(bookings.id))
    .limit(1);
  if (!seat) throw new Error("the seeded shop has no seat before the dive");
  return { ...seat, token: await readinessToken(ctx, seat.bookingId) };
}

async function seatAfterTheDive(): Promise<Seat> {
  const seats = await ctx.db
    .select({ bookingId: bookings.id, tripId: trips.id })
    .from(bookings)
    .innerJoin(trips, eq(trips.id, bookings.tripId))
    .where(
      and(
        eq(bookings.shopId, ctx.shop.id),
        eq(bookings.status, "booked"),
        eq(trips.status, "scheduled"),
        lt(trips.endsAt, new Date(nowDate().getTime() - 6 * HOUR_MS)),
      ),
    )
    .orderBy(desc(trips.startsAt), asc(bookings.id))
    .limit(25);
  for (const seat of seats) {
    if ((await recap.getRecapPageState(ctx.db, seat.bookingId)).kind !== "recap") continue;
    vi.mocked(recap.getRecapPageState).mockClear();
    return { ...seat, token: await readinessToken(ctx, seat.bookingId) };
  }
  throw new Error("the seeded shop has no past seat with an open recap");
}

async function holdSeat(bookingId: string, bookedAs: string) {
  await ctx.db
    .update(bookings)
    .set({ identityUnconfirmedAt: nowDate(), identityBookedAs: bookedAs })
    .where(eq(bookings.id, bookingId));
}

async function releaseSeat(bookingId: string) {
  await ctx.db.update(bookings).set({ status: "no_show" }).where(eq(bookings.id, bookingId));
}

async function personNameOf(bookingId: string) {
  const [row] = await ctx.db
    .select({ fullName: peopleWithRemoved.fullName })
    .from(bookings)
    .innerJoin(peopleWithRemoved, eq(peopleWithRemoved.id, bookings.personId))
    .where(eq(bookings.id, bookingId));
  if (!row) throw new Error("seat has no person");
  return row.fullName;
}

function titlesIn(node: unknown): string[] {
  return everyElement(node)
    .map((element) => element.props.title)
    .filter((title): title is string => typeof title === "string");
}

function wordsIn(node: unknown, found: string[] = []): string[] {
  for (const element of everyElement(node)) {
    for (const value of Object.values(element.props ?? {})) {
      const values = Array.isArray(value) ? value : [value];
      found.push(...values.filter((each): each is string => typeof each === "string"));
    }
  }
  return found;
}

function releasedCardTitles(node: unknown): string[] {
  const cards = everyElement(node).filter(
    (element) =>
      typeof element.type === "function" &&
      elementsOf(element.props.children, PartyClaimPanel).length === 1,
  );
  return cards.flatMap((card) => titlesIn(callComponent(card)));
}

async function refusal(page: Promise<unknown>): Promise<string> {
  try {
    await drawn(page);
  } catch (error) {
    return instance(error, Error).message;
  }
  throw new Error("the page rendered instead of leaving");
}

function bookedCardWith(patch: (card: BookedCard) => Partial<BookedCard>) {
  vi.mocked(ready.getBookedCard).mockImplementationOnce(async (...args) => {
    const card = await realReady.getBookedCard(...args);
    if (!card) throw new Error("no booked card for the seat");
    return { ...card, ...patch(card) };
  });
}

function readyDataWith(patch: ((data: LiveReadyPage) => ReadyPageData) | null) {
  vi.mocked(ready.getReadyPageData).mockImplementationOnce(async (...args) => {
    const data = liveSeat(await realReady.getReadyPageData(...args));
    return patch ? patch(data) : null;
  });
}

describe("the confirmation paints before the thread", () => {
  it("declines the fast path wherever a terminal card could apply", async () => {
    const { token } = await seatBeforeTheDive();
    const live = anElement(await readyPage(token, { booked: "1" }));
    expect(live.type).toBe(ReadyBookedShell);

    const boatHome = new Date(nowDate().getTime() - HOUR_MS);
    const patches: ((card: BookedCard) => Partial<BookedCard>)[] = [
      () => ({ bookingCancelled: true }),
      () => ({ departureCancelled: true }),
      (card) => ({ trip: { ...card.trip, endsAt: boatHome } }),
    ];
    for (const patch of patches) {
      bookedCardWith(patch);
      const declined = anElement(await readyPage(token, { booked: "1" }));
      expect(declined.type).toBe(DiverReadinessPage);
      expect(declined.props.underBookedHeader).toBe(false);
    }
    expect(ready.getBookedCard).toHaveBeenCalledTimes(4);
  });
});

describe("a terminal card under the booked header", () => {
  it("leaves for the plain /ready URL instead of rendering its own main", async () => {
    const { token } = await seatBeforeTheDive();
    const plainUrl = `REDIRECT:/ready/${token}`;

    readyDataWith(({ shop, trip, detail }) => aCancelledReadyPage({ shop, trip, detail }));
    expect(await refusal(readyPage(token, { booked: "1" }))).toBe(plainUrl);

    readyDataWith(null);
    expect(await refusal(readyPage(token, { booked: "1" }))).toBe(plainUrl);
  });

  it("returns none of the terminal cards bare", async () => {
    const { token } = await seatBeforeTheDive();

    readyDataWith(null);
    const unavailable = await drawn(readyPage(token));
    expect(elementsOf(unavailable, UnavailableReadyLink)).toHaveLength(1);
    expect(elementsOf(unavailable, ReadyThreadPage)).toHaveLength(0);

    readyDataWith(({ shop, trip, detail }) => aCancelledReadyPage({ shop, trip, detail }));
    const cancelled = await drawn(readyPage(token));
    expect(elementsOf(cancelled, ReadyThreadPage)).toHaveLength(0);
    expect(elementsOf(cancelled, ThreadSpine)).toHaveLength(0);
    expect(titlesIn(cancelled).length).toBeGreaterThan(0);

    const home = await seatAfterTheDive();
    const afterglow = await drawn(readyPage(home.token, { booked: "1" }));
    expect(elementsOf(afterglow, AfterState)).toHaveLength(1);
    expect(elementsOf(afterglow, ReadyBookedShell)).toHaveLength(0);
    expect(ready.getBookedCard).not.toHaveBeenCalled();
  });
});

describe("after the dive", () => {
  it("decides the state before it composes any of the prep page", async () => {
    const { token } = await seatAfterTheDive();
    const page = await drawn(readyPage(token));
    expect(elementsOf(page, AfterState)).toHaveLength(1);
    for (const prep of [ReadyThreadPage, ThreadStatus, ThreadSpine]) {
      expect(elementsOf(page, prep)).toHaveLength(0);
    }
    expect(ready.getReadyPageData).not.toHaveBeenCalled();
  });

  it("asks the crew's own roll call before it says anybody dived", async () => {
    const before = await seatBeforeTheDive();
    const thread = await drawn(readyPage(before.token));
    expect(elementsOf(thread, ThreadSpine)).toHaveLength(1);
    expect(recap.readDockEvidence).not.toHaveBeenCalled();
    expect(recap.getRecapPageState).not.toHaveBeenCalled();

    const home = await seatAfterTheDive();
    const counted = await drawn(readyPage(home.token));
    expect(elementsOf(counted, AfterState)).toHaveLength(1);
    expect(recap.readDockEvidence).toHaveBeenCalledTimes(1);
    expect(vi.mocked(recap.readDockEvidence).mock.calls[0]?.[1]).toEqual([
      { booking: { id: home.bookingId }, shop: { id: ctx.shop.id }, trip: { id: home.tripId } },
    ]);

    vi.mocked(recap.readDockEvidence).mockImplementationOnce(async (...args) => ({
      ...(await realRecap.readDockEvidence(...args)),
      boarded: new Set<string>(),
      notBoarded: new Set<string>(),
      neverCounted: new Set([home.bookingId]),
    }));
    const uncounted = await drawn(readyPage(home.token));
    for (const afterglow of [AfterState, NoShowCard, HeldAfterDiveCard]) {
      expect(elementsOf(uncounted, afterglow)).toHaveLength(0);
    }
    expect(elementsOf(uncounted, ReadyThreadPage)).toHaveLength(1);
  });

  it("hands the recap's doors a recap token, and this page's own only to the photo upload", async () => {
    const { token, bookingId } = await seatAfterTheDive();
    const afterglow = onlyDrawn(await drawn(readyPage(token)), AfterState);
    const recapToken = await recapTokenFor(ctx.db, { shopId: ctx.shop.id, bookingId });
    expect(recapToken).not.toBe(token);
    const doors = afterglow.props.context.actions;
    const form = new FormData();
    for (const door of Object.values(doors)) await door(form);
    for (const recapDoor of [
      recapActions.submitReviewAction,
      recapActions.unshareRecapPhotoAction,
      recapActions.startTipAction,
      recapActions.submitRecapPulseAction,
    ]) {
      expect(vi.mocked(recapDoor).mock.calls.map(([bound]) => bound)).toEqual([recapToken]);
    }
    expect(vi.mocked(recapPhotoActions.uploadRecapPhotoFromReadyAction).mock.calls).toEqual([
      [token, form],
    ]);
  });

  it("answers a canceled departure on the branch a canceled departure reaches", async () => {
    for (const seat of [await seatBeforeTheDive(), await seatAfterTheDive()]) {
      await setTripStatus(ctx.db, {
        shopId: ctx.shop.id,
        tripId: seat.tripId,
        status: "cancelled",
      });
      const [trip] = await ctx.db
        .select({ status: tripsWithDeleted.status })
        .from(tripsWithDeleted)
        .where(eq(tripsWithDeleted.id, seat.tripId));
      expect(trip?.status).toBe("cancelled");
      const page = await drawn(readyPage(seat.token));
      const cards = elementsOf(page, TripCancelledCard);
      expect(cards).toHaveLength(1);
      const [card] = cards;
      if (!card) throw new Error("no cancelled card");
      expect(elementOf(card, TripCancelledCard).props.data.detail.trip.id).toBe(seat.tripId);
      for (const other of [AfterState, UnavailableReadyLink, ReadyThreadPage, ThreadSpine]) {
        expect(elementsOf(page, other)).toHaveLength(0);
      }
    }
  });
});

describe("a held seat before the dive", () => {
  it("says only that the desk must confirm who it is, with no prep step", async () => {
    const { token, bookingId } = await seatBeforeTheDive();
    await holdSeat(bookingId, "Walk Up Guest");
    const page = await drawn(readyPage(token));
    expect(elementsOf(page, ReadyThreadPage)).toHaveLength(1);
    expect(elementsOf(page, ThreadSections)).toHaveLength(1);
    for (const prep of [
      ThreadSpine,
      ThreadStatus,
      SignStepActions,
      ChangedFacts,
      OwnPhotoAndDays,
    ]) {
      expect(elementsOf(page, prep)).toHaveLength(0);
    }
    expect(wordsIn(page)).toContain(t(READINESS_BLOCKERS.identity_unconfirmed.checklistKey));
  });

  it("is what keeps the matched diver's photo and days off, which a live seat does get", async () => {
    const { token } = await seatBeforeTheDive();
    expect(elementsOf(await drawn(readyPage(token)), OwnPhotoAndDays)).toHaveLength(1);
  });
});

describe("a held seat's greeting", () => {
  it("greets the booked-as name without automatically saving identity", async () => {
    const { token, bookingId } = await seatBeforeTheDive();
    const matched = await personNameOf(bookingId);
    await holdSeat(bookingId, "Walk Up Guest");
    const shell = elementOf(await readyPage(token, { booked: "1" }), ReadyBookedShell);
    expect(shell.props.card.greetingName).toBe("Walk Up Guest");
    const page = await drawn(shell, new Set([ReadyBookedShell, ReadyBookedPage]));
    const words = wordsIn(page).join("\n");
    expect(words).toContain("Walk");
    expect(words).not.toContain(matched);
    expect(words).not.toContain(text(matched.split(" ")[0]));

    const layout = everyElement(readyLayout(null));
    expect(layout.filter((element) => element.type === RetryReturningDiverMemory)).toHaveLength(1);
  });
});

describe("a held seat after the dive", () => {
  it("answers with its own card before the recap is read", async () => {
    const { token, bookingId } = await seatAfterTheDive();
    await holdSeat(bookingId, "Walk Up Guest");
    const page = await drawn(readyPage(token));
    expect(elementsOf(page, HeldAfterDiveCard)).toHaveLength(1);
    for (const other of [NoShowCard, AfterState, ReadyThreadPage]) {
      expect(elementsOf(page, other)).toHaveLength(0);
    }
    expect(recap.getRecapPageState).not.toHaveBeenCalled();
  });
});

describe("a seat the desk released", () => {
  it("answers with its own card before the prep page, after the finished day", async () => {
    const before = await seatBeforeTheDive();
    await releaseSeat(before.bookingId);
    const released = await drawn(readyPage(before.token));
    expect(releasedCardTitles(released)).toEqual([t("ready.seatReleasedHeading")]);
    for (const prep of [ReadyThreadPage, ThreadStatus, ThreadSpine]) {
      expect(elementsOf(released, prep)).toHaveLength(0);
    }

    const home = await seatAfterTheDive();
    await releaseSeat(home.bookingId);
    const finished = await drawn(readyPage(home.token));
    expect(elementsOf(finished, NoShowCard)).toHaveLength(1);
    expect(releasedCardTitles(finished)).toEqual([]);
  });

  it("keeps the lead's party claim panel on the released card", async () => {
    const { token, bookingId } = await seatBeforeTheDive();
    await releaseSeat(bookingId);
    const page = await drawn(readyPage(token));
    expect(seatClaims.issuePartySeatClaims).toHaveBeenCalledWith(ctx.db, {
      shopId: ctx.shop.id,
      leadBookingId: bookingId,
    });
    const claims = await vi.mocked(seatClaims.issuePartySeatClaims).mock.results.at(-1)?.value;
    const panels = elementsOf(page, PartyClaimPanel);
    expect(panels).toHaveLength(1);
    expect(panels[0]?.props.seats).toEqual(partyClaimSeats(claims));
    expect(releasedCardTitles(page)).toEqual([t("ready.seatReleasedHeading")]);
  });
});

function spineSteps(page: unknown): readonly ThreadSpineStep[] {
  return onlyDrawn(page, ThreadSpine).props.steps;
}

function spineStep(page: unknown, id: ThreadSpineStep["id"]): ThreadSpineStep {
  const step = spineSteps(page).find((each) => each.id === id);
  if (!step) throw new Error(`no ${id} step on the spine`);
  return step;
}

type SignStep = ReturnType<typeof elementOf<Parameters<typeof SignStepActions>[0]>>;

function signStep(page: unknown, token: string): SignStep {
  const body = elementOf(spineStep(page, "sign").body, SignStepActions);
  expect(body.props.token).toBe(token);
  return body;
}

function ofType(elements: Element[], type: unknown): Element[] {
  return elements.filter((element) => element.type === type);
}

function signControls(step: SignStep): Element[] {
  return everyElement(SignStepActions(step.props));
}

function blockedOn(codes: readonly ReadinessBlockerCode[], patch: Partial<LiveReadyPage> = {}) {
  readyDataWith((data) => ({
    ...data,
    ...patch,
    detail: {
      ...data.detail,
      readiness: { ...data.detail.readiness, blockers: codes.map((code) => ({ code })) },
    },
  }));
}

async function carryFitFromBefore(bookingId: string) {
  const [seat] = await ctx.db
    .update(bookings)
    .set({ carriedFactsConfirmedAt: null })
    .where(eq(bookings.id, bookingId))
    .returning({ personId: bookings.personId, createdAt: bookings.createdAt });
  if (!seat) throw new Error("no seat to carry a fit to");
  const fitStatedAt = new Date(seat.createdAt.getTime() - 24 * HOUR_MS);
  await ctx.db
    .insert(rentalFitProfiles)
    .values({ shopId: ctx.shop.id, personId: seat.personId, rentsFins: true, fitStatedAt })
    .onConflictDoUpdate({
      target: [rentalFitProfiles.shopId, rentalFitProfiles.personId],
      set: { fitStatedAt },
    });
}

function functionsIn(value: unknown, seen = new Set<unknown>()): unknown[] {
  if (typeof value === "function") return [value];
  if (value === null || typeof value !== "object" || seen.has(value)) return [];
  seen.add(value);
  const proto = Object.getPrototypeOf(value);
  const walked =
    "type" in value && "props" in value
      ? [value.props]
      : Array.isArray(value) || proto === Object.prototype || proto === null
        ? Object.values(value)
        : [];
  return walked.flatMap((each) => functionsIn(each, seen));
}

describe("anything changed", () => {
  it("keeps the sensitive record out of the confirm-at-a-glance panel", async () => {
    const { token, bookingId } = await seatBeforeTheDive();
    await carryFitFromBefore(bookingId);
    const page = await drawn(readyPage(token));
    const panel = elementOf(spineStep(page, "changes").body, ChangedFacts);
    const actions = panel.props.actions;
    expect(Object.keys(actions).sort()).toEqual(["confirm", "saveContact", "saveTanks"]);
    const doors = functionsIn(panel.props).filter((door) => door !== panel.props.t);
    expect(new Set(doors)).toEqual(new Set(Object.values(actions)));

    const form = new FormData();
    for (const door of Object.values(actions)) await door(form);
    for (const opened of [
      gearActions.confirmCarriedFactsFromReady,
      gearActions.saveTanksFromReady,
      paperworkActions.saveEmergencyContactFromReady,
    ]) {
      expect(opened).toHaveBeenCalledTimes(1);
      expect(opened).toHaveBeenCalledWith(token, form);
    }
    expect(dayOfActions.saveDayOfDetailsFromReady).not.toHaveBeenCalled();
  });
});

describe("the sign step's actions", () => {
  it("offers a control for every waiver blocker it calls the reader's to fix", async () => {
    const { token } = await seatBeforeTheDive();
    const waiverCodes = ["waiver_pending", "waiver_lapsed", "guardian_signature_missing"] as const;
    for (const code of waiverCodes) {
      blockedOn([code]);
      const step = signStep(await drawn(readyPage(token)), token);
      const item = step.props.item;
      expect(item?.code).toBe(code);
      expect(item?.state).toBe("action");
      const controls = signControls(step);
      expect(ofType(controls, "form")).toHaveLength(1);
      expect(ofType(controls, SubmitButton).map((button) => button.props.children)).toEqual([
        t(code === "waiver_pending" ? "ready.signWaiver" : "ready.freshWaiverLink"),
      ]);
    }

    const signCodes = keysOf(READINESS_BLOCKERS).filter(
      (code) => READINESS_BLOCKERS[code].category === "waiver",
    );
    const offered: ReadinessBlockerCode[] = [];
    for (const code of signCodes) {
      blockedOn([code]);
      const step = signStep(await drawn(readyPage(token)), token);
      if (step.props.item?.state !== "action") continue;
      offered.push(code);
      expect(signControls(step).filter((element) => element.type !== "div")).not.toEqual([]);
    }
    expect(offered).toEqual(expect.arrayContaining([...waiverCodes]));
  });

  it("offers the course forms' door when a form is owed", async () => {
    const { token } = await seatBeforeTheDive();
    for (const code of ["course_form_unsigned", "course_form_guardian_missing"] as const) {
      blockedOn([code]);
      const step = signStep(await drawn(readyPage(token)), token);
      expect(step.props.courseFormsOwed).toBe(false);
      const links = ofType(signControls(step), Link);
      expect(links.map((link) => link.props.href)).toEqual([`/ready/${token}/forms`]);
    }
    blockedOn([]);
    const settled = signStep(await drawn(readyPage(token)), token);
    expect(signControls(settled)).toEqual([]);
  });

  it("asks what is owed whatever the boarding switch says (issue #2266)", async () => {
    const { token, bookingId } = await seatBeforeTheDive();
    for (const owed of [true, false]) {
      blockedOn([], { asksCourseForms: true });
      vi.mocked(courseForms.getCourseFormsForBooking).mockImplementationOnce(async () =>
        aCourseFormsReading(ctx.shop.id, bookingId, owed),
      );
      const step = signStep(await drawn(readyPage(token)), token);
      expect(courseForms.getCourseFormsForBooking).toHaveBeenCalledWith(
        ctx.db,
        ctx.shop.id,
        bookingId,
      );
      expect(step.props.courseFormsOwed).toBe(owed);
      const links = ofType(signControls(step), Link).map((link) => link.props.href);
      expect(links).toEqual(owed ? [`/ready/${token}/forms`] : []);
      vi.mocked(courseForms.getCourseFormsForBooking).mockClear();
    }
  });
});

describe("adding a seat from the diver's page", () => {
  it("hands the party section the action only when the booking may lead a seat", async () => {
    const { token } = await seatBeforeTheDive();
    for (const canAddSeat of [true, false]) {
      readyDataWith((data) => ({ ...data, canAddSeat }));
      const page = await drawn(readyPage(token), new Set([ThreadSections]));
      const bodies = spineSteps(page).map((step) => step.body);
      expect(elementsOf([page, bodies], AddSeat)).toHaveLength(0);
      const section = onlyDrawn(page, PartySection);
      const action = section.props.addSeatAction;
      const party = everyElement(PartySection(section.props));
      if (!canAddSeat) {
        expect(action).toBeNull();
        expect(ofType(party, AddSeat)).toHaveLength(0);
        continue;
      }
      if (!action) throw new Error("the party section was handed no add-seat action");
      const form = new FormData();
      await action(form);
      expect(bookingActions.addSeatFromReady).toHaveBeenCalledTimes(1);
      expect(bookingActions.addSeatFromReady).toHaveBeenCalledWith(token, form);
      expect(ofType(party, AddSeat).map((seat) => seat.props.action)).toEqual([action]);
    }
  });
});

describe("the native departure pass", () => {
  it("is offered under either opening only while the shop turns passes on", async () => {
    const { token } = await seatBeforeTheDive();
    for (const walletPassesEnabled of [true, false]) {
      const walletUrl = walletPassesEnabled ? `/pass/${token}` : undefined;
      readyDataWith((data) => ({ ...data, shop: { ...data.shop, walletPassesEnabled } }));
      const thread = onlyDrawn(await drawn(readyPage(token)), ReadyThreadPage);
      expect(thread.props.data.walletUrl).toBe(walletUrl);
      bookedCardWith((card) => ({ shop: { ...card.shop, walletPassesEnabled } }));
      const booked = elementOf(await readyPage(token, { booked: "1" }), ReadyBookedShell);
      expect(booked.props.card).toMatchObject({ walletUrl });
    }
  });
});
