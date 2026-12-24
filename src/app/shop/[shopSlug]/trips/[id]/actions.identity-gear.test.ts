// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/test/fake-analytics";
import { confirmBookingIdentity, splitBookingIdentity } from "@/db/bookings/bookings";
import { getDb } from "@/db/client";
import { applyPaidRentalKindsToFit } from "@/db/gear/rental-fit";
import { signInAtFakeGate } from "@/test/fake-session";
import { redirectedTo } from "@/test/harness";
import { EMPTY_DB } from "@/test/sentinel-db";
import { confirmDiverIdentityAction, splitDiverIdentityAction } from "./roster-identity-actions";

/**
 * **A held seat's paid gear follows the answer to "who is this?"** The checkout keeps a held seat's
 * paid rental pieces on the booking, never on the matched person's fit.
 */

vi.mock("@/db/bookings/bookings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/bookings/bookings")>();
  return {
    ...actual,
    confirmBookingIdentity: vi.fn(),
    splitBookingIdentity: vi.fn(),
    // The seat is on this departure (../roster-booking.ts); this file is about
    // what happens once it is.
    getShopBookingTripId: vi.fn(async () => "33333333-3333-4333-8333-333333333333"),
  };
});
vi.mock("@/db/waivers/waiver-join-send", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/waivers/waiver-join-send")>();
  return { ...actual, sendReleasesOnceIdentityKnown: vi.fn(async () => "not_needed") };
});
vi.mock("@/db/gear/rental-fit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/gear/rental-fit")>();
  return { ...actual, applyPaidRentalKindsToFit: vi.fn(async () => true) };
});

const SHOP_SLUG = "reef-life";
const SHOP_ID = "11111111-1111-4111-8111-111111111111";
const STAFF_ID = "22222222-2222-4222-8222-222222222222";
const TRIP_ID = "33333333-3333-4333-8333-333333333333";
const BOOKING_ID = "44444444-4444-4444-8444-444444444444";

function signIn() {
  signInAtFakeGate("captain", { personId: STAFF_ID, shop: { id: SHOP_ID, slug: SHOP_SLUG } });
}

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  data.set("bookingId", BOOKING_ID);
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

afterEach(() => vi.clearAllMocks());

beforeEach(() => {
  vi.mocked(getDb).mockResolvedValue(EMPTY_DB);
});

describe("Same person, with gear paid for at checkout", () => {
  it("carries the paid pieces to the fit when the offer stays ticked", async () => {
    signIn();
    vi.mocked(confirmBookingIdentity).mockResolvedValue(true);
    await redirectedTo(() => confirmDiverIdentityAction(TRIP_ID, form({ applyPaidGear: "on" })));
    expect(applyPaidRentalKindsToFit).toHaveBeenCalledWith(expect.anything(), {
      shopId: SHOP_ID,
      bookingId: BOOKING_ID,
    });
  });

  it("leaves the standing fit alone when the staffer unticks it", async () => {
    signIn();
    vi.mocked(confirmBookingIdentity).mockResolvedValue(true);
    await redirectedTo(() => confirmDiverIdentityAction(TRIP_ID, form({})));
    expect(applyPaidRentalKindsToFit).not.toHaveBeenCalled();
  });

  it("writes nothing when the confirm was refused", async () => {
    signIn();
    vi.mocked(confirmBookingIdentity).mockResolvedValue(false);
    await redirectedTo(() => confirmDiverIdentityAction(TRIP_ID, form({ applyPaidGear: "on" })));
    expect(applyPaidRentalKindsToFit).not.toHaveBeenCalled();
  });
});

describe("Same person, with the seat's emergency contact", () => {
  it("passes the staffer's pick and lands on the ask when none was made", async () => {
    signIn();
    vi.mocked(confirmBookingIdentity).mockResolvedValue("contact_differs");
    const target = await redirectedTo(() =>
      confirmDiverIdentityAction(TRIP_ID, form({ applyPaidGear: "on" })),
    );
    expect(target).toContain("identity-contact-differs");
    expect(applyPaidRentalKindsToFit).not.toHaveBeenCalled();
  });

  it("passes only a pick it knows", async () => {
    signIn();
    vi.mocked(confirmBookingIdentity).mockResolvedValue(true);
    await redirectedTo(() =>
      confirmDiverIdentityAction(TRIP_ID, form({ heldContact: "use_held" })),
    );
    await redirectedTo(() =>
      confirmDiverIdentityAction(TRIP_ID, form({ heldContact: "anything" })),
    );
    expect(
      vi.mocked(confirmBookingIdentity).mock.calls.map(([, input]) => input.heldContact),
    ).toEqual(["use_held", undefined]);
  });
});

describe("Different person, with gear paid for at checkout", () => {
  it("gives the new diver the pieces their seat paid for", async () => {
    signIn();
    vi.mocked(splitBookingIdentity).mockResolvedValue({
      ok: true,
      personId: "55555555-5555-4555-8555-555555555555",
      tripId: TRIP_ID,
      seats: 1,
      seatIds: [BOOKING_ID],
    });
    await redirectedTo(() => splitDiverIdentityAction(TRIP_ID, form({ fullName: "Tom Marsh" })));
    expect(applyPaidRentalKindsToFit).toHaveBeenCalledWith(expect.anything(), {
      shopId: SHOP_ID,
      bookingId: BOOKING_ID,
    });
  });
});
