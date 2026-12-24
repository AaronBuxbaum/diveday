// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import type { SalvageOffer } from "@/lib/boarding/no-show";
import type { SimilarDeparture } from "@/lib/bookings/similar-departures";
import { NoShowConfirm, NoShowSalvage } from "./NoShowScript";
import { SailedRebookLine } from "./SailedRebookLine";
import "@/test/client-navigation";

// The script's confirm posts through `RowActionForm`, which refreshes the row in place on a
// successful send — so this render needs a stand-in for the router context it has none of.

afterEach(() => {
  cleanup();
});

const t = staffTranslator("en-US");

const departure: SimilarDeparture = {
  tripId: "trip-2",
  title: "Two-Tank Reef",
  startsAt: new Date("2026-09-12T14:00:00.000Z"),
  reason: "same_site",
};

function confirmProps() {
  return {
    action: vi.fn(),
    bookingId: "booking-1",
    personName: "Nadia Petrov",
    claim: "frees_seat",
    t,
  } as const;
}

function renderSalvage(
  offer: SalvageOffer,
  { turnedAway = false, moveClosed = false, sends = true } = {},
) {
  cleanup();
  return render(
    <NoShowSalvage
      offer={offer}
      seat={{
        shopSlug: "blue-mantis",
        tripId: "trip-1",
        diver: { id: "person-1", name: "Nadia Petrov", bookingId: "booking-1" },
        turnedAway,
        moveClosed,
      }}
      formatWhen={() => "Sat 8:00 AM"}
      offerAction={sends ? vi.fn() : undefined}
      t={t}
    />,
  ).container;
}

function doors(container: HTMLElement) {
  return [...container.querySelectorAll("a")].map((link) => ({
    href: link.getAttribute("href"),
    label: link.textContent,
  }));
}

const EVERY_OFFER: SalvageOffer[] = [
  { kind: "waitlist", count: 1 },
  { kind: "rebook", departures: [departure] },
  { kind: "none" },
];

describe("NoShowConfirm", () => {
  /**
   * One row's confirm must not read like every other row's: three families can
   * be at the counter at once, and "Mark not here" repeated nine times is nine
   * identical accessible names over nine different people.
   */
  it("names the diver on the confirm", () => {
    render(<NoShowConfirm {...confirmProps()} />);
    expect(screen.getByRole("button", { name: "Mark Nadia Petrov as not here" })).toBeTruthy();
  });

  it("carries the booking the tap is about", () => {
    const { container } = render(<NoShowConfirm {...confirmProps()} />);
    expect(container.querySelector('input[name="bookingId"]')?.getAttribute("value")).toBe(
      "booking-1",
    );
  });

  it("says something different once the boat is gone", () => {
    const { container, rerender } = render(<NoShowConfirm {...confirmProps()} />);
    expect(container).toHaveTextContent(t("checkIn.noShow.consequence"));
    rerender(<NoShowConfirm {...confirmProps()} claim="did_not_dive" />);
    expect(container).toHaveTextContent(t("checkIn.noShow.sailedConsequence"));
  });

  /** Every sheet of the opened guest ends on its confirm and "Never mind" (Move, Cancel). */
  it("draws its dismiss beside the confirm", () => {
    render(
      <NoShowConfirm {...confirmProps()} dismiss={<button type="button">Never mind</button>} />,
    );
    const confirm = screen.getByRole("button", { name: "Mark Nadia Petrov as not here" });
    expect(confirm.parentElement).toContainElement(
      screen.getByRole("button", { name: "Never mind" }),
    );
  });
});

describe("NoShowSalvage", () => {
  it("sends a waiting diver's seat to the shipped invite on the guest list", () => {
    const container = renderSalvage({ kind: "waitlist", count: 2 });
    expect(screen.getByText("2 divers are waiting for this seat")).toBeTruthy();
    expect(doors(container)[0]).toEqual({
      href: "/shop/blue-mantis/trips/trip-1?phase=filling#who-wants-in",
      label: "See who wants in",
    });
    expect(container.querySelectorAll("button")).toHaveLength(0);
  });

  it("offers the named diver another day when nobody is waiting", () => {
    const container = renderSalvage({
      kind: "rebook",
      departures: [departure, { ...departure, tripId: "trip-3", title: "Wreck" }],
    });
    expect(screen.getByText("Nobody is waiting. Offer Nadia Petrov another day.")).toBeTruthy();
    expect(doors(container).slice(0, 2)).toEqual([
      {
        href: "/shop/blue-mantis/trips/trip-2?add=1&person=person-1",
        label: "Add them to Two-Tank Reef, Sat 8:00 AM",
      },
      {
        href: "/shop/blue-mantis/trips/trip-3?add=1&person=person-1",
        label: "Add them to Wreck, Sat 8:00 AM",
      },
    ]);
  });

  it("says so plainly when there is nothing to offer", () => {
    renderSalvage({ kind: "none" });
    expect(
      screen.getByText("Nobody is waiting, and no similar departure has room for them."),
    ).toBeTruthy();
    expect(screen.queryAllByRole("link")).toHaveLength(1);
  });

  /**
   * **The money is a sentence, never a control.** What happens to the fare — a refund, a credit, a
   * regular the owner waves through — is a decision a person makes on the shop's own terms, and
   * `markBookingNoShow` writes no order, payment, refund or checkout row at all.
   */
  it("states the money on every branch and links to the diver's orders", () => {
    for (const offer of EVERY_OFFER) {
      const container = renderSalvage(offer);
      expect(
        screen.getByText("Marking someone not here does not charge or refund anything."),
      ).toBeTruthy();
      expect(doors(container).at(-1)).toEqual({
        href: "/shop/blue-mantis/orders?personId=person-1",
        label: "Open their orders",
      });
    }
  });

  it("offers no charge or refund control", () => {
    const container = renderSalvage({ kind: "none" });
    expect(container.querySelectorAll("button")).toHaveLength(0);
    expect(container.querySelectorAll("form")).toHaveLength(0);
  });

  /**
   * **The rebooking offer goes to the diver in one tap**: beside each day's seating link, one
   * button that posts the departure and the diver, and nothing that charges or refunds.
   */
  it("puts one send button beside each offered day, posting the day and the diver", () => {
    const container = renderSalvage({ kind: "rebook", departures: [departure] });
    const send = screen.getByRole("button", {
      name: "Email Nadia Petrov an offer for Two-Tank Reef, Sat 8:00 AM",
    });
    expect(send).toHaveTextContent("Email them this date");
    const form = send.closest("form");
    expect(form?.querySelector<HTMLInputElement>('input[name="offerTripId"]')?.value).toBe(
      "trip-2",
    );
    expect(form?.querySelector<HTMLInputElement>('input[name="personId"]')?.value).toBe("person-1");
    expect(container.querySelectorAll("button")).toHaveLength(1);
  });

  it("draws no send button without an action to post to", () => {
    const container = renderSalvage({ kind: "rebook", departures: [departure] }, { sends: false });
    expect(container.querySelectorAll("button")).toHaveLength(0);
  });

  it("names only the move for a turned-away diver, and offers no new booking", () => {
    for (const offer of EVERY_OFFER) {
      const container = renderSalvage(offer, { turnedAway: true });
      expect(screen.getByText("Nothing was charged or refunded.")).toBeTruthy();
      expect(doors(container).at(-1)).toEqual({
        href: "/shop/blue-mantis/trips/trip-1#move-booking-booking-1",
        label: "Move the booking to another day",
      });
      expect(doors(container)).toHaveLength(offer.kind === "waitlist" ? 2 : 1);
      expect(container.querySelectorAll("button")).toHaveLength(0);
    }
    renderSalvage({ kind: "rebook", departures: [departure] }, { turnedAway: true });
    expect(screen.getByText("Nobody is waiting for this seat.")).toBeTruthy();
  });

  it("links a seat that can no longer move to its row, where Remove is", () => {
    const container = renderSalvage({ kind: "none" }, { turnedAway: true, moveClosed: true });
    expect(screen.getByText("Nothing was charged or refunded.")).toBeTruthy();
    expect(doors(container)).toEqual([
      {
        href: "/shop/blue-mantis/trips/trip-1#booking-booking-1",
        label: "Remove the booking and refund it by hand",
      },
    ]);
  });
});

describe("SailedRebookLine", () => {
  const open = {
    kind: "open",
    tripId: "trip-2",
    title: "Two-Tank Reef",
    startsAt: new Date("2026-09-10T11:00:00Z"),
    seatsLeft: 3,
  } as const;
  const line = {
    shopSlug: "blue-mantis",
    diver: { id: "person-1", name: "Nadia Petrov" },
    formatWhen: (startsAt: Date) => (startsAt.getUTCDay() === 4 ? "Thu 7:00 AM" : "Sat 11:30 AM"),
    offerAction: vi.fn(),
    t,
  };

  it("says the later seat a diver already holds, and offers nothing", () => {
    const { container } = render(
      <SailedRebookLine
        {...line}
        next={{ kind: "booked", tripId: "trip-9", startsAt: new Date("2026-09-12T15:30:00Z") }}
      />,
    );
    expect(container.textContent).toBe("Booked Sat 11:30 AM");
    expect(container.querySelectorAll("a, button")).toHaveLength(0);
  });

  it("names an open day with its seats, and both doors to it", () => {
    const { container } = render(<SailedRebookLine {...line} next={open} />);
    expect(screen.getByText("Nothing else booked · Thu 7:00 AM has 3 seats")).toBeTruthy();
    const add = screen.getByRole("link", {
      name: "Add Nadia Petrov to Two-Tank Reef, Thu 7:00 AM",
    });
    expect(add).toHaveTextContent("Add them");
    expect(add.getAttribute("href")).toBe("/shop/blue-mantis/trips/trip-2?add=1&person=person-1");
    expect(
      screen.getByRole("button", {
        name: "Email Nadia Petrov an offer for Two-Tank Reef, Thu 7:00 AM",
      }),
    ).toHaveTextContent("Email them this date");
    expect(container.querySelector<HTMLInputElement>('input[name="offerTripId"]')?.value).toBe(
      "trip-2",
    );
    expect(container.querySelector<HTMLInputElement>('input[name="personId"]')?.value).toBe(
      "person-1",
    );
  });

  it("speaks Spanish", () => {
    render(
      <SailedRebookLine {...line} t={staffTranslator("es-ES")} next={{ ...open, seatsLeft: 1 }} />,
    );
    expect(screen.getByText("Nada más reservado · Thu 7:00 AM tiene 1 plaza")).toBeTruthy();
  });
});
