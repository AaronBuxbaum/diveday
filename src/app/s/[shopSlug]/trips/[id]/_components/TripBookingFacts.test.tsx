// @vitest-environment jsdom

import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { diverTranslator } from "@/i18n/messages";
import type { RentableItemKind } from "@/lib/gear/rentals";
import { aShop } from "@/test/shop";
import { aCourse, aTrip } from "@/test/trip";
import { TripBookingFacts } from "./TripBookingFacts";
import type { Shop, Trip } from "./types";

const diver = diverTranslator("en-US");

afterEach(cleanup);
const RENTALS: RentableItemKind[] = ["bcd", "regulator", "wetsuit", "mask", "fins", "weights"];
const shop = aShop({
  name: "Reef Divers",
  timezone: "America/New_York",
  currency: "usd",
  packingList: ["Towel"],
  briefingMinutes: 15,
  rentalItems: RENTALS,
  rentalPricing: {
    setCents: 4500,
    perItemCents: { bcd: 1500, regulator: 1500, wetsuit: 1000, mask: 500, fins: 500, weights: 500 },
    nitroxCents: null,
  },
  addressStreet: "12 Shop Street",
  addressLocality: null,
  addressRegion: null,
  addressPostalCode: null,
  addressCountry: null,
});
const trip = aTrip({
  startsAt: new Date("2026-11-20T14:00:00Z"),
  endsAt: new Date("2026-11-20T18:00:00Z"),
  meetingPointLabel: "North dock",
  meetingPointAddress: "34 Marina Road",
  cancellationWindowHours: 24,
});
function show(s: Shop = shop, t: Trip = trip) {
  return render(<TripBookingFacts shop={s} trip={t} locale="en-US" />);
}
describe("TripBookingFacts", () => {
  it("shows packing, quoted rentals, meeting address and stated cancellation before booking", () => {
    show();
    expect(screen.getByRole("heading", { name: diver("trip.goodToKnow") })).toBeInTheDocument();
    expect(screen.getByText("Towel")).toBeInTheDocument();
    expect(screen.getByText(/Rental gear from \$5.00/)).toBeInTheDocument();
    expect(screen.getByText(/Full set \$45.00/)).toBeInTheDocument();
    expect(screen.getByText("North dock")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "34 Marina Road" })).toHaveAttribute(
      "href",
      expect.stringContaining("34%20Marina%20Road"),
    );
    expect(screen.getByText(/Free cancellation until/)).toBeInTheDocument();
    expect(screen.queryByText(/Nothing requested/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Tanks and weights/)).not.toBeInTheDocument();
    expect(screen.queryByText("12 Shop Street")).not.toBeInTheDocument();
  });
  it("states course inclusions without selling the included set again", () => {
    show(shop, { ...trip, course: aCourse({ includedRentalKinds: RENTALS }) });
    expect(screen.getByText(diver("trip.providedItems.scubaUnit"))).toBeInTheDocument();
    expect(screen.getByText("Mask")).toBeInTheDocument();
    expect(screen.queryByText(/Rental gear from/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Full set/)).not.toBeInTheDocument();
  });
  // #4896: the $5 left is the GoPro; it must not read as a hidden gear charge.
  it("calls what is left to price on a course extras, not rental gear", () => {
    const core: RentableItemKind[] = ["bcd", "regulator", "wetsuit", "mask", "fins", "weights"];
    show(
      {
        ...shop,
        rentalItems: [...core, "gopro"],
        rentalPricing: { setCents: 4500, perItemCents: { gopro: 2000 }, nitroxCents: null },
      },
      { ...trip, course: aCourse({ includedRentalKinds: core }) },
    );
    expect(screen.getByText("Optional extras from $20.00")).toBeInTheDocument();
    expect(screen.queryByText(/Rental gear from/)).not.toBeInTheDocument();
  });
  it("says nothing about rentals on a course when no extra is priced", () => {
    show(shop, { ...trip, course: aCourse({ includedRentalKinds: RENTALS }) });
    expect(screen.queryByText(/Rental gear from|Optional extras/)).not.toBeInTheDocument();
  });
  it("keeps Rental gear from on a course whose fee leaves a core kind out", () => {
    show(shop, { ...trip, course: aCourse({ includedRentalKinds: ["mask"] }) });
    expect(screen.getByText(/Rental gear from/)).toBeInTheDocument();
    expect(screen.queryByText(/Optional extras/)).not.toBeInTheDocument();
  });
  it("keeps the shop's bring list on a course as on a charter", () => {
    show(shop, { ...trip, course: aCourse({ includedRentalKinds: RENTALS }) });
    expect(screen.getByText("Towel")).toBeInTheDocument();
    cleanup();
    show();
    expect(screen.getByText("Towel")).toBeInTheDocument();
  });
  it("names included personal kit as provided before booking without selling it as a rental", () => {
    show(shop, {
      ...trip,
      course: aCourse({ includedRentalKinds: RENTALS, includedPersonalGear: ["snorkel", "boots"] }),
    });
    const provided = screen.getByText(diver("trip.packProvided")).closest("div");
    if (!provided) throw new Error("packing sections missing");
    for (const item of ["Snorkel", "Boots"]) {
      expect(within(provided).getByText(item)).toBeInTheDocument();
    }
    const bring = screen.getByText("Bring").closest("div");
    if (!bring) throw new Error("bring section missing");
    for (const item of ["Snorkel", "Boots"]) {
      expect(within(bring).queryByText(item)).not.toBeInTheDocument();
    }
    expect(screen.queryByText(/Rental gear from|Full set/)).not.toBeInTheDocument();
  });
  it("does not invent rental prices or cancellation terms the shop has not set", () => {
    show(
      { ...shop, rentalPricing: { setCents: null, perItemCents: {}, nitroxCents: null } },
      { ...trip, cancellationWindowHours: null },
    );
    expect(screen.getByText("Towel")).toBeInTheDocument();
    expect(
      screen.queryByText(/Rental gear from|Full set|Free cancellation/),
    ).not.toBeInTheDocument();
  });
  it("does not quote prices for gear outside the current catalog or an incomplete set", () => {
    show({
      ...shop,
      rentalPricing: { setCents: 4500, perItemCents: { bcd: 1500, gopro: 1 }, nitroxCents: null },
    });
    expect(screen.getByText(/Rental gear from \$15.00/)).toBeInTheDocument();
    expect(screen.queryByText(/Full set/)).not.toBeInTheDocument();
  });
});
