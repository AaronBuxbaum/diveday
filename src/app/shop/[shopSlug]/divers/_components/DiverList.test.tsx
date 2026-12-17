// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DiverFilter, DiverSort } from "@/features/people/divers/roster";
import { staffTranslator } from "@/i18n/staff-messages";

// The list drives the URL as you type, so it reaches for the app router.
const replace = vi.fn();
const push = vi.fn();
vi.mock("next/navigation", () => ({
  usePathname: () => "/shop/blue-mantis/divers",
  useRouter: () => ({
    replace: (...args: unknown[]) => replace(...args),
    push: (...args: unknown[]) => push(...args),
  }),
}));

import { DiverList, type RosterRow } from "./DiverList";

afterEach(cleanup);
beforeEach(() => {
  replace.mockClear();
  push.mockClear();
});

const t = staffTranslator("en-US");

/** One live diver, so a test can tap the row the roster is made of. */
function rosterRow(overrides: Partial<RosterRow> = {}): RosterRow {
  return {
    personId: "person-2",
    fullName: "Mira Castellanos",
    photoPath: null,
    href: "/shop/blue-mantis/divers/person-2",
    letter: "M",
    badges: [],
    fact: null,
    ...overrides,
  };
}

const copy = {
  addDiverLabel: t("divers.list.addDiverAction"),
  viewAllDivers: t("divers.list.viewAllDivers"),
  viewDivingToday: t("divers.list.viewDivingToday"),
  viewNeedsAttention: t("divers.list.viewNeedsAttention"),
  viewMissingContact: t("divers.list.viewMissingContact"),
  viewNotBack: t("divers.list.viewNotBack"),
  viewLapsedRegulars: t("divers.list.viewLapsedRegulars"),
  lastDivedGroup: t("divers.list.lastDivedGroup"),
  viewRemoved: t("divers.list.viewRemoved"),
  viewsAriaLabel: t("divers.list.viewsAriaLabel"),
  removedNote: t("divers.list.removedNote"),
  countLabel: t("divers.list.pagination.total", { count: 0 }),
  searchDiversLabel: t("divers.list.searchDiversLabel"),
  searchPlaceholder: t("divers.list.searchPlaceholder"),
  noDiversMatchView: t("divers.list.noDiversMatchView"),
  noDiversOnFile: t("divers.list.noDiversOnFile"),
  addOneHere: t("divers.list.addOneHere"),
  emptyShowAll: t("divers.list.emptyShowAll"),
  emptyImportBody: t("divers.list.emptyImportBody"),
  emptyImportAction: t("divers.list.emptyImportAction"),
  letterOther: t("divers.list.letterOther"),
};

function renderList({
  query = "",
  filter = "all" as DiverFilter,
  sort = "name" as DiverSort,
  importHref = "/shop/blue-mantis/settings/import" as string | null,
  rows = [] as RosterRow[],
  // Annotated because `total`'s default reads `rows`, and an inferred
  // parameter type that refers to a sibling parameter is circular to tsc.
  total = rows.length as number,
  // Owner/manager by default — the only staffer the Deleted view exists for.
  canRestore = true,
  quickAddAction = (() => {}) as ((formData: FormData) => void) | null,
  copyOverrides = {} as Partial<typeof copy>,
  // Null by default so no existing test's markup shifts; the pager arrives as
  // a rendered element in production too (it is a Server Component).
  pager = null as ReactNode,
} = {}) {
  return render(
    <DiverList
      rows={rows}
      total={total}
      shopSlug="blue-mantis"
      query={query}
      filter={filter}
      sort={sort}
      importHref={importHref}
      canRestore={canRestore}
      quickAddAction={quickAddAction}
      copy={{ ...copy, ...copyOverrides }}
      pager={pager}
    />,
  );
}

describe("DiverList search", () => {
  it("opens with the search box focused, so a staffer can just start typing", () => {
    // Check-in has done this since it shipped and the roster had not, which is the one difference
    // between two pages a staffer uses for the same reason: they arrive holding a name.
    renderList();
    expect(document.activeElement).toBe(screen.getByRole("searchbox"));
  });

  it("keeps the focus on the search box when the roster arrives filtered", () => {
    renderList({ query: "nobody" });
    expect(document.activeElement).toBe(screen.getByRole("searchbox"));
  });

  it("leaves the focus to an open add panel", () => {
    // `/divers?add=1` draws the Add-a-diver panel above the roster, and the panel takes the focus
    // for its heading (`AddPanelFocus`).
    const panel = document.createElement("section");
    panel.id = "add";
    const heading = document.createElement("h2");
    heading.tabIndex = -1;
    heading.dataset.addPanelHeading = "";
    panel.append(heading);
    document.body.append(panel);
    heading.focus();
    try {
      renderList();
      expect(document.activeElement).toBe(heading);
    } finally {
      panel.remove();
    }
  });

  it("takes the focus without moving the page under the reader", () => {
    // A plain `focus()` scrolls the box into view, and it runs when the page hydrates — by which
    // time a staffer may already have scrolled down to the pager.
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    try {
      renderList();
      expect(focus).toHaveBeenCalledWith({ preventScroll: true });
      expect(focus).not.toHaveBeenCalledWith();
    } finally {
      focus.mockRestore();
    }
  });
});

describe("DiverList empty state", () => {
  /**
   * **Day one is the state with no other door.** The empty card offers a bulk import and nothing
   * else, and the page header carries no action — so before this the roster of a shop with no
   * divers had no way to add one, because the only "Add diver" in the page mounted on the first
   * keystroke of a search over an empty roster.
   */
  it("offers the full add-a-diver form while the search box is empty", () => {
    renderList();
    expect(screen.getByText("No divers on file yet")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Add diver" })).toHaveAttribute(
      "href",
      "/shop/blue-mantis/divers?add=1",
    );
  });

  /**
   * The caller that passes no quick-add action gets no button at all — the empty-box door is the
   * same offer through a different mechanism, not a second one that outlives it.
   */
  it("offers neither door when the caller withholds the quick-add action", () => {
    renderList({ quickAddAction: null });
    expect(screen.queryByRole("link", { name: "Add diver" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add diver" })).toBeNull();
  });

  it("offers a bulk import to whoever may run one", () => {
    renderList();
    expect(screen.getByRole("link", { name: "Import your divers" })).toHaveAttribute(
      "href",
      "/shop/blue-mantis/settings/import",
    );
  });

  it("hides the import door from whoever may not — no disabled control, no explanation", () => {
    renderList({ importHref: null });
    expect(screen.queryByRole("link", { name: "Import your divers" })).toBeNull();
    expect(screen.queryByText(/spreadsheet/i)).toBeNull();
  });

  it("offers the way back out or to add the typed diver when search narrowed to nothing", () => {
    renderList({ query: "nobody" });
    expect(screen.getByText("No divers match this view")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add diver" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Show all divers" })).toHaveAttribute(
      "href",
      "/shop/blue-mantis/divers",
    );
  });

  /** **The empty card stands where the ledger would**. */
  it("starts the empty card on the ledger's own gap under the toolbar", () => {
    const topGap = (element: Element | null) =>
      [...(element?.classList ?? [])].filter((token) => /^m[ty]-/.test(token));
    renderList({ query: "nobody" });
    const card = screen.getByRole("heading", { name: "No divers match this view" }).parentElement;
    cleanup();
    renderList({ rows: [rosterRow()] });
    const ledger = screen.getByRole("list").closest(".flex-col");
    expect(topGap(ledger)).toEqual(["mt-8"]);
    expect(topGap(card)).toEqual(topGap(ledger));
  });

  /** Nothing to group when there is nothing to list — no stray letter labels. */
  it("renders no letter groups over an empty roster", () => {
    const { container } = renderList();
    expect(container.querySelectorAll("[id^='roster-letter-']")).toHaveLength(0);
    expect(screen.queryByRole("list")).toBeNull();
    // The one heading that should be there, so this cannot pass by rendering nothing at all.
    expect(screen.getByRole("heading", { name: "No divers on file yet" })).toBeInTheDocument();
  });

  /**
   * **Clearing the box swaps the door, and moves nothing.** The button used to unmount on an exit
   * animation while the search box slid back across the row to reclaim the space.
   */
  it("swaps the quick-add for the full form when the search is cleared, without moving either", () => {
    renderList({ query: "nobody" });
    const search = screen.getByRole("searchbox", { name: "Search divers" });
    expect(screen.getByRole("button", { name: "Add diver" })).toBeInTheDocument();

    fireEvent.change(search, { target: { value: "" } });
    expect(screen.queryByRole("button", { name: "Add diver" })).toBeNull();
    expect(screen.getByRole("link", { name: "Add diver" })).toHaveAttribute(
      "href",
      "/shop/blue-mantis/divers?add=1",
    );

    fireEvent.change(search, { target: { value: "Nora" } });
    expect(screen.queryByRole("link", { name: "Add diver" })).toBeNull();
    expect(screen.getByRole("button", { name: "Add diver" })).toBeInTheDocument();
  });

  /**
   * **The motion is gone from the row, not merely quiet on a phone.** `.animate-slide-in-right` /
   * `.animate-slide-out-right` slid the search box sideways to make room for a button that mounted
   * on the first keystroke.
   */
  it("leaves no horizontal travel on the search row, in the markup or the stylesheet", () => {
    const { container } = renderList({ query: "" });
    fireEvent.change(screen.getByRole("searchbox", { name: "Search divers" }), {
      target: { value: "Nora" },
    });
    expect(container.querySelectorAll("[class*='animate-slide']")).toHaveLength(0);

    // Comments stripped first: the block left where these rules stood names
    // every one of them, which is the point of leaving it there.
    const css = readFileSync(
      join(import.meta.dirname, "..", "..", "..", "..", "globals.css"),
      "utf8",
    ).replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).not.toContain("animate-slide-in-right");
    expect(css).not.toContain("animate-slide-out-right");
    expect(css).not.toContain("--quick-add-shift");
    // No phone breakpoint cutting a motion short, which is what that block was.
    expect(css).not.toMatch(/@media \(width < 40rem\)\s*\{[^}]*animation/);
  });

  /**
   * The box wore the stacked field's 44px beside a 48px `md` "Add diver": centred on one line, 2px
   * short at the top and at the bottom (the pixel probe's `mismatched-controls` cluster on the
   * roster).
   */
  it("stands the search box level with whichever Add diver door is showing", () => {
    renderList({ query: "" });
    const search = screen.getByRole("searchbox", { name: "Search divers" });
    expect(search).toHaveClass("min-h-12");
    expect(search).not.toHaveClass("min-h-11");
    expect(screen.getByRole("link", { name: "Add diver" })).toHaveClass("min-h-12", "text-base");

    fireEvent.change(search, { target: { value: "Nora" } });
    expect(screen.getByRole("button", { name: "Add diver" })).toHaveClass("min-h-12", "text-base");
  });

  it("treats a built-in view chip as narrowing too, not as an empty roster", () => {
    renderList({ filter: "needs_attention" });
    expect(screen.getByText("No divers match this view")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Show all divers" })).toBeInTheDocument();
  });
});

/** **The roster is one ledger** (ADR 20260827-people-not-lists, decision 2). */
describe("DiverList ledger", () => {
  const roster: RosterRow[] = [
    rosterRow({
      personId: "aasen",
      fullName: "Bjorn Aasen",
      href: "/shop/blue-mantis/divers/aasen",
      letter: "A",
      fact: "last aboard Wed, Aug 26",
    }),
    rosterRow({
      personId: "alvarez",
      fullName: "Diego Alvarez",
      href: "/shop/blue-mantis/divers/alvarez",
      letter: "A",
      badges: [{ tone: "warning", label: "Open balance" }],
      fact: "booked Thu, Aug 27 · 7:30 PM",
    }),
    rosterRow({
      personId: "mensah",
      fullName: "Grace Mensah",
      href: "/shop/blue-mantis/divers/mensah",
      letter: "M",
      badges: [{ tone: "danger", label: "Blocked — certification" }],
      fact: "booked Thu, Aug 27 · 7:00 AM",
    }),
  ];

  /**
   * **The slice's pin.** A diver with nothing outstanding wears no pill at all — not "Certified",
   * not "Ready", not a level.
   */
  it("carries no badge on a clear diver's row", () => {
    const { container } = renderList({ rows: [rosterRow({ fact: "last aboard Wed, Aug 26" })] });
    const row = container.querySelector("li");
    expect(row).not.toBeNull();
    expect(row?.textContent).toContain("Mira Castellanos");
    expect(row?.textContent).toContain("last aboard Wed, Aug 26");
    // `rounded-full` is the badge's own shape and the app's only pill.
    expect(
      screen.getByRole("list").querySelectorAll(".rounded-full:not([aria-hidden])"),
    ).toHaveLength(0);
  });

  it("badges the exceptional states, and every one of them carries a word", () => {
    renderList({ rows: roster });
    expect(screen.getByText("Open balance")).toBeInTheDocument();
    expect(screen.getByText("Blocked — certification")).toBeInTheDocument();
    // Two rows carry one badge each; the third carries none.
    expect(screen.getAllByText(/Open balance|Blocked — certification/)).toHaveLength(2);
  });

  /**
   * **The letter is the group's, not the row's.** A shared fact belongs to the
   * header once (ADR 20260827-clearwater-surface-language, decision 2), and
   * the groups come out of the query's own order rather than being re-sorted
   * here — see `groupByLetter` in `src/lib/people/roster-rows.ts`.
   */
  it("heads each run of names with its letter, once", () => {
    const { container } = renderList({ rows: roster });
    const labels = [...container.querySelectorAll("h2")];
    expect(labels.map((node) => node.textContent)).toEqual(["A", "M"]);
    const lists = container.querySelectorAll("ul");
    expect(lists).toHaveLength(2);
    expect(lists[0]?.querySelectorAll("li")).toHaveLength(2);
    expect(lists[1]?.querySelectorAll("li")).toHaveLength(1);
    // Each list is named by the label above it, so a screen reader hears the
    // letter before the names under it.
    expect(lists[0]?.getAttribute("aria-labelledby")).toBe(labels[0]?.id);
  });

  it("groups the names that begin with no letter under their own label", () => {
    const { container } = renderList({
      rows: [rosterRow({ personId: "mate", fullName: "1st Mate", letter: null })],
    });
    expect(container.querySelector("h2")?.textContent).toBe("#");
  });

  /**
   * **One rendering at every width.** The roster used to draw a phone card list and a desktop table
   * over the same page of divers, so every assertion about it had to say which copy it meant and
   * every diver's name existed twice in the DOM.
   */
  it("renders each diver exactly once, with the row as the door", () => {
    const { container } = renderList({ rows: roster });
    expect(container.querySelectorAll("table")).toHaveLength(0);
    expect(screen.getAllByRole("link", { name: "Bjorn Aasen" })).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Bjorn Aasen" })).toHaveAttribute(
      "href",
      "/shop/blue-mantis/divers/aasen",
    );
    expect(container.querySelectorAll("li")).toHaveLength(3);
  });

  /** The count is a fact about the list, not a status: quiet text beside the search box. */
  it("states the count quietly beside the search box, wearing no pill", () => {
    renderList({
      rows: [rosterRow()],
      total: 312,
      copyOverrides: { countLabel: "312 divers" },
    });
    const count = screen.getByText("312 divers");
    expect(count.closest(".rounded-full")).toBeNull();
    expect(screen.queryByRole("heading", { name: /People/ })).toBeNull();
  });

  /** One match and Enter goes straight to the record — the counter's fast path. */
  it("opens the only match on Enter", () => {
    renderList({ rows: [rosterRow()], total: 1, query: "Mira" });
    const input = screen.getByRole("searchbox", { name: "Search divers" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(push).toHaveBeenCalledWith("/shop/blue-mantis/divers/person-2");
  });
});

describe("DiverList roster views", () => {
  it("hides the view chips over a day-one empty roster — controls with nothing to govern", () => {
    renderList();
    expect(screen.queryByRole("navigation", { name: "Diver views" })).toBeNull();
    // Narrowed-to-nothing is a different state: the chips are how you widen
    // back out, so the row stays.
    cleanup();
    renderList({ filter: "missing_contact" });
    expect(screen.getByRole("navigation", { name: "Diver views" })).toBeInTheDocument();
  });

  it("offers the day's three questions over the roster, then the way back to a removal", () => {
    // A view chip is active so the row renders (the roster itself is empty in
    // this fixture; see the day-one test above for the hidden state).
    renderList({ filter: "diving_today" });
    const views = screen.getByRole("navigation", { name: "Diver views" });
    expect(
      [...views.querySelectorAll("a")].map((link) => [link.textContent, link.getAttribute("href")]),
    ).toEqual([
      ["All divers", "/shop/blue-mantis/divers"],
      ["Diving today", "/shop/blue-mantis/divers?filter=diving_today"],
      ["Needs you", "/shop/blue-mantis/divers?filter=needs_attention"],
      ["Missing contact", "/shop/blue-mantis/divers?filter=missing_contact"],
      // Who has not been back in a year: the list a quiet week is filled from.
      ["Not back in 12 months", "/shop/blue-mantis/divers?filter=not_back"],
      // Regulars who stopped coming: staff decide who to call.
      ["Lapsed regulars", "/shop/blue-mantis/divers?filter=lapsed_regulars"],
      // Last, and apart from the three: not a question about today, but the
      // only way to find a diver somebody removed.
      ["Deleted", "/shop/blue-mantis/divers?filter=removed"],
    ]);
    // The per-browser saved views are gone entirely — no button, no chips.
    expect(screen.queryByRole("button", { name: /save this view/i })).toBeNull();
  });

  it("hides the Deleted view from a staffer who may not restore — no chip, no explanation", () => {
    renderList({ filter: "diving_today", canRestore: false });
    const views = screen.getByRole("navigation", { name: "Diver views" });
    expect([...views.querySelectorAll("a")].map((link) => link.textContent)).toEqual([
      "All divers",
      "Diving today",
      "Needs you",
      "Missing contact",
      "Not back in 12 months",
      "Lapsed regulars",
    ]);
  });

  it("keeps the order on every chip, and files a last-dived roster under one label", () => {
    renderList({
      filter: "not_back",
      sort: "last_dived",
      rows: [rosterRow({ personId: "p-1", fullName: "Zed Last", letter: "Z" })],
    });
    const views = screen.getByRole("navigation", { name: "Diver views" });
    expect(views.querySelector("a")?.getAttribute("href")).toBe(
      "/shop/blue-mantis/divers?sort=last_dived",
    );
    expect(screen.getByRole("heading", { name: "Most recent dive first" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Z" })).toBeNull();
  });
});

describe("DiverList removed view", () => {
  const removedRows: RosterRow[] = [
    rosterRow({
      personId: "person-1",
      fullName: "Deleted Alex",
      href: "/shop/blue-mantis/divers/person-1",
      letter: "A",
    }),
  ];

  /**
   * **The shared fact is stated once, where the count would be.** Every row in this view is
   * removed, so a "Removed" pill down each of them would be that one fact at row volume (ADR
   * 20260827-clearwater-surface-language: a shared fact belongs to the header, never repeated down
   * rows at equal weight).
   */
  it("says what removal means, rather than looking like the ordinary roster", () => {
    renderList({ filter: "removed", rows: removedRows });
    expect(screen.getByText(/off every list and out of trip prep/i)).toBeInTheDocument();
    // Not the count line, and not a badge on the row either.
    expect(screen.queryByText(/^\d+ divers?$/)).toBeNull();
    expect(
      screen.getByRole("list").querySelectorAll(".rounded-full:not([aria-hidden])"),
    ).toHaveLength(0);
  });

  it("still links the row through to the diver record, which now resolves for them", () => {
    renderList({ filter: "removed", rows: removedRows });
    expect(screen.getByRole("link", { name: "Deleted Alex" })).toHaveAttribute(
      "href",
      "/shop/blue-mantis/divers/person-1",
    );
  });

  /**
   * **A row is a link, and nothing else.** The Deleted view used to hang a "Restore" off every row,
   * which put a consequential write on a list a staffer *scans* — one mis-tap away from a name they
   * were only looking for, and with none of the record's context on screen.
   */
  it("carries no buttons and no forms on a row — not even a restore", () => {
    renderList({ filter: "removed", rows: removedRows });
    const list = screen.getByRole("list");
    expect(list.querySelectorAll("button")).toHaveLength(0);
    expect(list.querySelectorAll("form")).toHaveLength(0);
  });

  it("keeps the search on when a view chip is followed", () => {
    renderList({ query: "nadia" });
    expect(screen.getByRole("link", { name: "Needs you" })).toHaveAttribute(
      "href",
      "/shop/blue-mantis/divers?q=nadia&filter=needs_attention",
    );
  });

  /**
   * The race this exists for: a keystroke sitting in the 250ms debounce was scheduled against the
   * view on screen when it was pressed, so letting it land after a chip tap replaces the URL with
   * the view just left.
   */
  it("does not let a pending search undo a view chip tapped inside the debounce window", () => {
    vi.useFakeTimers();
    try {
      renderList({ filter: "diving_today" });
      const input = screen.getByRole("searchbox", { name: "Search divers" });
      fireEvent.change(input, { target: { value: "priya" } });
      fireEvent.click(screen.getByRole("link", { name: "Needs you" }));
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(replace).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  /** The same race on the rows, which are the only links a staffer uses on the way to somewhere. */
  it("does not let a pending search undo a diver row tapped inside the debounce window", () => {
    vi.useFakeTimers();
    try {
      renderList({ rows: [rosterRow()] });
      const input = screen.getByRole("searchbox", { name: "Search divers" });

      // Type a name; the row for it is already rendered, so the staffer can
      // reach it without waiting for the search to commit.
      fireEvent.change(input, { target: { value: "Mira" } });
      const row = screen.getByRole("link", { name: "Mira Castellanos" });
      expect(row).toHaveAttribute("href", "/shop/blue-mantis/divers/person-2");
      fireEvent.click(row);

      // The record owns this navigation now.
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(replace).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  /** The third door, and the one that had no cancel at all. */
  it("does not let a pending search undo a page turn taken inside the debounce window", () => {
    vi.useFakeTimers();
    try {
      renderList({
        rows: [rosterRow()],
        total: 40,
        pager: (
          <a href="/shop/blue-mantis/divers?page=2" className="mt-8">
            Next
          </a>
        ),
      });
      const input = screen.getByRole("searchbox", { name: "Search divers" });
      fireEvent.change(input, { target: { value: "Mira" } });

      fireEvent.click(screen.getByRole("link", { name: "Next" }));

      // Page two owns this navigation.
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(replace).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * The roster wrapper renders whether or not there are rows, so the listener can no longer mount
   * against a null ref.
   */
  it("still cancels for a roster that first rendered empty", () => {
    vi.useFakeTimers();
    try {
      renderList({
        rows: [],
        pager: <a href="/shop/blue-mantis/divers?page=2">Next</a>,
      });
      const input = screen.getByRole("searchbox", { name: "Search divers" });
      fireEvent.change(input, { target: { value: "Mira" } });
      fireEvent.click(screen.getByRole("link", { name: "Next" }));
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(replace).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * The other half of the race above: after a search commits to the URL, the server render for it
   * can land *after* the staffer has already cleared the box.
   */
  it("does not resurrect a cleared search when the previous search's render lands late", () => {
    vi.useFakeTimers();
    try {
      const props = {
        rows: [],
        total: 0,
        shopSlug: "blue-mantis",
        filter: "needs_attention" as DiverFilter,
        importHref: null,
        canRestore: false,
        copy,
      };
      const view = render(<DiverList {...props} query="" />);
      const input = screen.getByRole("searchbox", { name: "Search divers" });

      // The staffer searches; the debounce fires and commits `?q=mateo` to
      // the URL. The server render for it is now in flight.
      fireEvent.change(input, { target: { value: "mateo" } });
      act(() => {
        vi.advanceTimersByTime(250);
      });
      expect(replace).toHaveBeenCalledTimes(1);

      // They clear the box before that render arrives — and then it lands,
      // as a prop change carrying the search they just abandoned.
      fireEvent.change(input, { target: { value: "" } });
      view.rerender(<DiverList {...props} query="mateo" />);

      expect(input).toHaveValue("");
      expect(screen.getByRole("link", { name: "All divers" })).toHaveAttribute(
        "href",
        "/shop/blue-mantis/divers",
      );

      // Once the pending clear lands, the sync is welcome again.
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      view.rerender(<DiverList {...props} query="nadia" />);
      expect(input).toHaveValue("nadia");
    } finally {
      vi.useRealTimers();
    }
  });
});
