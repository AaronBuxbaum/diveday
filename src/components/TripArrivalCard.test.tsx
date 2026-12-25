// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { diverTranslator } from "@/i18n/messages";
import { siteRunsLine } from "@/lib/sites/site-runs";
import { arrivalCardFacts, arrivalDockCallLine } from "./arrival-card-facts";
import { TripArrivalCard } from "./TripArrivalCard";

const diver = diverTranslator("en-US");

vi.mock("./map/ArrivalMapCanvas", () => ({
  ArrivalMapCanvas: ({ title, center }: { title: string; center: readonly number[] }) => (
    <section aria-label={title} data-center={center.join(",")} />
  ),
}));

afterEach(cleanup);

const shop = {
  name: "Blue Mantis Divers",
  slug: "blue-mantis",
  timezone: "America/New_York",
  contactPhone: null,
  contactEmail: null,
  address: {
    street: "100 Ocean Drive",
    locality: "Key Largo",
    region: "FL",
    postalCode: "33037",
    country: "US",
  },
  coordinates: [25.0865, -80.4473] as const,
};

const trip = {
  id: "trip-1",
  title: "Reef morning",
  startsAt: new Date("2030-08-01T13:00:00.000Z"),
  endsAt: new Date("2030-08-01T17:00:00.000Z"),
  meetingPointLabel: null,
  meetingPointAddress: null,
  arrivalLandmark: "  Blue sign  ",
  arrivalParkingNote: null,
  arrivalTransitNote: "  Bus 4  ",
  arrivalLookFor: null,
  arrivalFirstInteraction: "  Ask the dock host  ",
  arrivalPhotoUrl: null,
};

describe("arrivalCardFacts", () => {
  it("falls back to the shop address and map when no custom meeting point exists", () => {
    expect(arrivalCardFacts(shop, trip)).toMatchObject({
      label: "Blue Mantis Divers",
      address: "100 Ocean Drive, Key Largo, FL 33037, US",
      mapQuery: "Blue Mantis Divers, 100 Ocean Drive, Key Largo, FL 33037, US",
      landmark: "Blue sign",
      transitNote: "Bus 4",
      firstInteraction: "Ask the dock host",
    });
  });

  it("centers the map on the shop's recorded position, and on nothing for a typed address", () => {
    expect(arrivalCardFacts(shop, trip).mapCenter).toEqual([25.0865, -80.4473]);
    expect(arrivalCardFacts(shop, { ...trip, meetingPointLabel: "North Jetty" }).mapCenter).toEqual(
      [25.0865, -80.4473],
    );
    expect(
      arrivalCardFacts(shop, { ...trip, meetingPointAddress: "12 Dock Road" }).mapCenter,
    ).toBeNull();
    expect(arrivalCardFacts({ ...shop, coordinates: null }, trip).mapCenter).toBeNull();
  });

  it("uses the trip's custom meeting point without changing the shop fallback", () => {
    expect(
      arrivalCardFacts(shop, {
        ...trip,
        meetingPointLabel: "  North Jetty  ",
        meetingPointAddress: "  12 Dock Road  ",
      }),
    ).toMatchObject({
      label: "North Jetty",
      address: "12 Dock Road",
      mapQuery: "North Jetty, 12 Dock Road",
    });
  });

  it("states the departure's own first interaction, and nothing when it wrote none", () => {
    expect(arrivalCardFacts(shop, trip)).toMatchObject({ firstInteraction: "Ask the dock host" });
    expect(
      arrivalCardFacts(shop, { ...trip, arrivalFirstInteraction: null }).firstInteraction,
    ).toBeNull();
  });

  it("keeps a map destination when only the custom meeting label is set", () => {
    expect(
      arrivalCardFacts(shop, {
        ...trip,
        meetingPointLabel: "  North Jetty  ",
      }),
    ).toMatchObject({
      label: "North Jetty",
      address: "100 Ocean Drive, Key Largo, FL 33037, US",
      mapQuery: "North Jetty, 100 Ocean Drive, Key Largo, FL 33037, US",
    });
  });
});

/**
 * **Where the day is planned to go, and who said so** — ADR
 * 20260904-reef-all-the-way-down, decision 2, Budget rule 5.
 *
 * A shop-typed title need not name a site, and this row is the only place the
 * order and the provenance appear together. It carries no time: the plan's own
 * timestamp is the change ledger's to state, and a second one here would be the
 * same fact twice.
 */
describe("arrival details", () => {
  const noDetails = {
    ...trip,
    arrivalLandmark: null,
    arrivalLookFor: null,
    arrivalParkingNote: null,
    arrivalTransitNote: null,
    arrivalFirstInteraction: null,
  };

  it("omits an empty facts list while keeping the map and contact links", () => {
    const { container } = render(
      <TripArrivalCard
        shop={{ ...shop, contactPhone: "+1 305 555 0100" }}
        trip={noDetails}
        locale="en-US"
        sites={[]}
      />,
    );
    expect(container.querySelector("dl")).toBeNull();
    expect(screen.getByRole("link", { name: diver("trip.openArrivalMap") })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "+1 305 555 0100" })).toBeInTheDocument();
    expect(screen.getByText(diver("trip.arrivalSupport"), { exact: false })).toBeInTheDocument();
  });

  it.each([
    "arrivalLandmark",
    "arrivalLookFor",
    "arrivalParkingNote",
    "arrivalTransitNote",
    "arrivalFirstInteraction",
  ] as const)("keeps a lone %s fact", (field) => {
    const { container } = render(
      <TripArrivalCard
        shop={shop}
        trip={{ ...noDetails, [field]: "Find the dock host" }}
        locale="en-US"
      />,
    );
    expect(container.querySelectorAll("dl dt")).toHaveLength(1);
    expect(screen.getByText("Find the dock host").tagName).toBe("DD");
  });
});

describe("the Sites row", () => {
  it("reads in the order the day runs them, with no source chip (B21)", () => {
    render(
      <TripArrivalCard
        shop={shop}
        trip={trip}
        locale="en-US"
        sites={["Molasses Reef", "French Reef"]}
      />,
    );
    expect(screen.getByText(diver("trip.arrivalSites"))).toBeInTheDocument();
    // The order is the day's, never alphabetical.
    expect(screen.getByText("Molasses Reef, French Reef")).toBeInTheDocument();
    expect(screen.queryByText("Plan")).not.toBeInTheDocument();
  });

  it("names a site once when the day dives it twice in a row (UX audit #14)", () => {
    render(
      <TripArrivalCard
        shop={shop}
        trip={trip}
        locale="en-US"
        sites={["Molasses Reef", "Molasses Reef"]}
      />,
    );
    expect(screen.getByText("Molasses Reef, two dives")).toBeInTheDocument();
  });

  it("counts a run inside a longer list, and keeps a return to a site in order", () => {
    const t = diverTranslator("en-US");
    expect(siteRunsLine(["Molasses Reef", "Molasses Reef", "French Reef"], "en-US", t)).toBe(
      "Molasses Reef (two dives), French Reef",
    );
    expect(siteRunsLine(["Molasses Reef", "French Reef", "Molasses Reef"], "en-US", t)).toBe(
      "Molasses Reef, French Reef, Molasses Reef",
    );
    expect(siteRunsLine(["Molasses Reef"], "en-US", t)).toBe("Molasses Reef");
    expect(
      siteRunsLine(["Molasses Reef", "Molasses Reef"], "es-ES", diverTranslator("es-ES")),
    ).toBe("Molasses Reef, dos inmersiones");
  });

  it("renders nothing at all when the caller names no sites", () => {
    const { rerender } = render(<TripArrivalCard shop={shop} trip={trip} locale="en-US" />);
    expect(screen.queryByText(diver("trip.arrivalSites"))).not.toBeInTheDocument();
    expect(screen.queryByText("Plan")).not.toBeInTheDocument();

    rerender(<TripArrivalCard shop={shop} trip={trip} locale="en-US" sites={[]} />);
    expect(screen.queryByText(diver("trip.arrivalSites"))).not.toBeInTheDocument();
  });
});

/**
 * **The dock call is said once**. `/ready`'s
 * masthead says "Aim to be at the dock by 8:30 AM"; this card, two screens
 * down, used to repeat the date, the range and the same sentence. It keeps
 * where to go. The saved card still says the dock call, through
 * `arrivalDockCallLine`, because it travels without the masthead: the trip
 * sails 9:00 AM New York time, so a 30-minute call is 8:30.
 */
describe("the dock call", () => {
  it("is not on the card: no date, no range, no dock sentence", () => {
    render(<TripArrivalCard shop={shop} trip={trip} locale="en-US" />);
    expect(screen.getByText("Blue Mantis Divers")).toBeInTheDocument();
    expect(screen.queryByText(/at the dock by/)).not.toBeInTheDocument();
    expect(screen.queryByText(/9:00.*1:00\sPM/)).not.toBeInTheDocument();
  });

  it("is the saved card's line, in the shop's zone and the diver's language", () => {
    expect(
      arrivalDockCallLine(diverTranslator("en-US"), trip.startsAt, 30, "en-US", shop.timezone),
    ).toBe("Aim to be at the dock by 8:30\u00a0AM\u00a0EDT, 30 minutes before we sail.");
    expect(
      arrivalDockCallLine(diverTranslator("es-ES"), trip.startsAt, 45, "es-ES", shop.timezone),
    ).toBe("Procura estar en el muelle a las 8:15\u00a0GMT-4, 45 minutos antes de zarpar.");
  });

  it("says nothing when the shop asks for no lead time, or none is known", () => {
    const t = diverTranslator("en-US");
    expect(arrivalDockCallLine(t, trip.startsAt, 0, "en-US", shop.timezone)).toBeNull();
    expect(arrivalDockCallLine(t, trip.startsAt, null, "en-US", shop.timezone)).toBeNull();
  });
});

/**
 * **The thread's one map**.
 *
 * It used to sit in a trailing "Your dive shop" card that also restated this
 * card's address, phone, email and map link. The frame moved here; the card it
 * came from is gone. It stays opt-in, because `src/lib/sites/maps.ts` deliberately
 * decides nothing about *whether* a surface should draw a map, and it yields
 * to the shop's own arrival photo, since two
 * 16:9 blocks stacked is the card shouting and a photo of the dock answers
 * "did I find it?" better than a street map does.
 */
describe("the map", () => {
  function mapFrame() {
    return document.querySelector('section[aria-label^="Map of "]');
  }

  // The frame waits for the map host to answer a probe image (`ArrivalMap`,
  // fourth UX review item 4); these cases answer it, as a reachable host does.
  const probes: { onload: (() => void) | null }[] = [];
  class FakeImage {
    src = "";
    referrerPolicy = "";
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor() {
      probes.push(this);
    }
  }
  beforeEach(() => {
    probes.length = 0;
    vi.stubGlobal("Image", FakeImage);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  function hostAnswers() {
    act(() => {
      for (const probe of probes) probe.onload?.();
    });
  }

  it("draws nothing unless the caller asks", () => {
    render(<TripArrivalCard shop={shop} trip={trip} locale="en-US" />);
    expect(mapFrame()).toBeNull();
  });

  it("draws the meeting point, titled by the place rather than the shop", () => {
    render(<TripArrivalCard shop={shop} trip={trip} locale="en-US" showMap />);
    hostAnswers();
    const frame = mapFrame();
    expect(frame).not.toBeNull();
    expect(frame?.getAttribute("aria-label")).toBe("Map of Blue Mantis Divers");
    // The map opens on the shop, never on the (0, 0) world view a text address gave.
    expect(frame?.getAttribute("data-center")).toBe("25.0865,-80.4473");
    expect(screen.getByRole("link", { name: diver("trip.openArrivalMap") })).toHaveAttribute(
      "href",
      expect.stringContaining("100%20Ocean%20Drive"),
    );
  });

  it("names a custom meeting point, not the shop behind it", () => {
    render(
      <TripArrivalCard
        shop={shop}
        trip={{ ...trip, meetingPointLabel: "North Jetty" }}
        locale="en-US"
        showMap
      />,
    );
    hostAnswers();
    expect(mapFrame()?.getAttribute("aria-label")).toBe("Map of North Jetty");
  });

  it("draws no map for a typed meeting address it cannot place, and keeps the maps link", () => {
    render(
      <TripArrivalCard
        shop={shop}
        trip={{ ...trip, meetingPointLabel: "North Jetty", meetingPointAddress: "12 Dock Road" }}
        locale="en-US"
        showMap
      />,
    );
    hostAnswers();
    expect(mapFrame()).toBeNull();
    expect(screen.getByRole("link", { name: diver("trip.openArrivalMap") })).toHaveAttribute(
      "href",
      expect.stringContaining("12%20Dock%20Road"),
    );
  });

  it("yields to the shop's own arrival photo", () => {
    render(
      <TripArrivalCard
        shop={shop}
        trip={{ ...trip, arrivalPhotoUrl: "/uploads/dock.jpg" }}
        locale="en-US"
        showMap
      />,
    );
    expect(mapFrame()).toBeNull();
    expect(screen.getByAltText(/Blue Mantis Divers/)).toBeInTheDocument();
  });

  it("is never in the server's HTML, the copy a phone keeps for the marina", () => {
    // The saved page carries the address and the link without an empty map.
    const html = renderToString(<TripArrivalCard shop={shop} trip={trip} locale="en-US" showMap />);
    expect(html).not.toContain('aria-label="Map of Blue Mantis Divers"');
    expect(html).toContain("100 Ocean Drive");
  });

  it("steps aside when the connection drops, and comes back with it", () => {
    render(<TripArrivalCard shop={shop} trip={trip} locale="en-US" showMap />);
    hostAnswers();
    expect(mapFrame()).not.toBeNull();
    const onLine = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
    expect(mapFrame()).toBeNull();
    onLine.mockReturnValue(true);
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    expect(mapFrame()).not.toBeNull();
    onLine.mockRestore();
  });

  it("draws nothing where no honest query can be built", () => {
    render(
      <TripArrivalCard
        shop={{
          ...shop,
          name: "",
          address: { street: null, locality: null, region: null, postalCode: null, country: null },
        }}
        trip={{ ...trip, meetingPointLabel: null, meetingPointAddress: null }}
        locale="en-US"
        showMap
      />,
    );
    expect(mapFrame()).toBeNull();
  });
});

/**
 * **A rule sits midway between the rows it divides.** The card's column is
 * `gap-3` and each ruled row opened with `pt-4`, so every rule had 12px above
 * it and 16px below, and the rows sat low between their rules (pixel-craft
 * K-480). A ruled row's top padding is the column's gap, whatever it is.
 */
describe("the ruled rows", () => {
  it("pad below each rule exactly what the column keeps above it", () => {
    const { container } = render(
      <TripArrivalCard
        shop={{ ...shop, contactPhone: "+1 305 555 0100" }}
        trip={trip}
        locale="en-US"
        sites={["Molasses Reef"]}
      />,
    );
    const ruled = [...container.querySelectorAll(".border-t")];

    expect(ruled).toHaveLength(2);
    for (const row of ruled) {
      const gap = row.parentElement?.className.match(/(?:^|\s)gap-(\d+(?:\.\d+)?)(?:\s|$)/)?.[1];
      expect(gap).toBeDefined();
      expect(row).toHaveClass(`pt-${gap}`);
    }
  });

  it("keeps the contact line a text line, its 44px links overhanging it", () => {
    // The links' boxes made "Need a hand?" and its links a 44px line: 22px
    // between the words and the links, 17px under the rule, and 12px more of
    // card below (K-14 review, readiness@390).
    render(
      <TripArrivalCard
        shop={{ ...shop, contactPhone: "+1 305 555 0100", contactEmail: "hello@reef.test" }}
        trip={trip}
        locale="en-US"
      />,
    );
    const phone = screen.getByRole("link", { name: "+1 305 555 0100" });
    expect(phone).toHaveClass("min-h-11");
    // (44 − 20) / 2 above and below, handed back by the links' own row.
    expect(phone.parentElement).toHaveClass("-my-3");
  });
});
