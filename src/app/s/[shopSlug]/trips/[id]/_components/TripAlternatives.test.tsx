// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { diverTranslator } from "@/i18n/messages";
import { DEFAULT_DIVER_LOCALE } from "@/i18n/settings";
import { type TripAlternative, TripAlternatives } from "./TripAlternatives";

const diver = diverTranslator("en-US");

/**
 * D01's surface: at most two other departures, each printing the visible fact that put it there.
 */

afterEach(cleanup);

function alternative(over: Partial<TripAlternative> = {}): TripAlternative {
  return {
    tripId: "trip-2",
    title: "Benwood & French",
    href: "/s/blue-mantis/trips/trip-2",
    when: "Fri 8:00 AM",
    seatsOpen: 7,
    reason: "same_site",
    partOfDay: "morning",
    ...over,
  };
}

describe("TripAlternatives", () => {
  /** **The list closes itself, always**. */
  it("closes its list with a rule under the last row", () => {
    render(
      <TripAlternatives
        alternatives={[alternative(), alternative({ tripId: "trip-3" })]}
        locale={DEFAULT_DIVER_LOCALE}
      />,
    );
    for (const row of screen.getAllByRole("listitem")) {
      expect(row).toHaveClass("border-t", "last:border-b");
    }
  });

  it("renders nothing when nothing is worth offering", () => {
    const { container } = render(
      <TripAlternatives alternatives={[]} locale={DEFAULT_DIVER_LOCALE} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("prints each row's reason and its seat count beside the departure", () => {
    render(
      <TripAlternatives
        alternatives={[
          alternative(),
          alternative({
            tripId: "trip-3",
            title: "Macro Afternoon",
            href: "/s/blue-mantis/trips/trip-3",
            when: "Fri 1:00 PM",
            seatsOpen: 4,
            reason: "gentler",
            partOfDay: "afternoon",
          }),
        ]}
        locale={DEFAULT_DIVER_LOCALE}
      />,
    );
    expect(screen.getByText("Benwood & French")).toBeInTheDocument();
    expect(screen.getByText(diver("booking.worthALook.sameSite"))).toBeInTheDocument();
    expect(screen.getByText("7 seats")).toBeInTheDocument();
    expect(screen.getByText("Macro Afternoon")).toBeInTheDocument();
    expect(screen.getByText(diver("booking.worthALook.gentler"))).toBeInTheDocument();
    expect(screen.getByText("4 seats")).toBeInTheDocument();
  });

  it("says which part of the day, not merely that it is the same one", () => {
    // "Also an afternoon boat" and "also a morning boat" are different
    // sentences, and one of them is always wrong for a given row.
    render(
      <TripAlternatives
        alternatives={[alternative({ reason: "same_time_of_day", partOfDay: "afternoon" })]}
        locale={DEFAULT_DIVER_LOCALE}
      />,
    );
    expect(screen.getByText(diver("booking.worthALook.alsoAfternoon"))).toBeInTheDocument();
  });

  it("carries the frame through to the departure it offers", () => {
    // An embedded widget that linked out of the frame would drop a diver on the
    // shop's own site mid-booking.
    render(
      <TripAlternatives
        alternatives={[alternative({ href: "/s/blue-mantis/embed/trip/trip-2" })]}
        locale={DEFAULT_DIVER_LOCALE}
      />,
    );
    expect(screen.getByRole("link", { name: "Benwood & French" })).toHaveAttribute(
      "href",
      "/s/blue-mantis/embed/trip/trip-2",
    );
  });

  it("does not call a same-day boat to the same site another day", () => {
    render(
      <TripAlternatives
        alternatives={[alternative({ sameDay: "earlier" })]}
        locale={DEFAULT_DIVER_LOCALE}
      />,
    );
    expect(screen.getByText(diver("booking.worthALook.sameSiteEarlier"))).toBeTruthy();
    expect(screen.queryByText(diver("booking.worthALook.sameSite"))).toBeNull();
  });
});
