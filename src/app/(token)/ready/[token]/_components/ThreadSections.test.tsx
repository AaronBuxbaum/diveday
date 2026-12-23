// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LiveReadyPage } from "@/features/boarding/ready-page";
import { diverTranslator } from "@/i18n/messages";
import { aDiveSite, aTripDive } from "@/test/dive-briefing";
import { record, text } from "@/test/narrow";
import {
  aHeldReadyPage,
  aLiveReadyPage,
  aPartySeatClaim,
  type LiveReadyPageOverrides,
} from "@/test/ready-page";
import { aShop } from "@/test/shop";
import { aTrip } from "@/test/trip";
import { aTripRequirement } from "@/test/trip-requirement";
import { type ReadyThreadSectionsContext, ThreadSections } from "./ThreadSections";

type Seen = Record<string, unknown> | null;
const seen = vi.hoisted((): { arrival: Seen; packing: Seen; party: Seen; sheet: Seen } => ({
  arrival: null,
  packing: null,
  party: null,
  sheet: null,
}));

vi.mock("../booking-actions", () => ({
  payFromReady: async () => {},
  cancelMyBookingAction: async () => {},
  addSeatFromReady: async () => {},
  payForPartySeatFromReady: async () => {},
  askToMoveAction: async () => {},
}));
vi.mock("./RunningLate", () => ({ RunningLate: () => <p>late</p> }));
vi.mock("@/app/s/[shopSlug]/trips/[id]/_components/FirstBoatAfterwards", () => ({
  FirstBoatAfterwards: () => <p>first boat</p>,
}));
vi.mock("./CourseMaterials", () => ({ CourseMaterials: () => <p>materials</p> }));
vi.mock("@/components/TripArrivalCard", () => ({
  TripArrivalCard: (props: Record<string, unknown>) => {
    seen.arrival = props;
    return <p>arrival</p>;
  },
}));
vi.mock("@/app/s/[shopSlug]/trips/[id]/_components/TripCrewLine", () => ({
  TripCrewLine: () => <p>crew</p>,
}));
vi.mock("@/components/TripChangeLedger", () => ({ TripChangeLedger: () => <p>ledger</p> }));
vi.mock("./PartyClaimPanel", () => ({
  PartyClaimPanel: (props: Record<string, unknown>) => {
    seen.party = props;
    return <p>party</p>;
  },
}));
vi.mock("@/app/s/[shopSlug]/trips/[id]/_components/PackingSection", () => ({
  PackingSection: (props: Record<string, unknown>) => {
    seen.packing = props;
    return <p>packing</p>;
  },
  PackingLists: () => null,
}));
// The day sheet is drawn under the screen for the printer; it
// has its own tests, so here it only says it was asked for, and with what.
vi.mock("./ReadyDaySheet", () => ({
  ReadyDaySheet: (props: Record<string, unknown>) => {
    seen.sheet = props;
    return null;
  },
}));

const t = diverTranslator("en-US");

afterEach(() => {
  cleanup();
  seen.arrival = null;
  seen.packing = null;
  seen.party = null;
  seen.sheet = null;
});

const FULL_SHOP = aShop({
  name: "Blue Mantis Divers",
  slug: "blue-mantis",
  timezone: "America/New_York",
  contactPhone: null,
  contactEmail: null,
  addressStreet: "1 Dock St",
  addressLocality: "Key Largo",
  addressRegion: "FL",
  addressPostalCode: "33037",
  addressCountry: "US",
});

const CHARGED = aTripRequirement({ requiresPayment: true });
const AIR_ONLY_COURSE = {
  nitroxCompatible: false,
  includedRentalKinds: [],
  includedPersonalGear: [],
  scheduleDays: [],
};

const PAGE = {
  detail: {
    trip: { title: "Two-Tank Reef" },
    shop: { name: "Blue Mantis Divers", timezone: "America/New_York" },
  },
  shop: { dockCallMinutes: 30, rentalItems: ["nitrox"] },
  canCancelBooking: true,
  meetingDayCount: 1,
};

function page(over: LiveReadyPageOverrides = {}): LiveReadyPage {
  return aLiveReadyPage({ ...PAGE, ...over });
}

function context(over: Partial<ReadyThreadSectionsContext> = {}): ReadyThreadSectionsContext {
  return {
    token: "tok",
    data: page(),
    locale: "en-US",
    t,
    fullShop: FULL_SHOP,
    fullTrip: aTrip({ id: "trip-1" }),
    tripDives: [
      {
        diveSite: aDiveSite({ name: "Molasses", expectedBottomTimeMinutes: 45 }),
        dive: aTripDive({ travelMinutes: 20 }),
      },
      { diveSite: null, dive: aTripDive({ id: "dive-2", diveNumber: 2, travelMinutes: 15 }) },
    ],
    changeEvents: [],
    publicCrew: [],
    partySeatClaims: [],
    partyAllSet: false,
    flySafePlan: null,
    ...over,
  };
}

describe("ThreadSections", () => {
  it("offers the first boat afterwards under the running-late line, once the trip is read", () => {
    render(<ThreadSections context={context()} />);
    expect(screen.getByText("first boat")).toBeTruthy();
  });

  it("opens payment for an active held seat without a normal payment checklist step", () => {
    const data = page({ groupHoldUntil: new Date("2026-11-11T12:00:00Z"), canPay: true });
    render(<ThreadSections context={context({ data })} />);
    expect(screen.getByRole("button", { name: t("ready.payForTrip") })).toBeTruthy();
  });

  it("adds no hold-payment door to expired, unpaid-unavailable, or identity-held seats", () => {
    const groupHoldUntil = new Date("2026-11-11T12:00:00Z");
    for (const data of [
      page({ groupHoldUntil: null, canPay: true }),
      page({ groupHoldUntil, canPay: false }),
      page({ groupHoldUntil, canPay: true, detail: { requirement: CHARGED } }),
      aHeldReadyPage({ ...PAGE, groupHoldUntil }),
    ]) {
      render(<ThreadSections context={context({ data })} />);
      expect(screen.queryByRole("button", { name: t("ready.payForTrip") })).toBeNull();
      cleanup();
    }
  });

  it("prints the day sheet, never the screen, and hands it no bearer token", () => {
    render(<ThreadSections context={context()} />);
    expect(seen.sheet).not.toBeNull();
    expect(Object.keys(seen.sheet ?? {})).not.toContain("token");
    expect(Object.values(seen.sheet ?? {})).not.toContain("tok");
    expect(seen.sheet?.sites).toEqual(seen.arrival?.sites);
  });

  it("runs where to go, the crew, the ledger, the packing list, then the cancel door", () => {
    const { container } = render(<ThreadSections context={context()} />);
    const text = container.textContent ?? "";
    const order = ["late", "arrival", "crew", "ledger", "materials", "packing"].map((word) =>
      text.indexOf(word),
    );
    expect(order.every((at) => at > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(screen.getByRole("button", { name: t("ready.cancelSpot") })).toBeTruthy();
  });

  // Issue #2795: a course session's own afternoon, under the packing list.
  it("lays out a course session's afternoon under the packing list, and nothing on a charter", () => {
    const { container } = render(
      <ThreadSections
        context={context({
          fullShop: { ...FULL_SHOP, depthUnit: "meters" },
          fullTrip: aTrip({
            id: "trip-1",
            course: {
              includedRentalKinds: ["bcd", "regulator", "weights"],
              scheduleDays: [{ title: "Your afternoon", items: ["Confined water skills"] }],
            },
          }),
        })}
      />,
    );
    const text = container.textContent ?? "";
    expect(screen.getByRole("region", { name: "Your afternoon" })).toBeTruthy();
    expect(text.indexOf("packing")).toBeLessThan(text.indexOf("Confined water skills"));
    cleanup();
    render(<ThreadSections context={context()} />);
    expect(screen.queryByTestId("ready-session-day")).toBeNull();
  });

  it("names the planned sites in order, and leaves the dock call to the masthead (ideas item 23)", () => {
    render(<ThreadSections context={context()} />);
    expect(seen.arrival?.sites).toEqual(["Molasses"]);
    expect(seen.arrival).not.toHaveProperty("dockCallMinutes");
    expect(seen.arrival?.downloadHref).toContain("?booking=tok");
    expect(seen.packing?.siteBottomTimes).toEqual([45, undefined]);
    expect(seen.packing?.legTravelTimes).toEqual([20, 15]);
  });

  it("says when to fly home as a plan, and nothing when there is no plan (ideas item 18)", () => {
    render(<ThreadSections context={context()} />);
    expect(screen.queryByTestId("ready-fly-safe-plan")).toBeNull();
    cleanup();
    render(
      <ThreadSections
        context={context({
          flySafePlan: {
            from: new Date("2026-10-16T08:30:00.000Z"),
            reason: "dives_planned",
            hours: 24,
          },
        })}
      />,
    );
    expect(screen.getByTestId("ready-fly-safe-plan").textContent).toMatch(
      /^Flying home soon\? Blue Mantis Divers asks you to plan your flight no earlier than Fri, Oct\s16, 4:30\sAM\sEDT: we plan more than one dive, so 24 hours after we’re due back, plus an hour in case we run late, following DAN’s guidance, and longer if you make decompression stops\.$/,
    );
  });

  it("names hours and no clock time on a seat whose diver is not confirmed", () => {
    const data = aHeldReadyPage(PAGE);
    render(<ThreadSections context={context({ data, flySafePlan: { hours: 24 } })} />);
    expect(screen.getByTestId("ready-fly-safe-plan").textContent).toBe(
      "Plan to fly no earlier than 24 hours after your last dive, and longer if you make decompression stops.",
    );
  });

  // Loop 5, row 9: a planning aid once a verified card backs the request,
  // never a fill authorization, and nothing at all otherwise.
  it("says the nitrox depths to plan with only behind a verified card on a nitrox seat", () => {
    const asked = { wantsNitrox: true, diver: { nitroxCardVerified: true } };
    // No request, no card, or a seat the shop cannot fill: nothing at all.
    for (const data of [
      page({ ...asked, wantsNitrox: false }),
      page({ ...asked, diver: { nitroxCardVerified: false } }),
      page({ ...asked, trip: { course: AIR_ONLY_COURSE } }),
      // A snorkeler's seat is never filled, whatever their card says.
      page({ ...asked, participantType: "snorkeler" }),
      aHeldReadyPage(PAGE),
    ]) {
      render(<ThreadSections context={context({ data })} />);
      expect(screen.queryByTestId("ready-nitrox-plan")).toBeNull();
      cleanup();
    }
    render(<ThreadSections context={context({ data: page(asked) })} />);
    const plan = screen.getByTestId("ready-nitrox-plan");
    expect(plan.textContent).toContain("32%: stay above 33\u00a0m / 110\u00a0ft");
    // #3916: a verified card may cover EAN32 only, so 36% is never named.
    expect(plan.textContent).not.toContain("36%");
    expect(plan.textContent).toContain(t("ready.nitroxPlan.notAFill"));
  });

  // Dive-domain review, row 9, F1 and F2: the figure is the gas's oxygen
  // limit, never the diver's depth, and a richer fill is shallower.
  it("calls the figure the mix's oxygen limit, says training and the plan still apply, and that richer is shallower", () => {
    const data = page({ wantsNitrox: true, diver: { nitroxCardVerified: true } });
    render(<ThreadSections context={context({ data })} />);
    const text = screen.getByTestId("ready-nitrox-plan").textContent ?? "";
    expect(text).not.toMatch(/depth limit/i);
    expect(text).toContain("oxygen limit (MOD)");
    expect(text).toContain(t("ready.nitroxPlan.stillApply"));
    expect(text).toContain(t("ready.nitroxPlan.richerIsShallower"));
  });

  it("shows the party panel only to a party lead, with its all-set close", () => {
    render(<ThreadSections context={context()} />);
    expect(screen.queryByText("party")).toBeNull();
    cleanup();
    render(
      <ThreadSections
        context={context({
          partySeatClaims: [
            aPartySeatClaim({
              bookingId: "b2",
              seatName: "Sam",
              claimed: true,
              waiverSigned: true,
              claim: { token: "claim-token", expiresAt: new Date("2026-11-20T12:00:00Z") },
            }),
          ],
          partyAllSet: true,
        })}
      />,
    );
    expect(screen.getByText("party")).toBeTruthy();
    expect(screen.getByText(t("thread.partyAllSet"))).toBeTruthy();
    const seats = seen.party?.seats;
    if (!Array.isArray(seats)) throw new Error("the party section was handed no seats");
    expect(text(record(seats[0]).claimUrl)).toContain("claim-token");
  });

  it("lists which party seats go with the lead and which stay, inside the confirm (batch 6 item 10)", async () => {
    const { fireEvent } = await import("@testing-library/react");
    render(
      <ThreadSections
        context={context({
          partySeatClaims: [
            aPartySeatClaim({
              bookingId: "b2",
              seatName: "Milo",
              claimed: false,
              cancelsWithLead: true,
            }),
            aPartySeatClaim({
              bookingId: "b3",
              seatName: "Pia",
              claimed: true,
              cancelsWithLead: false,
            }),
          ],
        })}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: t("ready.cancelSpot") }));
    const plan = screen.getByTestId("party-cancel-plan");
    expect(plan.textContent).toContain(t("ready.cancelPartyGoes", { names: "Milo" }));
    expect(plan.textContent).toContain(t("ready.cancelPartyStays", { count: 1, names: "Pia" }));
    expect(screen.getByText(t("ready.cancelConfirmParty", { trip: "Two-Tank Reef" }))).toBeTruthy();
  });

  it("offers no cancel door the booking would refuse, and nothing without the trip on record", () => {
    const closed = context({
      data: page({ canCancelBooking: false }),
      fullShop: undefined,
      fullTrip: null,
    });
    render(<ThreadSections context={closed} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText("arrival")).toBeNull();
    expect(screen.queryByText("packing")).toBeNull();
  });

  /** H-20261014-ask-to-move: past the free window, the ask comes before the forfeit. */
  it("offers Ask to move above the cancel once a cancel would forfeit, with the shop's phone", () => {
    const past = context({
      data: page({ moveAsk: "open", cancelPreview: "forfeit" }),
      fullShop: aShop({ name: "Blue Mantis Divers", contactPhone: "+1 305-555-0100" }),
    });
    const { container } = render(<ThreadSections context={past} />);
    expect(
      screen.getByText(
        "Can’t make this date? Ask Blue Mantis Divers to move you to another one, or call +1 305-555-0100.",
      ),
    ).toBeTruthy();
    const ask = screen.getByRole("button", { name: "Ask to move" });
    const cancel = screen.getByRole("button", { name: t("ready.cancelSpot") });
    expect(ask.compareDocumentPosition(cancel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.querySelector('input[name="note"]')).toBeTruthy();
  });

  it("says the ask was sent instead of offering it twice, and shows nothing before the window closes", () => {
    const asked = context({
      data: page({
        moveAsk: { note: "Any Saturday", sentAt: new Date("2026-07-21T13:30:00Z") },
      }),
    });
    render(<ThreadSections context={asked} />);
    expect(screen.getByText(t("ready.moveAsk.asked", { shop: "Blue Mantis Divers" }))).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Ask to move" })).toBeNull();
    cleanup();
    const early = context({ data: page({ moveAsk: null }) });
    render(<ThreadSections context={early} />);
    expect(screen.queryByRole("button", { name: "Ask to move" })).toBeNull();
  });
});
