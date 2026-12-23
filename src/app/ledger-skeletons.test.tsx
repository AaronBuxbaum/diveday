// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { BookingStoryRow } from "@/components/person/rows";
import { ReviewLedger } from "@/components/ShopReviews";
import { buttonClass } from "@/components/ui/button";
import { sectionCardClass } from "@/components/ui/card";
import { LedgerRow, ledgerRowBoxClass } from "@/components/ui/ledger";
import { diverTranslator } from "@/i18n/messages";
import { staffTranslator } from "@/i18n/staff-messages";
import { instance } from "@/test/narrow";
import PublicReviewsLoading from "./s/[shopSlug]/reviews/loading";
import PublicSiteLoading from "./s/[shopSlug]/sites/[siteSlug]/loading";
import InboxLoading from "./shop/[shopSlug]/(inbox-section)/inbox/loading";
import RequestsLoading from "./shop/[shopSlug]/(inbox-section)/requests/loading";
import StaffReviewsLoading from "./shop/[shopSlug]/(inbox-section)/reviews/loading";
import CoursesLoading from "./shop/[shopSlug]/courses/loading";
import DiveSitesLoading from "./shop/[shopSlug]/dive-sites/loading";
import { DiverFileGroupDisclosure } from "./shop/[shopSlug]/divers/[personId]/_components/DiverFileGroupDisclosure";
import DiverProfileLoading from "./shop/[shopSlug]/divers/[personId]/loading";
import DiversLoading from "./shop/[shopSlug]/divers/loading";
import { SignatureLog } from "./shop/[shopSlug]/divers/waivers/_components/SignatureLog";
import WaiversLoading from "./shop/[shopSlug]/divers/waivers/loading";
import GearLoading from "./shop/[shopSlug]/gear/loading";
import TodayLoading from "./shop/[shopSlug]/loading";
import { OrdersLedger } from "./shop/[shopSlug]/orders/_components/OrdersLedger";
import OrdersLoading from "./shop/[shopSlug]/orders/loading";
import PromosLoading from "./shop/[shopSlug]/promos/loading";
import ReportsLoading from "./shop/[shopSlug]/reports/loading";
import StaffingLoading from "./shop/[shopSlug]/staffing/loading";

afterEach(cleanup);

/** **A skeleton's rows sit where the loaded rows' rules will**. */
const SKELETONS: [name: string, loadedBy: string, Skeleton: ComponentType][] = [
  ["orders", "OrdersLedger", OrdersLoading],
  ["divers", "DiverList", DiversLoading],
  ["diver record", "DiverStory's BookingStoryRow", DiverProfileLoading],
  ["gear", "GearRegisterLedger", GearLoading],
  ["courses", "CourseRoster", CoursesLoading],
  ["inbox", "InboxRow", InboxLoading],
  ["dive sites", "SiteLibraryLedger", DiveSitesLoading],
  ["reports", "DepartureLedger", ReportsLoading],
  ["promos", "PromoLedger", PromosLoading],
  ["requests", "RequestLedgerRow", RequestsLoading],
  ["signed waivers", "SignatureLog", WaiversLoading],
  ["staffing", "StaffingWeek", StaffingLoading],
  ["staff reviews", "ReviewLedgerRow", StaffReviewsLoading],
  ["Today", "DaySpine's station rows", TodayLoading],
  ["public dive site", "the site's departures", PublicSiteLoading],
  ["public reviews", "ShopReviews", PublicReviewsLoading],
];

/** **A public review stands in the 16px its skeleton draws** (class 11). */
describe("the public reviews' rows", () => {
  it("keep the vertical inset their loading skeleton draws", () => {
    const inset = (element: Element | null) =>
      [...(element?.classList ?? [])].filter((token) => /^p[ytb]-/.test(token));
    const { container } = render(
      <ReviewLedger
        reviews={[
          {
            id: "review-1",
            rating: 5,
            comment: "The swim-throughs were the best of the week.",
            isStandout: false,
            reviewer: "Priya",
            tripTitle: "Two-Tank Reef",
            divedAt: new Date("2026-08-26T12:00:00Z"),
            publishedAt: new Date("2026-08-26T18:00:00Z"),
            reply: null,
          },
        ]}
        locale="en-US"
        timezone="America/New_York"
        t={diverTranslator("en-US")}
      />,
    );
    const loaded = inset(container.querySelector("li"));
    expect(loaded).toEqual(["py-4"]);
    cleanup();
    const skeleton = render(<PublicReviewsLoading />).container;
    const rows = [...skeleton.querySelectorAll("*")].filter((element) =>
      element.classList.contains("last:border-b"),
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(inset(row)).toEqual(loaded);
  });

  /** **The archive's skeleton stands the page's own lines**. */
  it("draws the histogram's five rows, then each review at its loaded line heights", () => {
    const { container } = render(<PublicReviewsLoading />);
    const histogram = container.querySelector("[data-histogram]");
    expect(histogram).toHaveClass("mt-4", "max-w-sm", "gap-1.5");
    expect(histogram?.children).toHaveLength(5);
    for (const bar of histogram?.children ?? []) expect(bar).toHaveClass("h-5");

    const firstRow = [...container.querySelectorAll("*")].find((element) =>
      element.classList.contains("last:border-b"),
    );
    // Between the aggregate and the first review, as the page draws it.
    expect(histogram?.compareDocumentPosition(instance(firstRow, Node))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    const heights = (element: Element) =>
      [...element.classList].filter((token) => /^(?:mt-|h-|sm:hidden$)/.test(token)).join(" ");
    const [stars, quote, byline] = [...(firstRow?.children ?? [])];
    expect(heights(stars)).toBe("h-6");
    expect(heights(quote)).toBe("mt-1.5");
    expect([...quote.children].map(heights)).toEqual(["h-6", "h-6 sm:hidden"]);
    expect(heights(byline)).toBe("mt-1.5 h-5");
  });
});

/** **A diver's record lands on its skeleton's shapes**. */
describe("the diver record's skeleton", () => {
  const box = (element: Element | null | undefined, pattern: RegExp) =>
    [...(element?.classList ?? [])].filter((token) => pattern.test(token)).sort();

  it("draws the file as the doors the record renders, and no card", () => {
    const loaded = render(
      <DiverFileGroupDisclosure id="notes" label="Diver notes" summary="1 note">
        <p>Note body</p>
      </DiverFileGroupDisclosure>,
    ).container;
    // The rule is the group's (one list, shared hairlines); the height is the summary's.
    const rule = /^(?:border-[bty]|border-border|first:border-t|-mx-2|px-2)$/;
    const height = /^(?:min-h-\d+|p[ytb]-\d)$/;
    const loadedDoor = [
      ...box(loaded.querySelector("section"), rule),
      ...box(loaded.querySelector("summary"), height),
    ].sort();
    expect(loadedDoor).toEqual(
      ["-mx-2", "border-b", "border-border", "first:border-t", "min-h-13", "px-2", "py-3"].sort(),
    );
    cleanup();

    const { container } = render(<DiverProfileLoading />);
    expect(container.querySelectorAll(".rounded-panel")).toHaveLength(0);
    const doors = container.querySelectorAll(".border-b");
    // Seven doors: details, certifications, waiver, gear, the bench (ADR
    // 20261008-gear-work-orders), notes, activity.
    expect(doors).toHaveLength(7);
    for (const skeleton of doors) {
      expect([...box(skeleton, rule), ...box(skeleton, height)].sort()).toEqual(loadedDoor);
    }
  });

  // One act: Add a booking.
  it("draws the one act at the md button's 48px", () => {
    expect(buttonClass().split(" ")).toContain("min-h-12");
    const { container } = render(<DiverProfileLoading />);
    const acts = container.querySelectorAll(".rounded-lg");
    expect(acts).toHaveLength(1);
    for (const act of acts) expect(act).toHaveClass("h-12");
  });

  it("draws the story's rows at the loaded rows' inset", () => {
    const loaded = render(
      <ul>
        <BookingStoryRow
          t={staffTranslator("en-US")}
          date="Tue, Jul 21"
          title="Two-Tank Reef"
          meta="2:30 PM"
          href="/shop/blue-mantis/trips/trip-1"
        />
      </ul>,
    ).container.querySelector("li");
    const inset = /^p[ytb]-/;
    expect(box(loaded, inset)).toEqual(["py-3"]);
    cleanup();

    const { container } = render(<DiverProfileLoading />);
    const rows = [...container.querySelectorAll("*")].filter((element) =>
      element.classList.contains("last:border-b"),
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(box(row, inset)).toEqual(box(loaded, inset));
  });
});

/** **The roster lands on its skeleton's shapes**. */
describe("the diver roster's skeleton", () => {
  const box = (element: Element | null | undefined, pattern: RegExp) =>
    [...(element?.classList ?? [])].filter((token) => pattern.test(token)).sort();

  it("keeps the view chips to one row on a phone, wrapping from sm like FilterChips", () => {
    const { container } = render(<DiversLoading />);
    const chips = container.querySelector(".rounded-full")?.parentElement;
    expect(chips).toHaveClass("max-sm:overflow-hidden", "sm:flex-wrap");
    expect(chips).not.toHaveClass("flex-wrap");
  });

  it("draws the md search box and the Add diver beside it at 48px", () => {
    const { container } = render(<DiversLoading />);
    const bars = container.querySelectorAll(".rounded-lg");
    expect(bars).toHaveLength(2);
    for (const bar of bars) expect(bar).toHaveClass("h-12");
  });

  it("draws every row at a LedgerRow's floor and inset", () => {
    const loaded = render(
      <ul>
        <LedgerRow href="/shop/blue-mantis/divers/person-2" linkLabel="Mira Castellanos">
          Mira Castellanos
        </LedgerRow>
      </ul>,
    ).container.querySelector("li");
    const shape = /^(?:min-h-|p[ytb]-)/;
    expect(box(loaded, shape)).toEqual(["min-h-13", "py-2"]);
    cleanup();

    const { container } = render(<DiversLoading />);
    const rows = [...container.querySelectorAll("*")].filter((element) =>
      element.classList.contains("last:border-b"),
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(box(row, shape)).toEqual(box(loaded, shape));
  });
});

/** The row floor (`min-h-*`) a loaded `LedgerRow` of `size` draws. */
function loadedRowFloor(size: "md" | "lg" = "md"): string {
  const { container } = render(
    <ul>
      <LedgerRow size={size}>x</LedgerRow>
    </ul>,
  );
  const floor = [...(container.querySelector("li")?.classList ?? [])].find((token) =>
    token.startsWith("min-h-"),
  );
  cleanup();
  return floor ?? "";
}

function hairlineRows(container: HTMLElement): Element[] {
  return [...container.querySelectorAll("*")].filter((element) =>
    element.classList.contains("last:border-b"),
  );
}

/** **The register's skeleton is the register's height**. */
describe("the gear register's skeleton", () => {
  it("draws every row at the loaded row's floor", () => {
    const floor = loadedRowFloor();
    const rows = hairlineRows(render(<GearLoading />).container);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row).toHaveClass(floor);
  });

  it("draws no act on the on-the-wall rows, whose only trailing mark is the door's chevron", () => {
    const { container } = render(<GearLoading />);
    const groups = container.querySelectorAll(".animate-pulse > div:last-child > div");
    expect(groups).toHaveLength(2);
    const wallRows = hairlineRows(instance(groups[1], HTMLElement));
    expect(wallRows.length).toBeGreaterThan(0);
    for (const row of wallRows) expect(row.querySelector(".rounded-lg")).toBeNull();
    for (const row of hairlineRows(instance(groups[0], HTMLElement))) {
      expect(row.querySelector(".rounded-lg")).not.toBeNull();
    }
  });

  it("lays its chips out as FilterChips does: one scrolling line on a phone, wrapping from sm", () => {
    const { container } = render(<GearLoading />);
    const band = container.querySelector(".rounded-full")?.parentElement;
    expect(band).toHaveClass("flex", "gap-2", "max-sm:overflow-hidden", "sm:flex-wrap");
    expect(band).not.toHaveClass("flex-wrap");
    // A shop's full register: All, nine kinds and the service-due view, which
    // wrap to a second line at 1280 as the loaded band does.
    expect(band?.children).toHaveLength(11);
  });
});

/** **Staff reviews' skeleton rows are the review row's stack**. */
describe("the staff reviews' skeleton", () => {
  it("draws each row as ReviewLedgerRow's LedgerRow: stacked, 12px inset, the row floor", () => {
    const floor = loadedRowFloor();
    const rows = hairlineRows(render(<StaffReviewsLoading />).container);
    expect(rows).toHaveLength(6);
    for (const row of rows) {
      expect(row).toHaveClass(floor, "py-3", "max-sm:flex-wrap");
      expect(row).not.toHaveClass("h-20");
      expect(row).not.toHaveClass("h-14");
    }
  });

  it("stacks stars, quote and meta, the waiting quote at the 16px type it is set in", () => {
    const rows = hairlineRows(render(<StaffReviewsLoading />).container);
    const stack = (row: Element) =>
      [...(row.firstElementChild?.children ?? [])].map((bar) =>
        [...bar.classList].filter((token) => /^(h|mt)-/.test(token)).join(" "),
      );
    expect(stack(rows[0])).toEqual(["h-6", "mt-1 h-6", "mt-1 h-4"]);
    expect(stack(rows[5])).toEqual(["h-6", "mt-1 h-5", "mt-1 h-4"]);
  });

  it("stands in for the row's act with a 44px bar that drops to its own line on a phone", () => {
    const rows = hairlineRows(render(<StaffReviewsLoading />).container);
    for (const row of rows) {
      const act = row.lastElementChild;
      expect(act).toHaveClass("max-sm:basis-full", "max-sm:justify-end");
      expect(act?.firstElementChild).toHaveClass("h-11");
    }
  });
});

/** **The orders skeleton's rows are as tall as the rows they stand in for**. */
describe("the orders skeleton's rows", () => {
  it("are the height of the LedgerRow they stand in for, on a phone and from sm", () => {
    const loaded = render(
      <ul>
        <LedgerRow>Amara Osei</LedgerRow>
      </ul>,
    ).container.querySelector("li");
    const floor = [...(loaded?.classList ?? [])].find((token) => /^min-h-\d+$/.test(token));
    expect(floor).toBeDefined();
    cleanup();
    const rows = [...render(<OrdersLoading />).container.querySelectorAll("*")].filter((element) =>
      element.classList.contains("last:border-b"),
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row).toHaveClass(`sm:${floor}`.replace("min-", ""));
      expect(row).toHaveClass("h-16.75");
    }
  });

  /**
   * A day's header is `GroupLabel`'s one `text-xs` line, 16px, and its rows start the list's
   * `mt-2.5` under it: 26px.
   */
  it("stands each day's header in the loaded label's line and the list's gap", () => {
    render(
      <OrdersLedger
        days={[
          {
            key: "2026-08-27",
            label: "Today · Thu, Aug 27",
            meta: "1 order · $60.00",
            rows: [
              {
                id: "order-1",
                href: "/shop/blue-mantis/orders/order-1",
                linkLabel: "Amara Osei, $60.00",
                diver: "Amara Osei",
                detail: "Two-Tank Reef",
                status: null,
                amount: "$60.00",
              },
            ],
          },
        ]}
      />,
    );
    const listGap = [...(document.querySelector("ul")?.classList ?? [])].find((token) =>
      /^mt-/.test(token),
    );
    expect(listGap).toBeDefined();
    cleanup();
    const pulse = render(<OrdersLoading />).container.querySelector(".animate-pulse");
    const headers = [...(pulse?.querySelectorAll("*") ?? [])]
      .filter((element) => element.nextElementSibling?.classList.contains("last:border-b"))
      .filter((element) => !element.classList.contains("last:border-b"));
    expect(headers).toHaveLength(2);
    for (const header of headers) {
      expect(header).toHaveClass("h-4", `${listGap}`.replace(/^mt-/, "mb-"));
      expect(header).not.toHaveClass("pb-2");
    }
  });
});

describe("a loading skeleton standing in for ledger rows", () => {
  it.each(SKELETONS)(
    "draws every %s hairline row on the ledger box its loaded list (%s) draws",
    (_name, _loadedBy, Skeleton) => {
      const { container } = render(<Skeleton />);
      const rows = [...container.querySelectorAll("*")].filter((element) =>
        element.classList.contains("last:border-b"),
      );
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        expect(row).toHaveClass(...ledgerRowBoxClass.split(" "));
      }
    },
  );
});

/** **The waivers skeleton draws the page the log lands on** (class 11). */
describe("the signed waivers skeleton", () => {
  it("draws no editor card: the release is set up in Settings", () => {
    const { container } = render(<WaiversLoading />);
    const card = sectionCardClass({ padding: "lg" }).split(" ");
    const cards = [...container.querySelectorAll("*")].filter((element) =>
      card.every((token) => element.classList.contains(token)),
    );
    expect(cards).toHaveLength(0);
  });

  it("draws each log row with the departure on its own full-width line at every width", () => {
    // The row's height is set by these, on the summary under the rule.
    const HEIGHT = ["flex", "flex-wrap", "min-h-12.75", "gap-y-1", "py-2"];
    const loaded = render(
      <SignatureLog
        entries={[
          {
            id: "signed-1",
            personId: "person-1",
            personName: "Grace Mensah",
            signatureMethod: "typed_name",
            recorderName: null,
            recordedAt: null,
            templateTitle: "Shop Release",
            tripId: "trip-1",
            tripTitle: "Two-Tank Reef",
            tripStartsAt: new Date("2026-08-27T11:00:00Z"),
            status: "completed",
            signedAt: new Date("2026-08-28T02:41:00Z"),
            templateVersion: 4,
            guardian: null,
            integrity: "valid",
            flaggedPrompts: [],
            medicalClearedAt: null,
            medicalClearanceDeclinedAt: null,
          },
        ]}
        shopSlug="blue-mantis"
        locale="en-US"
        timezone="America/Cancun"
        t={staffTranslator("en-US")}
      />,
    ).container;
    const summary = loaded.querySelector("summary");
    expect(summary).toHaveClass(...HEIGHT);
    const [name, trip] = [...(summary?.children ?? [])];
    expect(name).toHaveClass("min-w-0", "flex-1", "break-words");
    expect(trip).toHaveClass("order-last", "basis-full", "min-w-0", "break-words");
    cleanup();

    const { container } = render(<WaiversLoading />);
    const rows = [...container.querySelectorAll("*")].filter((element) =>
      element.classList.contains("last:border-b"),
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      // The rule is the row's box; the height is the summary-shaped box in it.
      expect(row.children).toHaveLength(1);
      expect(row).not.toHaveClass("h-13");
      expect(row).not.toHaveClass("min-h-13");
      const line = row.firstElementChild;
      expect(line).toHaveClass(...HEIGHT);
      expect(line).not.toHaveClass("h-13");
      const [nameBar, tripBar, timeBar] = [...(line?.children ?? [])];
      // The name's 24px line fills the space before the time at every width.
      expect(nameBar).toHaveClass("h-4", "my-1", "min-w-0", "flex-1");
      // The departure reserves its own 20px `text-sm` line at every width.
      expect(tripBar).toHaveClass("h-4", "my-0.5", "min-w-0", "order-last", "basis-full");
      expect(timeBar).toHaveClass("h-4", "shrink-0");
    }
  });
});
