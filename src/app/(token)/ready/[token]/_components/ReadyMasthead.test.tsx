// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { DiverIntlProvider } from "@/i18n/DiverIntlProvider";
import { diverTranslator } from "@/i18n/messages";
import {
  MastheadDays,
  type MastheadFacts,
  MastheadWhen,
  mastheadArrivalLine,
  mastheadWhenParts,
  ReadyBookedHeader,
  ReadyMastheadMeta,
  ReadyThreadPage,
  ticketPostcard,
  ticketSightingLine,
} from "./ReadyMasthead";

afterEach(cleanup);

/** Sunday 2026-10-11, 7:00–10:30 in Key Largo (EDT, UTC−4). */
const FACTS: MastheadFacts = {
  shop: {
    name: "Blue Mantis Divers",
    slug: "blue-mantis",
    timezone: "America/New_York",
    dockCallMinutes: 30,
  },
  trip: {
    id: "11111111-2222-4333-8444-555555555555",
    title: "Morning Two-Tank — Molasses Reef",
    startsAt: new Date("2026-10-11T11:00:00Z"),
    endsAt: new Date("2026-10-11T14:30:00Z"),
  },
  pickup: { time: null, location: null },
};

/** The evening before, in the shop's zone. */
const NIGHT_BEFORE = new Date("2026-10-10T23:00:00Z");

function withProvider(locale: "en-US" | "es-ES", node: React.ReactNode) {
  return (
    <DiverIntlProvider locale={locale} timeZone="America/New_York" namespaces={["trip", "common"]}>
      {node}
    </DiverIntlProvider>
  );
}

/** The when line as a reader hears it: the day and date, then the range. */
function mastheadWhenLine(facts: typeof FACTS, locale: string, now: Date): string {
  const { day, hours } = mastheadWhenParts(facts, locale, now);
  return `${day} · ${hours}`;
}

describe("the masthead's when line", () => {
  it("never breaks inside the time range", () => {
    // Fourth review, item 48: "7:00 AM" / "– 10:30 AM EDT" at 390.
    render(<MastheadWhen facts={FACTS} locale="en-US" now={NIGHT_BEFORE} />);
    const range = screen.getByText(/^7:00\sAM/);
    expect(range).toHaveClass("whitespace-nowrap");
    expect(range.textContent).toMatch(/EDT$/);
  });

  it("leads with the relative day, so it can never orphan at the end of a wrapped line", () => {
    // UX review 2026-10-10, item 8: "Sun, Oct 11 · 7:00 AM – 10:30 AM EDT ·
    // tomorrow" wrapped on a phone and left "· tomorrow" alone on a line.
    const line = mastheadWhenLine(FACTS, "en-US", NIGHT_BEFORE);
    expect(line).toMatch(/^Tomorrow · Sun, Oct\s11 · /);
    expect(line).toMatch(/EDT$/);
    expect(line).not.toMatch(/tomorrow$/i);
  });

  it("raises the relative day's first letter in the reader's own language", () => {
    expect(mastheadWhenLine(FACTS, "es-ES", NIGHT_BEFORE).startsWith("Mañana · ")).toBe(true);
  });

  it("says today on the day", () => {
    const morning = new Date("2026-10-11T09:00:00Z");
    expect(mastheadWhenLine(FACTS, "en-US", morning).startsWith("Today · ")).toBe(true);
  });
});

describe("mastheadArrivalLine", () => {
  const t = diverTranslator("en-US");

  it("names the dock call by default", () => {
    expect(mastheadArrivalLine(FACTS, "en-US", t)).toContain("6:30");
  });

  it("names a course start without inventing a boat or meeting place", () => {
    const line = mastheadArrivalLine({ ...FACTS, courseSession: true }, "en-US", t);
    expect(line).toMatch(/Your course starts at 7:00/);
    expect(line).not.toMatch(/dock|sail/);
  });

  it("names the hotel pickup in its place when one is scheduled", () => {
    const line = mastheadArrivalLine(
      { ...FACTS, pickup: { time: "6:10 AM", location: "Reef Inn" } },
      "en-US",
      t,
    );
    expect(line).toContain("6:10 AM");
    expect(line).toContain("Reef Inn");
    expect(line).not.toContain("6:30");
  });
});

describe("ReadyBookedHeader", () => {
  it("opens the page on the moment: shop, greeting, departure, when and the dock", () => {
    // UX review 2026-10-10, item 34: the Logbook register, a period and no
    // exclamation, every fact from the booking's own row.
    render(
      withProvider(
        "en-US",
        <ReadyBookedHeader
          facts={FACTS}
          greetingName="Priya Sharma"
          locale="en-US"
          now={NIGHT_BEFORE}
          t={diverTranslator("en-US")}
        />,
      ),
    );
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.textContent).toBe("You’ve got a seat, Priya");
    expect(screen.getByText("Blue Mantis Divers")).toBeTruthy();
    expect(screen.getByText(/^Morning Two-Tank\s— Molasses Reef$/)).toBeTruthy();
    expect(screen.getByText(/^Tomorrow · Sun, Oct\s11/)).toBeTruthy();
    expect(screen.getByText(/Aim to be at the dock by 6:30/)).toBeTruthy();
    // Still the page's own doors under the card.
    expect(screen.getByRole("link", { name: "Add to calendar" })).toBeTruthy();
  });

  it("says a milestone boat once, as a count, and nothing on any other (H-20261014-boat-count-milestones)", () => {
    const t = diverTranslator("en-US");
    render(
      withProvider(
        "en-US",
        <ReadyBookedHeader
          facts={FACTS}
          greetingName="Priya Sharma"
          milestone={25}
          locale="en-US"
          now={NIGHT_BEFORE}
          t={t}
        />,
      ),
    );
    expect(
      screen.getByText(t("booking.milestoneDay", { ordinal: "25th", shopName: FACTS.shop.name }), {
        exact: true,
      }),
    ).toBeTruthy();
  });

  /**
   * **The time range never splits**: at 390 the one line broke inside
   * it ("7:00" / "AM to 11:30 AM"). The day and the date are one line, the
   * whole range the next, and the range cannot wrap.
   */
  it("puts the date on one line and the unbroken time range on the next", () => {
    render(
      withProvider(
        "en-US",
        <ReadyBookedHeader
          facts={FACTS}
          greetingName="Priya Sharma"
          locale="en-US"
          now={NIGHT_BEFORE}
          t={diverTranslator("en-US")}
        />,
      ),
    );
    const date = screen.getByText(/^Tomorrow · Sun, Oct\s11$/);
    const hours = screen.getByText(/^7:00\sAM\s–\s10:30\sAM\sEDT$/);
    expect(date).toHaveClass("block");
    expect(hours).toHaveClass("block", "whitespace-nowrap");
  });

  it("claims the seat and never the boat, in either language", () => {
    // Dive-domain review 2026-10-12: the card paints before readiness is read
    // and takes no readiness input at all, so a diver in medical review or
    // short a certification level sees it too. Whatever it says must be true
    // of them: they hold a seat; whether they board is the thread's to say.
    for (const locale of ["en-US", "es-ES"] as const) {
      const { container, unmount } = render(
        withProvider(
          locale,
          <ReadyBookedHeader
            facts={FACTS}
            greetingName="Priya Sharma"
            locale={locale}
            now={NIGHT_BEFORE}
            t={diverTranslator(locale)}
          />,
        ),
      );
      expect(container.textContent, locale).not.toMatch(/on the boat|a bordo|aboard/i);
      unmount();
    }
  });

  it("greets a nameless booking without an empty comma", () => {
    render(
      withProvider(
        "en-US",
        <ReadyBookedHeader
          facts={FACTS}
          greetingName=""
          locale="en-US"
          now={NIGHT_BEFORE}
          t={diverTranslator("en-US")}
        />,
      ),
    );
    expect(screen.getByRole("heading", { level: 1 }).textContent).not.toMatch(/, \./);
  });

  it("spends no emoji and no exclamation in either language", () => {
    for (const locale of ["en-US", "es-ES"] as const) {
      const { container, unmount } = render(
        withProvider(
          locale,
          <ReadyBookedHeader
            facts={FACTS}
            greetingName="Priya"
            locale={locale}
            now={NIGHT_BEFORE}
            t={diverTranslator(locale)}
          />,
        ),
      );
      const heading = container.querySelector("h1")?.textContent ?? "";
      expect(heading, locale).not.toMatch(/[!¡]/);
      expect(heading, locale).not.toMatch(/\p{Extended_Pictographic}/u);
      unmount();
    }
  });
});

describe("ReadyMastheadMeta", () => {
  it("says the relative day first under the ordinary masthead too", () => {
    render(
      withProvider(
        "en-US",
        <ReadyMastheadMeta
          facts={FACTS}
          locale="en-US"
          now={NIGHT_BEFORE}
          t={diverTranslator("en-US")}
        />,
      ),
    );
    expect(screen.getByText(/^Tomorrow · Sun, Oct\s11/)).toBeTruthy();
    expect(screen.getByText(/stays up to date until you sail\./)).toBeTruthy();
  });

  it("says a course page stays up to date until the course ends, never until you sail", () => {
    render(
      withProvider(
        "en-US",
        <ReadyMastheadMeta
          facts={{ ...FACTS, courseSession: true }}
          locale="en-US"
          now={NIGHT_BEFORE}
          t={diverTranslator("en-US")}
        />,
      ),
    );
    expect(screen.getByText(/stays up to date until your course ends\./)).toBeTruthy();
    expect(screen.queryByText(/until you sail/)).toBeNull();
  });
});

describe("date-adjacent next actions in both openings", () => {
  it.each(["ordinary", "booked"] as const)(
    "places the supplied existing-section link after the date in %s",
    (kind) => {
      const t = diverTranslator("en-US");
      const dateActions = <a href="#move-ask">{t("ready.moveAsk.changePlans")}</a>;
      render(
        withProvider(
          "en-US",
          kind === "booked" ? (
            <ReadyBookedHeader
              facts={FACTS}
              greetingName="Priya"
              locale="en-US"
              now={NIGHT_BEFORE}
              t={t}
              dateActions={dateActions}
            />
          ) : (
            <ReadyMastheadMeta
              facts={FACTS}
              locale="en-US"
              now={NIGHT_BEFORE}
              t={t}
              dateActions={dateActions}
            />
          ),
        ),
      );
      const date = screen.getByText(/^Tomorrow · Sun, Oct\s11/);
      const action = screen.getByRole("link", { name: t("ready.moveAsk.changePlans") });
      expect(date.compareDocumentPosition(action) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(action).toHaveAttribute("href", "#move-ask");
    },
  );
});

/**
 * **A course's days, each with its own hours**: a Wednesday pool night
 * and the Saturday on the water are one departure, and the masthead lists both.
 */
describe("a departure that meets on several days", () => {
  const course: MastheadFacts = {
    ...FACTS,
    trip: {
      ...FACTS.trip,
      startsAt: new Date("2026-10-14T22:00:00Z"),
      endsAt: new Date("2026-10-17T20:00:00Z"),
    },
    days: [
      { startsAt: new Date("2026-10-14T22:00:00Z"), endsAt: new Date("2026-10-15T01:00:00Z") },
      { startsAt: new Date("2026-10-17T12:00:00Z"), endsAt: new Date("2026-10-17T20:00:00Z") },
    ],
  };

  it("keeps all meeting dates visible immediately after booking", () => {
    render(
      withProvider(
        "en-US",
        <ReadyBookedHeader
          facts={{ ...course, courseSession: true }}
          greetingName="Priya"
          locale="en-US"
          now={NIGHT_BEFORE}
          t={diverTranslator("en-US")}
        />,
      ),
    );
    expect(screen.getByTestId("ready-meeting-days").querySelectorAll("li")).toHaveLength(2);
  });

  it("states day one's own hours on the when line, not the whole run's", () => {
    const { hours } = mastheadWhenParts(course, "en-US", NIGHT_BEFORE);
    expect(hours).toMatch(/^6:00\sPM\s–\s9:00\sPM/);
  });

  it("lists each day with its own hours, and nothing for a one-day departure", () => {
    const t = diverTranslator("en-US");
    render(<MastheadDays facts={course} locale="en-US" t={t} />);
    const items = screen.getAllByRole("listitem").map((item) => item.textContent ?? "");
    expect(items).toHaveLength(2);
    expect(items[0]).toMatch(/^Day 1 · .*Oct.*14 · 6:00\sPM\s–\s9:00\sPM/);
    expect(items[1]).toMatch(/^Day 2 · .*Oct.*17 · 8:00\sAM\s–\s4:00\sPM/);
    cleanup();
    const { container } = render(<MastheadDays facts={FACTS} locale="en-US" t={t} />);
    expect(container.innerHTML).toBe("");
  });
});

describe("the native Wallet convenience", () => {
  it("sits between calendar and sharing with one separator on each side", () => {
    const t = diverTranslator("en-US");
    render(
      withProvider(
        "en-US",
        <ReadyBookedHeader
          facts={{ ...FACTS, walletUrl: "/ready/test-capability/wallet" }}
          greetingName="Yara"
          locale="en-US"
          now={NIGHT_BEFORE}
          t={t}
        />,
      ),
    );
    const group = screen.getByRole("group", { name: t("trip.planAndShare") });
    expect(group.textContent).toMatch(
      /Add to calendar\s*·\s*Add to Wallet\s*·\s*Share with a buddy/,
    );
    expect(screen.getByRole("link", { name: t("wallet.addToWallet") }).getAttribute("href")).toBe(
      "/ready/test-capability/wallet",
    );
  });

  it("is still offered when the diver comes back to their ready page", () => {
    const t = diverTranslator("en-US");
    const data = {
      walletUrl: "/ready/test-capability/wallet",
      detail: { shop: FACTS.shop, trip: FACTS.trip },
      shop: FACTS.shop,
      trip: { course: null },
      meetingDays: [],
      courseSession: null,
      pickupTime: null,
      hotelPickupLocation: null,
    } as unknown as Parameters<typeof ReadyThreadPage>[0]["data"];
    render(
      <ReadyThreadPage data={data} locale="en-US" t={t} dateActions={null}>
        {null}
      </ReadyThreadPage>,
    );
    expect(screen.getByRole("link", { name: t("wallet.addToWallet") }).getAttribute("href")).toBe(
      "/ready/test-capability/wallet",
    );
  });
});

it("pairs each actual dated meeting with its authored place, even a one-day course", () => {
  const days = [
    { startsAt: FACTS.trip.startsAt, endsAt: FACTS.trip.endsAt, meetingPlace: "Shop classroom" },
    {
      startsAt: new Date("2026-10-12T13:00:00Z"),
      endsAt: new Date("2026-10-12T17:00:00Z"),
      meetingPlace: "Training pool entrance",
    },
  ];
  const { rerender } = render(
    <MastheadDays facts={{ ...FACTS, days }} locale="en-US" t={diverTranslator("en-US")} />,
  );
  const lines = screen.getAllByRole("listitem");
  expect(lines[0]).toHaveTextContent(/Oct\s11.*7:00.*Shop classroom/);
  expect(lines[1]).toHaveTextContent(/Oct\s12.*9:00.*Training pool entrance/);
  rerender(
    <MastheadDays
      facts={{ ...FACTS, days: days.slice(0, 1) }}
      locale="en-US"
      t={diverTranslator("en-US")}
    />,
  );
  expect(screen.getByText("Shop classroom")).toBeVisible();
});

// Issue #4386: the booked card is a ticket.
describe("the booked ticket", () => {
  const SIGHTING = {
    siteName: "Molasses Reef",
    speciesSlug: "goliath-grouper",
    customName: null,
    lastSeenAt: new Date("2026-10-06T15:00:00Z"),
  };

  it("adds one line from the crews' log, the diver's name and Save, under the moment", () => {
    render(
      withProvider(
        "en-US",
        <ReadyBookedHeader
          facts={FACTS}
          greetingName="Priya Sharma"
          locale="en-US"
          now={NIGHT_BEFORE}
          t={diverTranslator("en-US")}
          ticket={{ photoUrl: null, sighting: SIGHTING }}
        />,
      ),
    );
    expect(screen.getByTestId("ticket-sighting").textContent).toMatch(
      /^Seen at Molasses Reef on Tue, Oct\s6: Goliath grouper$/,
    );
    expect(screen.getByText("Priya Sharma")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save as image" })).toBeTruthy();
  });

  it("says the sighting in Spanish too", () => {
    expect(
      ticketSightingLine(SIGHTING, "es-ES", "America/New_York", diverTranslator("es-ES")),
    ).toMatch(/^Visto en Molasses Reef el .+: Mero guasa$/);
  });

  it("says no sighting line when the log has nothing", () => {
    expect(ticketSightingLine(null, "en-US", "America/New_York", diverTranslator("en-US"))).toBe(
      null,
    );
    render(
      withProvider(
        "en-US",
        <ReadyBookedHeader
          facts={FACTS}
          greetingName="Priya Sharma"
          locale="en-US"
          now={NIGHT_BEFORE}
          t={diverTranslator("en-US")}
          ticket={{ photoUrl: null, sighting: null }}
        />,
      ),
    );
    expect(screen.queryByTestId("ticket-sighting")).toBeNull();
  });

  it("stays the plain moment without a ticket", () => {
    render(
      withProvider(
        "en-US",
        <ReadyBookedHeader
          facts={FACTS}
          greetingName="Priya Sharma"
          locale="en-US"
          now={NIGHT_BEFORE}
          t={diverTranslator("en-US")}
        />,
      ),
    );
    expect(screen.queryByRole("button", { name: "Save as image" })).toBeNull();
  });

  it("words the picture for a buddy: a date, never 'Tomorrow', and no link", () => {
    const card = ticketPostcard(FACTS, "Priya Sharma", null, "en-US", diverTranslator("en-US"));
    expect(card.heading).toBe("Priya Sharma");
    expect(card.diveDayLine).toMatch(/^Sun, Oct\s11$/);
    expect(card.recordedBy).toBe("Booked with Blue Mantis Divers");
    expect(card.facts.map((fact) => fact.label)).toEqual(["Departure", "When", "Be there"]);
    expect(JSON.stringify(card)).not.toMatch(/Tomorrow|https?:|\/ready\//);
  });
});
