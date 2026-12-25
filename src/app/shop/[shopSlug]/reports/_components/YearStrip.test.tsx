// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { summarizeShopYear } from "@/features/reports/shop-year";
import { staffTranslator } from "@/i18n/staff-messages";
import { instance } from "@/test/narrow";
import { YearStrip } from "./YearStrip";

const staff = staffTranslator("en-US");

afterEach(cleanup);

/** A short year whose last day is today, so today's square is in the strip. */
const YEAR = summarizeShopYear({
  year: 2026,
  startsOn: "2026-01-01",
  endsOn: "2026-12-31",
  firstDay: "2026-01-01",
  lastDay: "2026-02-10",
  openedThisYear: false,
  today: "2026-02-10",
  divers: 8,
  monthDivers: [{ month: "2026-02", divers: 8 }],
  days: [{ day: "2026-02-10", boats: 1, divers: 8, aboard: 8, seats: 10 }],
  boats: [{ name: "Manta", days: 1 }],
  sites: [],
});

const WORDS = { t: staffTranslator("en-US"), locale: "en-US", firstDay: "2026-01-01" };

const MONTHS = [
  { key: "2026-01", label: "Jan", column: 1, href: "/shop/blue-mantis/reports?month=2026-01" },
  { key: "2026-02", label: "Feb", column: 5, href: "/shop/blue-mantis/reports?month=2026-02" },
];

/** A link drawn in the strip's own row, not in the phone's chip row. */
const inStrip = (link: HTMLElement) => link.closest("ul") === null;

function renderStrip(months: Parameters<typeof YearStrip>[0]["months"] = []) {
  return render(<YearStrip cells={YEAR.strip} months={months} titles={WORDS} />);
}

describe("YearStrip", () => {
  /**
   * **Today's outline is drawn inside its square.** It was a 2px outline at a 1px offset in a grid
   * whose gutter is 3px, so the ring filled the whole gutter, sat against the square above it and
   * ran 2px past the grid's edge at 1280.
   */
  it("insets today's outline inside its own square, thinner on a phone", () => {
    const { container } = renderStrip();
    const outlined = [...container.querySelectorAll("span")].filter((cell) =>
      [...cell.classList].some((token) => token.includes("outline-offset")),
    );
    expect(outlined).toHaveLength(1);
    const [today] = outlined;
    expect(today).toHaveAttribute("title", "Feb\u00a010, 2026 · 8 divers on 1 boat");
    expect(today).toHaveClass("outline-2", "-outline-offset-2");
    expect(today).toHaveClass("max-sm:outline-1", "max-sm:-outline-offset-1");
    // Never an offset that pushes the ring out into the gutter.
    expect([...today.classList].filter((token) => /(^|:)outline-offset-/.test(token))).toEqual([]);
  });

  /**
   * **Every month is one tap away**. The month picker went, so last
   * March from October was seven taps on the arrow; each label above the strip
   * is a link to its own month, as wide as its weeks and 44px tall.
   */
  it("links each month to that month's report, spanning its own weeks", () => {
    renderStrip(MONTHS);
    const nav = screen.getByRole("navigation", { name: staff("reports.chooseMonth") });
    expect(nav).not.toHaveAttribute("aria-hidden");
    const [jan] = screen.getAllByRole("link", { name: "Jan" }).filter(inStrip);
    expect(jan).toHaveAttribute("href", "/shop/blue-mantis/reports?month=2026-01");
    expect(jan?.style.gridColumn).toBe("1 / 5");
    expect(jan).toHaveClass("min-h-11");
    const [feb] = screen.getAllByRole("link", { name: "Feb" }).filter(inStrip);
    // The last month runs to the strip's edge.
    expect(feb?.style.gridColumn).toBe(`5 / ${Math.ceil(YEAR.strip.length / 7) + 1}`);
  });

  /**
   * **On a phone the months are chips a thumb can hit**. The weeks a label spans are about 33px
   * across 390px, under the 44px floor, so below `sm` a row of chips lists the same months with the
   * same destinations, each at least 44 by 44px, and the strip's labels are words, not links.
   */
  it("lists every month as a 44px chip on a phone, to the same reports", () => {
    renderStrip(MONTHS);
    const links = screen.getAllByRole("link");
    const chips = links.filter((link) => !inStrip(link));
    expect(chips.map((chip) => chip.textContent)).toEqual(MONTHS.map((month) => month.label));
    expect(chips.map((chip) => chip.getAttribute("href"))).toEqual(
      MONTHS.map((month) => month.href),
    );
    expect(links.filter(inStrip).map((link) => link.getAttribute("href"))).toEqual(
      chips.map((chip) => chip.getAttribute("href")),
    );
    for (const chip of chips) expect(chip).toHaveClass("min-h-11", "min-w-11");
    // The chip row is phone-only, and the strip's links are desktop-only: no
    // width shows a 33px link next to a 44px one for the same month.
    expect(chips[0]?.closest("ul")).toHaveClass("sm:hidden");
    for (const link of links.filter(inStrip)) expect(link).toHaveClass("max-sm:hidden");
  });
  /**
   * **The month is one row of its days**: no padding squares, no week rows and no month doors, and
   * the row is as wide as the whole month so a month still running keeps its squares' size.
   */
  it("draws a month as one row as wide as the month, with no padding and no months", () => {
    const month = summarizeShopYear({
      year: 2026,
      startsOn: "2026-04-01",
      endsOn: "2026-04-30",
      firstDay: "2026-04-01",
      lastDay: "2026-04-10",
      openedThisYear: false,
      today: "2026-04-10",
      divers: 8,
      monthDivers: [{ month: "2026-04", divers: 8 }],
      days: [{ day: "2026-04-10", boats: 1, divers: 8, aboard: 8, seats: 10 }],
      boats: [],
      sites: [],
    });
    const { container } = render(
      <YearStrip cells={month.strip} titles={WORDS} row={{ days: 30 }} />,
    );
    const grid = instance(container.firstElementChild, HTMLElement);
    // Compare CSS semantics, not the DOM serializer's spelling of zero lengths.
    expect(grid).toHaveStyle({ gridTemplateColumns: "repeat(30, minmax(0, 1fr))" });
    expect(grid).toHaveAttribute("aria-hidden", "true");
    // April 1 (a Wednesday) to today, every one a day: padding is the weeks' shape only.
    const squares = [...grid.querySelectorAll("span")];
    expect(squares.map((square) => square.getAttribute("title"))).toEqual(
      Array.from({ length: 30 }, (_, index) => {
        if (index < 9) return `Apr\u00a0${index + 1}, 2026 · no boats`;
        if (index === 9) return "Apr\u00a010, 2026 · 8 divers on 1 boat";
        return `Apr\u00a0${index + 1}, 2026 · upcoming day`;
      }),
    );
    expect(screen.queryByRole("navigation")).toBeNull();
  });
});
