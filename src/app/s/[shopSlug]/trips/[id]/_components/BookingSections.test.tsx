// @vitest-environment jsdom

import { cleanup, fireEvent, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { diverTranslator } from "@/i18n/messages";
import { EMPTY_RENTAL_PRICING, type RentalPricing } from "@/lib/gear/rentals";
import { mustExist } from "@/lib/platform/must-exist";
import { renderDiver } from "@/test/intl";
import { aTrip, type TripOverrides } from "@/test/trip";
import { BookSpotSection } from "./BookSpotSection";
import { TripFullSection } from "./TripFullSection";

const diver = diverTranslator("en-US");

/**
 * The per-diver price on the booking form is a list price, so it follows `shops.currency` — Ingrid
 * booking a Cozumel dive is quoted pesos, not dollars (task 35, docs ADR 20260731-shop-currency).
 */
function trip(overrides: TripOverrides = {}) {
  return aTrip({
    id: "trip-1",
    shopId: "shop-1",
    title: "Palancar Reef Two-Tank",
    description: null,
    capacity: 8,
    booked: 2,
    plannedDives: 2,
    conditionsHold: false,
    ...overrides,
  });
}

const tripRef = { shopSlug: "reef-shop", tripId: "trip-1", embed: false };

afterEach(cleanup);

/** Every figure the card renders at or above the total's own size. */
function loudFigures() {
  return [...document.querySelectorAll(".text-lg, .text-xl, .text-2xl, .text-3xl")]
    .map((node) => node.textContent ?? "")
    .filter((text) => /\d/.test(text));
}

describe("BookSpotSection price currency (task 35)", () => {
  it("quotes the per-diver price in the shop's currency, not dollars", () => {
    renderDiver(
      <BookSpotSection
        context={{
          trip: trip(),
          tripRef,
          remaining: 6,
          payAtBooking: true,
          perDiverPriceCents: 130_000,
          currency: "mxn",
          locale: "en-US",
          timeZone: "America/New_York",
          rentalItems: [],
          rentalPricing: EMPTY_RENTAL_PRICING,
        }}
      />,
    );

    expect(screen.getByText("MX$1,300")).toBeInTheDocument();
  });

  it("does not divide a zero-decimal currency by a hundred", () => {
    // JPY stores whole yen: a ¥13,000 dive is `13000`, and a literal `/ 100`
    // would offer the seat at ¥130.
    renderDiver(
      <BookSpotSection
        context={{
          trip: trip(),
          tripRef,
          remaining: 6,
          payAtBooking: true,
          perDiverPriceCents: 13_000,
          currency: "jpy",
          locale: "en-US",
          timeZone: "America/New_York",
          rentalItems: [],
          rentalPricing: EMPTY_RENTAL_PRICING,
        }}
      />,
    );

    expect(screen.getByText("¥13,000")).toBeInTheDocument();
  });

  it("still reads as dollars for a usd shop", () => {
    renderDiver(
      <BookSpotSection
        context={{
          trip: trip(),
          tripRef,
          remaining: 6,
          payAtBooking: true,
          perDiverPriceCents: 13_000,
          currency: "usd",
          locale: "en-US",
          timeZone: "America/New_York",
          rentalItems: [],
          rentalPricing: EMPTY_RENTAL_PRICING,
        }}
      />,
    );

    expect(screen.getByText("$130")).toBeInTheDocument();
  });
});

/** ADR 20260827-the-divers-thread, decision 2. */
describe("BookSpotSection — the money says itself once", () => {
  it("renders exactly one figure at total scale when the diver pays now", () => {
    renderDiver(
      <BookSpotSection
        context={{
          trip: trip(),
          tripRef,
          remaining: 6,
          payAtBooking: true,
          perDiverPriceCents: 9_500,
          currency: "usd",
          locale: "en-US",
          timeZone: "America/New_York",
          rentalItems: [],
          rentalPricing: EMPTY_RENTAL_PRICING,
        }}
      />,
    );

    expect(loudFigures()).toEqual(["$95"]);
    expect(screen.getByText("Due now")).toBeInTheDocument();
  });

  it("renders exactly one figure at total scale when the shop is paid at the counter", () => {
    renderDiver(
      <BookSpotSection
        context={{
          trip: trip(),
          tripRef,
          remaining: 6,
          payAtBooking: false,
          perDiverPriceCents: 9_500,
          currency: "usd",
          locale: "en-US",
          timeZone: "America/New_York",
          rentalItems: [],
          rentalPricing: EMPTY_RENTAL_PRICING,
        }}
      />,
    );

    expect(loudFigures()).toEqual(["$95"]);
    expect(screen.getByText("Due at the shop")).toBeInTheDocument();
  });

  it("says no money at all on an unpriced departure", () => {
    renderDiver(
      <BookSpotSection
        context={{
          trip: trip(),
          tripRef,
          remaining: 6,
          payAtBooking: false,
          perDiverPriceCents: null,
          currency: "usd",
          locale: "en-US",
          timeZone: "America/New_York",
          rentalItems: [],
          rentalPricing: EMPTY_RENTAL_PRICING,
        }}
      />,
    );

    expect(loudFigures()).toEqual([]);
    expect(screen.queryByText(/\$/)).not.toBeInTheDocument();
  });

  it("still calls itself Grab a seat, because the party still defaults to one", () => {
    // The SPEC allows a plural heading *if and only if* the count defaults above 1.
    renderDiver(
      <BookSpotSection
        context={{
          trip: trip(),
          tripRef,
          remaining: 6,
          payAtBooking: true,
          perDiverPriceCents: 9_500,
          currency: "usd",
          locale: "en-US",
          timeZone: "America/New_York",
          rentalItems: [],
          rentalPricing: EMPTY_RENTAL_PRICING,
        }}
      />,
    );

    expect(screen.getByRole("heading", { name: "Grab a seat" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "People" })).toHaveTextContent("1 person");
  });

  it("no longer quotes the per-diver price under its own heading", () => {
    // The hero says the price once, at figure scale.
    renderDiver(
      <BookSpotSection
        context={{
          trip: trip(),
          tripRef,
          remaining: 6,
          payAtBooking: true,
          perDiverPriceCents: 9_500,
          currency: "usd",
          locale: "en-US",
          timeZone: "America/New_York",
          rentalItems: [],
          rentalPricing: EMPTY_RENTAL_PRICING,
        }}
      />,
    );

    expect(screen.queryByText(/paid securely when you book/i)).not.toBeInTheDocument();
  });
});

/** The fine print under the button, and nothing else under it. */
describe("BookSpotSection — under the button", () => {
  function renderWithTerms(payAtBooking: boolean) {
    renderDiver(
      <BookSpotSection
        context={{
          trip: trip(),
          tripRef,
          remaining: 6,
          payAtBooking,
          perDiverPriceCents: 9_500,
          currency: "usd",
          locale: "en-US",
          timeZone: "America/New_York",
          rentalItems: [],
          rentalPricing: EMPTY_RENTAL_PRICING,
          terms: <p>Free cancellation until Fri, 11:00 AM EDT</p>,
        }}
      />,
    );
  }

  it("keeps only the cancellation fine print", () => {
    renderWithTerms(true);
    expect(screen.getByText(/Free cancellation until/)).toBeInTheDocument();
    expect(screen.queryByText("Full terms")).not.toBeInTheDocument();
    expect(screen.queryByText(/No account needed/i)).not.toBeInTheDocument();
  });

  it("promises a secure page only when there is a checkout to reach", () => {
    renderWithTerms(true);
    expect(screen.getByText(/secure Stripe page/i)).toBeInTheDocument();

    cleanup();
    renderWithTerms(false);
    expect(screen.queryByText(/secure Stripe page/i)).not.toBeInTheDocument();
  });

  it("states the shop's cancellation window and nothing else it was handed", () => {
    renderWithTerms(false);
    expect(screen.getByText(/Free cancellation until/)).toBeInTheDocument();
  });
});

/**
 * The requirement note was a sunken bordered panel inside this raised card (a box inside a box),
 * then a line of the page's floating above the card, away from the party-size control it governs.
 */
describe("BookSpotSection — no box inside the box", () => {
  it("states who the trip is for as the form's first line, unboxed", () => {
    const { container } = renderDiver(
      <BookSpotSection
        context={{
          trip: trip(),
          tripRef,
          remaining: 6,
          payAtBooking: true,
          perDiverPriceCents: 9_500,
          currency: "usd",
          locale: "en-US",
          timeZone: "America/New_York",
          rentalItems: [],
          rentalPricing: EMPTY_RENTAL_PRICING,
          requirement: "This trip is for divers with Advanced Open Water or higher.",
        }}
      />,
    );

    const note = screen.getByText("This trip is for divers with Advanced Open Water or higher.");
    expect(container.querySelector("form")?.firstElementChild).toBe(note);
    expect(note.className).not.toMatch(/\b(border|bg-)/);
  });

  it("renders no requirement line when the trip asks nothing", () => {
    renderDiver(
      <BookSpotSection
        context={{
          trip: trip(),
          tripRef,
          remaining: 6,
          payAtBooking: true,
          perDiverPriceCents: 9_500,
          currency: "usd",
          locale: "en-US",
          timeZone: "America/New_York",
          rentalItems: [],
          rentalPricing: EMPTY_RENTAL_PRICING,
        }}
      />,
    );

    expect(screen.queryByText(/Who this trip is for/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/This trip is for divers with/i)).not.toBeInTheDocument();
  });

  it("wraps no party or gear step in a bordered fieldset", () => {
    const { container } = renderDiver(
      <BookSpotSection
        context={{
          trip: trip(),
          tripRef,
          remaining: 4,
          payAtBooking: true,
          perDiverPriceCents: 9_500,
          currency: "usd",
          locale: "en-US",
          timeZone: "America/New_York",
          rentalItems: ["bcd", "regulator", "wetsuit", "fins", "weights"],
          rentalPricing: pricedRentals,
        }}
      />,
    );

    for (const fieldset of container.querySelectorAll("fieldset")) {
      expect(fieldset.className).not.toMatch(/\bborder\b/);
    }
  });
});

// Diver-selectable checkout upsells (docs ADR 20260801-checkout-upsells-rental-gear).
const pricedRentals: RentalPricing = {
  setCents: 4500,
  perItemCents: { bcd: 1500, regulator: 1500, wetsuit: 1200, fins: 800, weights: 500 },
  nitroxCents: null,
};

/**
 * **The card's groups are captioned one way**: "People" and "Your details" were each spelled their
 * own way — two spellings of one thing in one card.
 */
describe("BookSpotSection — the group captions", () => {
  it("draws how many and the lead's details in one caption style", () => {
    renderDiver(
      <BookSpotSection
        context={{
          trip: trip(),
          tripRef,
          remaining: 6,
          payAtBooking: true,
          perDiverPriceCents: 9_500,
          currency: "usd",
          locale: "en-US",
          timeZone: "America/New_York",
          rentalItems: [],
          rentalPricing: EMPTY_RENTAL_PRICING,
        }}
      />,
    );
    for (const caption of ["People", "Your details"]) {
      const node = screen.getByText(caption);
      expect(node).toHaveClass("text-sm", "font-semibold");
      expect(node).not.toHaveClass("font-medium");
      expect(node).not.toHaveClass("text-muted");
    }
  });
});

describe("BookSpotSection rental gear at checkout", () => {
  it("shows a gear step per diver when the shop prices rental gear and checkout is on", () => {
    renderDiver(
      <BookSpotSection
        context={{
          trip: trip(),
          tripRef,
          remaining: 6,
          payAtBooking: true,
          perDiverPriceCents: 12_000,
          currency: "usd",
          locale: "en-US",
          timeZone: "America/New_York",
          rentalItems: ["bcd", "regulator", "wetsuit", "fins", "weights"],
          rentalPricing: pricedRentals,
        }}
      />,
    );

    expect(screen.getByText("Rental gear", { selector: "legend" })).toBeInTheDocument();
    // Nothing is added until the diver asks for gear, so the running total
    // stays out of the way rather than announcing a charge nobody chose.
    expect(screen.queryByText("Rental gear", { selector: "dt" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("Need rental gear?"));
    fireEvent.click(screen.getByLabelText(/^BCD/));
    // $120 seat + $15 BCD, resolved in one block and stated once at total
    // scale — the running "total due at checkout" line is gone with the other
    // four places this form used to say the money.
    expect(screen.getByText("Rental gear", { selector: "dt" })).toBeInTheDocument();
    expect(loudFigures()).toEqual(["$135"]);
  });

  const gearContext = {
    trip: trip(),
    tripRef,
    remaining: 6,
    payAtBooking: true,
    perDiverPriceCents: 12_000,
    currency: "usd" as const,
    locale: "en-US",
    timeZone: "America/New_York",
    rentalItems: ["bcd", "regulator", "wetsuit", "fins", "weights"],
    rentalPricing: pricedRentals,
  };

  it("counts a known diver's last gear in the total before anything is touched", () => {
    renderDiver(
      <BookSpotSection
        context={{
          ...gearContext,
          knownDiver: {
            name: "Ana",
            lines: [],
            blankHref: "/s/reef-shop/trips/trip-1",
            handoff: "handoff",
            lead: { fullName: "Ana Reyes", email: null, phone: null },
            lastGear: { nitrox: false, rentedKinds: ["bcd"] },
          },
        }}
      />,
    );
    expect(screen.getByLabelText(/^BCD/)).toBeChecked();
    expect(loudFigures()).toEqual(["$135"]);
  });

  it("offers a link to a typed lead email, unless the diver is known or the form is framed", () => {
    const offers = vi.fn();
    const typeEmail = (context: Partial<ComponentProps<typeof BookSpotSection>["context"]>) => {
      renderDiver(
        <BookSpotSection context={{ ...gearContext, offerHandoff: offers, ...context }} />,
      );
      const email = screen.getByLabelText(/^Email/);
      fireEvent.change(email, { target: { value: "ana@example.com" } });
      fireEvent.blur(email);
      cleanup();
    };
    typeEmail({});
    expect(offers.mock.calls).toEqual([["ana@example.com"]]);
    typeEmail({ tripRef: { ...tripRef, embed: true } });
    typeEmail({
      knownDiver: {
        name: "Ana",
        lines: [],
        blankHref: "/s/reef-shop/trips/trip-1",
        handoff: "handoff",
        lead: { fullName: "Ana Reyes", email: null, phone: null },
      },
    });
    expect(offers).toHaveBeenCalledOnce();
  });

  it("charges nothing for the gear of a diver who left the party, and does not bring it back", () => {
    renderDiver(<BookSpotSection context={{ ...gearContext, requestedPartySize: 2 }} />);
    fireEvent.click(mustExist(screen.getAllByLabelText("Need rental gear?")[1], "a gear question"));
    fireEvent.click(screen.getByLabelText(/^BCD/));
    expect(loudFigures()).toEqual(["$255"]);

    fireEvent.click(screen.getByRole("button", { name: /fewer/i }));
    expect(loudFigures()).toEqual(["$120"]);
    fireEvent.click(screen.getByRole("button", { name: /more/i }));
    expect(loudFigures()).toEqual(["$240"]);
  });

  it("drops the gear when the group is held instead", () => {
    renderDiver(<BookSpotSection context={{ ...gearContext, requestedPartySize: 2 }} />);
    fireEvent.click(mustExist(screen.getAllByLabelText("Need rental gear?")[0], "a gear question"));
    fireEvent.click(screen.getByLabelText(/^BCD/));

    const hold = screen.getByRole("checkbox", { name: /hold/i });
    fireEvent.click(hold);
    expect(screen.queryByLabelText("Need rental gear?")).not.toBeInTheDocument();
    fireEvent.click(hold);
    expect(loudFigures()).toEqual(["$240"]);
  });

  it("shows no gear step when the shop hasn't priced any rental gear online", () => {
    renderDiver(
      <BookSpotSection
        context={{
          trip: trip(),
          tripRef,
          remaining: 6,
          payAtBooking: true,
          perDiverPriceCents: 12_000,
          currency: "usd",
          locale: "en-US",
          timeZone: "America/New_York",
          rentalItems: ["bcd", "regulator", "wetsuit", "fins", "weights"],
          rentalPricing: EMPTY_RENTAL_PRICING,
        }}
      />,
    );

    expect(screen.queryByText("Rental gear", { selector: "legend" })).not.toBeInTheDocument();
  });

  it("shows no gear step when checkout itself is off, even with rental pricing configured", () => {
    renderDiver(
      <BookSpotSection
        context={{
          trip: trip(),
          tripRef,
          remaining: 6,
          payAtBooking: false,
          perDiverPriceCents: null,
          currency: "usd",
          locale: "en-US",
          timeZone: "America/New_York",
          rentalItems: ["bcd", "regulator", "wetsuit", "fins", "weights"],
          rentalPricing: pricedRentals,
        }}
      />,
    );

    expect(screen.queryByText("Rental gear", { selector: "legend" })).not.toBeInTheDocument();
  });
});

describe("BookSpotSection tax disclosure", () => {
  it("says tax is added at checkout when the shop has Stripe Tax on", () => {
    renderDiver(
      <BookSpotSection
        context={{
          trip: trip(),
          tripRef,
          remaining: 6,
          payAtBooking: true,
          perDiverPriceCents: 19_500,
          currency: "usd",
          locale: "en-US",
          timeZone: "America/New_York",
          rentalItems: [],
          rentalPricing: EMPTY_RENTAL_PRICING,
          passThroughFee: { name: "Marine park fee", amountCents: 2_500 },
          taxLine: "checkout",
        }}
      />,
    );

    expect(screen.getByText("Tax")).toBeInTheDocument();
    expect(screen.getByText(diver("booking.money.taxAtCheckout"))).toBeInTheDocument();
  });

  it("says nothing about tax when the shop handles it outside DiveDay", () => {
    renderDiver(
      <BookSpotSection
        context={{
          trip: trip(),
          tripRef,
          remaining: 6,
          payAtBooking: true,
          perDiverPriceCents: 19_500,
          currency: "usd",
          locale: "en-US",
          timeZone: "America/New_York",
          rentalItems: [],
          rentalPricing: EMPTY_RENTAL_PRICING,
          passThroughFee: { name: "Marine park fee", amountCents: 2_500 },
        }}
      />,
    );

    expect(screen.queryByText("Tax")).not.toBeInTheDocument();
  });
});

/**
 * **A full boat stops being the end of the conversation**. The restraint is the half worth guarding
 * hardest: this surface already links to the whole schedule, so a list of vaguely-similar
 * departures would be that page with extra steps.
 */
describe("TripFullSection — the shop's own better answer", () => {
  const alternative = {
    tripId: "trip-2",
    title: "Palancar Reef Two-Tank",
    href: "/s/reef-shop/trips/trip-2",
    when: "Thu, Aug 7",
    reason: "same_site" as const,
  };

  function renderFull(alternatives?: React.ComponentProps<typeof TripFullSection>["alternatives"]) {
    return renderDiver(
      <TripFullSection
        shopSlug="reef-shop"
        trip={trip({ booked: 8 })}
        tripRef={tripRef}
        alternatives={alternatives}
      />,
    );
  }

  it("names each alternative, with the reason it is one", () => {
    renderFull([alternative]);
    const link = screen.getByRole("link", { name: "Palancar Reef Two-Tank" });
    expect(link).toHaveAttribute("href", "/s/reef-shop/trips/trip-2");
    // Why, not just what: an unexplained list of other boats tells a diver
    // nothing they could not get from the schedule link above it.
    expect(screen.getByText("Same site, Thu, Aug 7")).toBeInTheDocument();
  });

  it("says which are the same course, and which merely the same place", () => {
    renderFull([{ ...alternative, reason: "same_course" }]);
    expect(screen.getByText("Same course, Thu, Aug 7")).toBeInTheDocument();
    expect(screen.queryByText(/Same site/)).toBeNull();
  });

  // The header's run line names the run's next date whatever its seats; this
  // one is the next with room, and says so (dive-domain review r4-4, F2).
  it("names the run's next date with room as that, on a full repeating boat (fourth review, item 31)", () => {
    renderFull([{ ...alternative, reason: "same_run" }]);
    expect(screen.getByText("Next date with room, Thu, Aug 7")).toBeInTheDocument();
  });

  // Two joiners from one couple, each "party of 2", read as four seats of demand.
  it("says one joiner is enough for the whole party", () => {
    renderFull();
    expect(screen.getByText(diver("booking.waitlistPartyHint"))).toBeInTheDocument();
  });

  it("lets a party wait together, asking only the lead's details (fourth review, item 34)", () => {
    renderFull();
    // Up to the boat's eight seats, not the none that are left.
    const size = screen.getByRole("combobox", { name: "People" });
    expect(size.querySelectorAll("option")).toHaveLength(8);
    fireEvent.change(size, { target: { value: "2" } });
    expect(size).toHaveValue("2");
    expect(size).toHaveAttribute("name", "partySize");
    expect(screen.getAllByRole("textbox", { name: /name/i })).toHaveLength(1);
    expect(screen.queryByText("Diver 2")).toBeNull();
  });

  it("states who the trip is for inside the wait-list form (UX audit #25)", () => {
    const { container } = renderDiver(
      <TripFullSection
        shopSlug="reef-shop"
        trip={trip({ booked: 8 })}
        tripRef={tripRef}
        requirement="This trip is for divers with Advanced Open Water or higher."
      />,
    );
    const note = screen.getByText("This trip is for divers with Advanced Open Water or higher.");
    expect(container.querySelector("form")?.contains(note)).toBe(true);
  });

  it("renders no list at all when nothing is similar, and still offers the wait list", () => {
    // The ordinary case.
    renderFull([]);
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.getAllByText("Join the wait list").length).toBeGreaterThan(0);
  });
});

/**
 * The demo's checkout is Stripe test mode (ADR 20261009-demo-test-mode-payments): the same form and
 * the same hand-off, and the line under the button says which card to use and that nothing is
 * charged, in place of the usual one.
 */
describe("BookSpotSection on the demo's test-mode checkout", () => {
  function renderPay(payAtBooking: true | "test-mode") {
    renderDiver(
      <BookSpotSection
        context={{
          trip: trip(),
          tripRef,
          remaining: 6,
          payAtBooking,
          perDiverPriceCents: 13_000,
          currency: "usd",
          locale: "en-US",
          timeZone: "America/New_York",
          rentalItems: [],
          rentalPricing: EMPTY_RENTAL_PRICING,
        }}
      />,
    );
  }

  it("names the test card and says nothing is charged", () => {
    renderPay("test-mode");
    expect(screen.getByText(/Pay with the card 4242 4242 4242 4242/)).toBeInTheDocument();
    expect(screen.getByText(/Nothing is charged\./)).toBeInTheDocument();
    expect(screen.queryByText(diver("booking.stripeHint"))).toBeNull();
  });

  it("says nothing about test mode on a shop's own checkout", () => {
    renderPay(true);
    expect(screen.getByText(diver("booking.stripeHint"))).toBeInTheDocument();
    expect(screen.queryByText(/4242/)).toBeNull();
  });
});

/** The wait list is a Features switch: off, a full boat offers no list to join. */
describe("TripFullSection with the wait list off", () => {
  it("draws no join form, and still points at another trip", () => {
    renderDiver(
      <TripFullSection
        shopSlug="reef-shop"
        trip={trip({ booked: 8 })}
        tripRef={tripRef}
        offerWaitlist={false}
      />,
    );
    expect(screen.queryByRole("button", { name: "Join the wait list" })).toBeNull();
    expect(
      screen.getByRole("link", { name: diver("booking.findAnotherTrip") }),
    ).toBeInTheDocument();
  });

  it("draws the join form while on", () => {
    renderDiver(
      <TripFullSection shopSlug="reef-shop" trip={trip({ booked: 8 })} tripRef={tripRef} />,
    );
    expect(screen.getByRole("button", { name: "Join the wait list" })).toBeInTheDocument();
  });

  /**
   * The panel opens on its heading, then the alternatives, then a
   * wait list of name and email. No "the reef isn't going anywhere", no phone and texting consent,
   * no certification question, and no last-minute list link.
   */
  it("asks a name and an email and nothing else a seat would ask", () => {
    renderDiver(
      <TripFullSection shopSlug="reef-shop" trip={trip({ booked: 8 })} tripRef={tripRef} />,
    );
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(
      diver("booking.fullHeading"),
    );
    expect(screen.queryByText(/isn’t going anywhere/)).toBeNull();
    expect(screen.getByRole("textbox", { name: "Name" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Email" })).toBeInTheDocument();
    expect(document.querySelector('input[name="phone"]')).toBeNull();
    expect(screen.queryByText(/you agree to texts/i)).toBeNull();
    expect(document.querySelector('select[name="certificationLevel"]')).toBeNull();
    expect(screen.queryByRole("link", { name: /last-minute list/i })).toBeNull();
    expect(screen.queryByRole("link", { name: diver("booking.findAnotherTrip") })).toBeNull();
  });
});

describe("course enrollment wording", () => {
  it.each([false, true] as const)(
    "names enrollment when payment at booking is %s",
    (payAtBooking) => {
      renderDiver(
        <BookSpotSection
          context={{
            trip: {
              ...trip(),
              course: {
                minimumAge: 10,
                nitroxCompatible: false,
                includedRentalKinds: [],
              },
            },
            tripRef,
            remaining: 6,
            payAtBooking,
            perDiverPriceCents: 45000,
            currency: "usd",
            locale: "en-US",
            timeZone: "America/New_York",
            rentalItems: [],
            rentalPricing: EMPTY_RENTAL_PRICING,
          }}
        />,
      );
      expect(screen.getByRole("heading", { name: diver("booking.courseHeading") })).toBeVisible();
      expect(
        screen.getByRole("button", {
          name: payAtBooking ? diver("booking.enrollAndPay") : "Enroll",
        }),
      ).toBeVisible();
    },
  );
});

describe("the booking decision beside its button", () => {
  it("updates the summary and submit label with the stepper without charging now", () => {
    renderDiver(
      <BookSpotSection
        context={{
          trip: trip(),
          tripRef,
          remaining: 6,
          payAtBooking: false,
          perDiverPriceCents: 9500,
          currency: "usd",
          locale: "en-US",
          timeZone: "America/New_York",
          balanceDueAt: new Date("2026-11-18T16:30:00Z"),
          rentalItems: [],
          rentalPricing: EMPTY_RENTAL_PRICING,
        }}
      />,
    );
    expect(
      screen.getByRole("status", { name: diver("booking.money.summaryLabel") }),
    ).toHaveTextContent("1 person");
    fireEvent.click(screen.getByRole("button", { name: diver("party.morePeople") }));
    expect(
      screen.getByRole("status", { name: diver("booking.money.summaryLabel") }),
    ).toHaveTextContent("2 people");
    expect(
      screen.getByRole("status", { name: diver("booking.money.summaryLabel") }),
    ).toHaveTextContent("$190 due at the shop");
    expect(screen.getByRole("button", { name: "Book 2 seats" })).toBeInTheDocument();
    expect(screen.getByText(diver("booking.payLater"))).toBeInTheDocument();
  });
});

it("explains a party that cannot fit instead of silently promising its requested seats", () => {
  renderDiver(
    <BookSpotSection
      context={{
        trip: trip(),
        tripRef,
        remaining: 2,
        requestedPartySize: 4,
        payAtBooking: false,
        perDiverPriceCents: 10_000,
        currency: "usd",
        locale: "en-US",
        timeZone: "America/New_York",
        rentalItems: [],
        rentalPricing: EMPTY_RENTAL_PRICING,
      }}
    />,
  );
  expect(screen.getByText("Your party has 4 people; 2 seats are available.")).toBeInTheDocument();
  expect(screen.getByRole("group", { name: "People" })).toContainElement(
    screen.getByRole("button", { name: diver("party.morePeople") }),
  );
  expect(screen.getByRole("button", { name: diver("party.morePeople") })).toBeDisabled();
  expect(screen.getByRole("textbox", { name: "Diver 2 name" })).toBeInTheDocument();
});

it("keeps a full boat’s party preference in its waitlist picker without offering a seat", () => {
  renderDiver(
    <TripFullSection
      shopSlug="reef-shop"
      trip={trip({ capacity: 6, booked: 6 })}
      tripRef={tripRef}
      requestedPartySize={4}
    />,
  );
  expect(screen.getByRole("radio", { name: "4 people" })).toBeChecked();
  expect(document.querySelector('input[name="partySize"]:checked')).toHaveAttribute("value", "4");
});

it("states the existing waitlist limit when the requested party is too large", () => {
  renderDiver(
    <TripFullSection
      shopSlug="reef-shop"
      trip={trip({ capacity: 2, booked: 2 })}
      tripRef={tripRef}
      requestedPartySize={4}
    />,
  );
  expect(
    screen.getByText("Your party has 4 people; this wait list accepts up to 2."),
  ).toBeInTheDocument();
  expect(screen.getByRole("radio", { name: "2 people" })).toBeChecked();
});
