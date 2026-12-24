// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/test/fake-i18n-request";
import type { DateInterestRow } from "@/db/bookings/interest-dates";
import { getDb } from "@/db/client";
import { staffTranslator } from "@/i18n/staff-messages";
import { signInAtFakeGate } from "@/test/fake-session";
import { redirectedTo } from "@/test/harness";
import { EMPTY_DB } from "@/test/sentinel-db";

const staff = staffTranslator("en-US");

/**
 * **Reading a day is every role's; putting a boat on it is not**. Date requests is open to every
 * live staff role (an H-20260724-staff-role-reach amendment). So the page asks the same live
 * question the board asks, and draws the act only for a reader the board would give the panel to
 * (ADR 20260724-role-gated-surfaces-hide-not-explain).
 */

vi.mock("@/db/accounts/authz", () => ({ canPerson: vi.fn() }));
vi.mock("@/features/crew-and-boats/boats/store", () => ({
  listBoats: vi.fn(async () => []),
}));
vi.mock("@/db/bookings/interest-dates", () => ({
  countWaitingDateInterests: vi.fn(async () => 0),
  listOpenDateInterests: vi.fn(),
  listClosedDateInterests: vi.fn(async () => []),
  listDeparturesOnDates: vi.fn(async () => []),
}));
vi.mock("./actions", () => ({ setRequestOutcomeAction: vi.fn(), replyToRequestAction: vi.fn() }));

const { canPerson } = await import("@/db/accounts/authz");
const { countWaitingDateInterests, listOpenDateInterests, listClosedDateInterests } = await import(
  "@/db/bookings/interest-dates"
);
const { default: RequestsPage } = await import("../(inbox-section)/requests/page");

const SHOP_ID = "22222222-2222-4222-8222-222222222222";

const REQUEST: DateInterestRow = {
  id: "33333333-3333-4333-8333-333333333333",
  courseId: null,
  courseTitle: null,
  interest: "Night dive",
  personId: null,
  name: "Priya Sharma",
  email: "priya@example.test",
  phone: null,
  experienceLevel: "certified",
  timing: null,
  preferredDate: "2027-03-06",
  alternateDate: null,
  dateFlexible: false,
  partySize: 2,
  message: null,
  askedAt: new Date("2026-09-01T12:00:00Z"),
  closedAt: null,
  closedAs: null,
  charter: false,
  charterQuoteCents: null,
  charterQuoteCurrency: null,
  charterQuotedAt: null,
  replyUnsettled: false,
};

function openPage(rows: DateInterestRow[]) {
  return { rows, total: rows.length, page: 1, pageCount: 1, pageSize: 25 };
}

async function renderPage(searchParams: Record<string, string> = {}) {
  render(
    await RequestsPage({
      params: Promise.resolve({ shopSlug: "blue-mantis" }),
      searchParams: Promise.resolve(searchParams),
    }),
  );
}

beforeEach(() => {
  vi.mocked(getDb).mockResolvedValue(EMPTY_DB);
  signInAtFakeGate("captain", {
    personId: "staff",
    shop: {
      id: SHOP_ID,
      slug: "blue-mantis",
      defaultLocale: "en-US",
      timezone: "America/New_York",
      crewScheduleEnabled: true,
      dateRequestsEnabled: true,
      diversPerDivemaster: 6,
      name: "Blue Mantis Divers",
    },
  });
  vi.mocked(listOpenDateInterests).mockResolvedValue(openPage([REQUEST]));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("a day's Add a departure", () => {
  it("is drawn for a reader the schedule builder gives the add panel to", async () => {
    vi.mocked(canPerson).mockResolvedValue(true);
    await renderPage();

    const add = screen.getByRole("link", { name: staff("requests.openDeparture") });
    expect(add.getAttribute("href")).toContain("/shop/blue-mantis/schedule/board?add=full");
    expect(canPerson).toHaveBeenCalledWith({}, SHOP_ID, "staff", "configureTrips");
  });

  /**
   * A captain still reads the day and the people who asked for it — that is
   * what the page was opened for. Only the act they would be refused goes.
   */
  it("is not drawn for a reader the builder refuses, and the day still is", async () => {
    vi.mocked(canPerson).mockResolvedValue(false);
    await renderPage();

    expect(screen.queryByRole("link", { name: staff("requests.openDeparture") })).toBeNull();
    expect(
      screen.getByRole("heading", { level: 2, name: /1 group · 2 divers/ }),
    ).toBeInTheDocument();
    expect(screen.getByText("Priya Sharma")).toBeInTheDocument();
  });
});

/** **A day reached only by second choices keeps its act**. */
describe("a day named only as someone's alternate", () => {
  it("still offers to open a departure on that date, carrying the request", async () => {
    vi.mocked(canPerson).mockResolvedValue(true);
    vi.mocked(listOpenDateInterests).mockResolvedValue(
      openPage([
        { ...REQUEST, preferredDate: "2027-03-12", alternateDate: "2027-03-14", partySize: 4 },
      ]),
    );
    await renderPage();

    const group = document.getElementById("date-2027-03-14")?.closest("section");
    if (!group) throw new Error("the Mar 14 group renders as a section");
    const add = within(group).getByRole("link", { name: staff("requests.openDeparture") });
    expect(add.getAttribute("href")).toContain("date=2027-03-14");
    expect(add.getAttribute("href")).toContain(`requests=${REQUEST.id}`);
    // The act rides on the row, never beside the day's heading.
    expect(add.closest("li")).not.toBeNull();
  });
});

/**
 * **A request closes**. A closed interest leaves its day, so the day's count is open requests only,
 * and it is listed under Done with how it was closed and a way to reopen it.
 */
describe("closed requests", () => {
  it("lists a booked request under Done, with Reopen", async () => {
    vi.mocked(canPerson).mockResolvedValue(true);
    vi.mocked(listClosedDateInterests).mockResolvedValue([
      {
        ...REQUEST,
        id: "44444444-4444-4444-8444-444444444444",
        name: "Dee Whitlock",
        closedAt: new Date("2026-10-14T15:00:00Z"),
        closedAs: "booked",
      },
    ]);
    await renderPage();

    expect(screen.getByRole("heading", { level: 2, name: /Done: 1 request/ })).toBeInTheDocument();
    expect(screen.getByText("Dee Whitlock")).toBeInTheDocument();
    expect(screen.getByText(/Booked Wed, Oct\s14/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reopen" })).toBeInTheDocument();
  });

  it("gives an open request Mark done and a reply door", async () => {
    vi.mocked(canPerson).mockResolvedValue(true);
    await renderPage();

    expect(screen.queryByRole("button", { name: "Mark done" })).toBeNull();
    expect(screen.queryByRole("link", { name: staff("requests.reply") })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Actions for Priya Sharma$/ }));

    expect(screen.getByRole("button", { name: "Mark done" })).toBeInTheDocument();
    const reply = screen.getByRole("link", { name: staff("requests.reply") });
    expect(reply.getAttribute("href")).toMatch(/^mailto:priya@example\.test\?subject=/);
  });

  it("says nothing is open without claiming nobody ever asked", async () => {
    vi.mocked(canPerson).mockResolvedValue(true);
    vi.mocked(listOpenDateInterests).mockResolvedValue(openPage([]));
    vi.mocked(listClosedDateInterests).mockResolvedValue([
      { ...REQUEST, closedAt: new Date("2026-10-14T15:00:00Z"), closedAs: "done" },
    ]);
    await renderPage();

    expect(screen.queryByText(staff("requests.emptyHeading"))).toBeNull();
    expect(screen.getByText(/Marked done Wed, Oct\s14/)).toBeInTheDocument();
  });
});

/**
 * **Answering from DiveDay**: a reply form under each open lead
 * a reply can reach, naming where it goes; the mailto door stays in the menu.
 */
describe("the reply form", () => {
  beforeEach(() => vi.mocked(canPerson).mockResolvedValue(false));

  it("offers a reply to the address the request left", async () => {
    await renderPage();
    expect(screen.getByText(staff("requests.replyForm.open"))).toBeInTheDocument();
    const box = screen.getByLabelText(/Your reply/);
    expect(box.getAttribute("maxlength")).toBe("1000");
    expect(screen.getByText("Goes to priya@example.test by email.")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: staff("requests.replyForm.send") }),
    ).toBeInTheDocument();
  });

  it("offers no form for a request with no address and no readable number", async () => {
    vi.mocked(listOpenDateInterests).mockResolvedValue(
      openPage([{ ...REQUEST, email: null, phone: "ask at the hotel" }]),
    );
    await renderPage();
    expect(screen.getAllByText("Priya Sharma").length).toBeGreaterThan(0);
    expect(screen.queryByText(staff("requests.replyForm.open"))).toBeNull();
  });

  it("says a reply went at the top, and one that did not under its own row", async () => {
    await renderPage({ notice: "reply-sent" });
    expect(screen.getByText(staff("requests.replyNotice.sent"))).toBeInTheDocument();
    cleanup();

    await renderPage({ notice: "reply-failed", request: REQUEST.id });
    const alert = screen.getByText(/That reply didn’t send/);
    expect(alert.closest("details")?.hasAttribute("open")).toBe(true);
  });

  it("names a replied request under Done", async () => {
    vi.mocked(listClosedDateInterests).mockResolvedValue([
      { ...REQUEST, closedAt: new Date("2026-10-14T15:00:00Z"), closedAs: "replied" },
    ]);
    await renderPage();
    expect(screen.getByText(/Replied Wed, Oct\s14/)).toBeInTheDocument();
  });
});

/**
 * **Date requests switched off** (the Features page): the tab is gone, and a
 * direct URL lands on the inbox with no error, unless a course page's inquiry
 * still waits here (those are not part of the switch).
 */
describe("with date requests switched off", () => {
  function switchedOff() {
    signInAtFakeGate("captain", {
      personId: "staff",
      shop: {
        id: SHOP_ID,
        slug: "blue-mantis",
        defaultLocale: "en-US",
        timezone: "America/New_York",
        crewScheduleEnabled: true,
        dateRequestsEnabled: false,
        diversPerDivemaster: 6,
        name: "Blue Mantis Divers",
      },
    });
  }

  it("redirects to the inbox when nothing waits", async () => {
    switchedOff();
    vi.mocked(countWaitingDateInterests).mockResolvedValue(0);
    expect(await redirectedTo(renderPage)).toBe("/shop/blue-mantis/inbox");
  });

  it("still opens while a course inquiry waits", async () => {
    switchedOff();
    vi.mocked(countWaitingDateInterests).mockResolvedValue(1);
    vi.mocked(canPerson).mockResolvedValue(false);
    await renderPage();
    expect(screen.getAllByText("Priya Sharma").length).toBeGreaterThan(0);
  });
});
