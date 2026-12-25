// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { PlatformComponent } from "@/features/platform/platform-status";
import { diverTranslator } from "@/i18n/messages";
import { DEFAULT_DIVER_LOCALE } from "@/i18n/settings";
import { StatusReport, StatusReportFallback } from "./StatusReport";

const diver = diverTranslator("en-US");

afterEach(cleanup);

const HEALTHY: PlatformComponent[] = [
  { id: "serving", state: "up" },
  { id: "database", state: "up" },
];

const DB_GONE: PlatformComponent[] = [
  { id: "serving", state: "up" },
  { id: "database", state: "down" },
];

function renderReport(
  status: Parameters<typeof StatusReport>[0]["status"],
  components: PlatformComponent[],
) {
  render(
    <StatusReport
      locale={DEFAULT_DIVER_LOCALE}
      status={status}
      components={components}
      checkedAt="Sep 7, 3:04 PM UTC"
      supportEmail="support@dive.day"
    />,
  );
}

/**
 * The page is one sentence and two rows, so what is worth pinning is not the layout but the
 * honesty: that a failed dependency is *said*, that the timestamp is on the page, and that neither
 * is a colour a reader has to decode.
 */
describe("StatusReport", () => {
  it("answers the question in the heading when everything is up", () => {
    renderReport("ok", HEALTHY);

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      diver("marketing.status.headline.ok"),
    );
  });

  it("says the app is serving and the database is not, rather than one blended verdict", () => {
    // The failure the page exists for.
    renderReport("degraded", DB_GONE);

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      diver("marketing.status.headline.degraded"),
    );
    const rows = screen.getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent(diver("marketing.status.component.serving"));
    expect(rows[0]).toHaveTextContent(diver("marketing.status.state.up"));
    expect(rows[1]).toHaveTextContent(diver("marketing.status.component.database"));
    expect(rows[1]).toHaveTextContent(diver("marketing.status.state.down"));
  });

  it("states when it checked, in words rather than in a fresh-looking layout", () => {
    renderReport("ok", HEALTHY);
    expect(screen.getByText("Last checked Sep 7, 3:04 PM UTC.")).toBeInTheDocument();
  });

  it("carries the state in the row's text, never in color alone", () => {
    renderReport("degraded", DB_GONE);
    // Every drawn mark is aria-hidden; the words are what assistive technology
    // and a monochrome print both read.
    for (const mark of document.querySelectorAll("svg")) {
      expect(mark).toHaveAttribute("aria-hidden", "true");
    }
    expect(screen.getByText(diver("marketing.status.state.down"))).toBeInTheDocument();
  });

  it("tells a reader where to write when the page and their experience disagree", () => {
    renderReport("ok", HEALTHY);
    expect(screen.getByText(/support@dive\.day/)).toBeInTheDocument();
  });
});

const tokens = (element: Element | null | undefined) => [...(element?.classList ?? [])];
/** Every padding utility in a class list, variants included (`p-4`, `sm:p-5`, `first:pt-0`). */
const paddings = (element: Element | null | undefined) =>
  tokens(element).filter((token) => /^(?:[\w-]+:)*p[xytbse]?-/.test(token));

/** **Each component's words sit in the middle of their row**. */
describe("the component list", () => {
  it("pads every row the same above and below, inside a card that pads nothing", () => {
    renderReport("degraded", DB_GONE);
    const rows = screen.getAllByRole("listitem");
    const list = rows[0]?.parentElement;
    expect(paddings(list?.parentElement)).toEqual([]);
    expect(list).toHaveClass("divide-y", "px-4", "sm:px-5");
    for (const row of rows) expect(paddings(row)).toEqual(["py-3.5"]);
  });
});

/** **The fallback is the report's shape, line for line**. */
describe("StatusReportFallback", () => {
  function renderBoth() {
    renderReport("ok", HEALTHY);
    const rows = screen.getAllByRole("listitem");
    const shown = { list: rows[0]?.parentElement, rows };
    const { container } = render(<StatusReportFallback />);
    const list = fallbackList(container);
    return { shown, fallback: { list, rows: Array.from(list?.children ?? []) } };
  }

  /** The column's fourth box is the card; the list is all it holds. */
  const fallbackList = (container: Element) =>
    container.querySelector("main > div")?.children[3]?.firstElementChild;

  it("draws the report's own card, list and rows", () => {
    const { shown, fallback } = renderBoth();
    expect(tokens(fallback.list?.parentElement)).toEqual(tokens(shown.list?.parentElement));
    expect(tokens(fallback.list)).toEqual(tokens(shown.list));
    expect(fallback.rows).toHaveLength(shown.rows.length);
    for (const row of fallback.rows) expect(tokens(row)).toEqual(tokens(shown.rows[0]));
  });

  it("draws every line as a line box of its words' type, the contact line at its wrap", () => {
    const { container } = render(<StatusReportFallback />);
    const column = container.querySelector("main > div");
    const [eyebrow, heading, checked] = Array.from(column?.children ?? []);
    expect(eyebrow).toHaveClass("h-lh", "text-sm");
    expect(heading).toHaveClass("h-lh", "text-3xl");
    expect(checked).toHaveClass("h-lh", "text-sm");
    const rows = Array.from(fallbackList(container)?.children ?? []);
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row.firstElementChild).toHaveClass("h-lh", "text-base");
    const contact = Array.from(column?.lastElementChild?.children ?? []);
    expect(contact).toHaveLength(3);
    for (const line of contact) expect(line).toHaveClass("h-lh", "text-sm");
    expect(contact.filter((line) => line.classList.contains("sm:hidden"))).toHaveLength(1);
  });
});
