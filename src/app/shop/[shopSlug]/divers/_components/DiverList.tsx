"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { EmptyState } from "@/components/EmptyState";
import { PersonAvatar } from "@/components/PersonAvatar";
import { SubmitButton } from "@/components/SubmitButton";
import { Badge } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { FilterChips } from "@/components/ui/FilterChips";
import { LedgerGroup, LedgerRow } from "@/components/ui/ledger";
import { SearchField } from "@/components/ui/search-field";
import type { DiverFilter, DiverSort } from "@/features/people/divers";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { groupByLetter } from "@/lib/people/roster-rows";

/**
 * One exceptional thing about a diver, as a pill. `danger` is a blocker — this diver cannot board
 * the departure they are on — and `warning` is a standing invoice or a possible duplicate.
 */
export type RosterBadge = { tone: "danger" | "warning"; label: string };

/**
 * **One roster row, fully resolved.** Words, dates and money are formatted by
 * the Server Component above (`page.tsx`) in the reader's locale and the
 * shop's timezone — this component is the browser half and formats nothing.
 */
export type RosterRow = {
  personId: string;
  fullName: string;
  /** The diver's picture, when they have one; initials stand in otherwise. */
  photoPath: string | null;
  href: string;
  /** The letter this name files under, or null when it starts with none. */
  letter: string | null;
  /** Exceptional only. A clear diver's row carries none — that is the design. */
  badges: RosterBadge[];
  /** The row's one quiet fact: a seat ahead, a visit behind, or provenance. */
  fact: string | null;
};

/**
 * **The roster is one ledger** — ADR 20260827-people-not-lists, decision 2.
 *
 * One composition at every width: search, the view chips, and rows grouped by
 * the initial letter they already sort by. The `sm:hidden` card list and the
 * three-column desktop table it duplicated are both gone — the roster used to
 * render every diver twice and call one of them the phone.
 *
 * Three rules the rows hold to, each pinned in `DiverList.test.tsx`:
 *
 * - **A row is a name, and the name is the door.** No avatar, no contact line,
 *   no level column. A staffer scanning a hundred names is looking for one of
 *   them, and everything else on the row was competing with it.
 * - **A badge marks the exceptional state and nothing else** (ADR
 *   20260827-clearwater-surface-language, decision 3): a blocker, a standing
 *   invoice, a possible duplicate. A clear diver's row carries none — the
 *   silence is the design, which is why the test asserts absence as hard as
 *   presence. The retired "pending review" / "to confirm" counts were the
 *   opposite reading: a badge on every row of the one view whose chip already
 *   says why they are all there.
 * - **The letter belongs to the group header, never to the rows.** One shared
 *   fact, stated once, in the app's one group-label spelling (`GroupLabel`).
 *
 * The list still drives the URL as you type — the input debounces into `?q=`
 * and the server answers with the matching page, so the roster scales to
 * thousands of records without shipping them all to the browser. Pages are
 * `?page=` links, so back/forward and sharing keep working.
 */
// length-ok: over the limit when the rule was set
export function DiverList({
  rows,
  total,
  shopSlug,
  query,
  filter,
  sort = "name",
  orderLine,
  importHref,
  canRestore,
  quickAddAction,
  pager,
}: {
  /** This page of the roster, in the query's own order. */
  rows: readonly RosterRow[];
  /** How many divers the current view holds, for the one-match Enter shortcut. */
  total: number;
  shopSlug: string;
  query: string;
  filter: DiverFilter;
  sort?: DiverSort;
  /** Sort by name or last dive, and the list's CSV: links the page builds (item 27). */
  orderLine?: React.ReactNode;
  /** Where a bulk import lives, or null when this staffer may not run one. */
  importHref: string | null;
  /**
   * Whether this staffer may restore a deleted diver — owner/manager, the same gate the removal it
   * reverses takes (H-20260724-staff-role-reach). It governs the Deleted chip alone: the view
   * exists to *find* a deleted diver, and there is nothing to find there for someone who could not
   * put them back (ADR 20260724-role-gated-surfaces-hide-not-explain).
   */
  canRestore: boolean;
  /** Quick-creates a diver by query string (name/email/phone) and redirects to edit mode. */
  quickAddAction?: ((formData: FormData) => void) | null;
  /** The roster's `<Pager>`, rendered by the Server Component above this one. */
  pager?: React.ReactNode;
}) {
  const t = useStaffTranslations();
  // The three questions the counter asks of the roster, in the order a day runs: who is on a boat
  // today, whose paperwork needs a staffer, and who still owes a safety contact.
  const VIEWS: { label: string; filter: DiverFilter }[] = [
    { label: t("divers.list.viewAllDivers"), filter: "all" },
    { label: t("divers.list.viewDivingToday"), filter: "diving_today" },
    { label: t("divers.list.viewNeedsAttention"), filter: "needs_attention" },
    { label: t("divers.list.viewMissingContact"), filter: "missing_contact" },
    { label: t("divers.list.viewNotBack"), filter: "not_back" },
    // Three dive days or more, none in a year: staff decide who to call.
    { label: t("divers.list.viewLapsedRegulars"), filter: "lapsed_regulars" },
    ...(canRestore ? [{ label: t("divers.list.viewRemoved"), filter: "removed" as const }] : []),
  ];
  const router = useRouter();
  const pathname = usePathname();
  const [typed, setTyped] = useState(query);
  // **The roster opens ready to be typed into**, focused through a ref (biome's
  // `noAutofocus`). **`preventScroll`, because this runs at hydration**: a plain
  // `focus()` threw a staffer already scrolled to the pager back to the top, and
  // the tap aimed at "Next" landed on whatever slid under it (`divers.spec.ts`).
  const searchRef = useRef<HTMLInputElement>(null);
  const quickAddFormRef = useRef<HTMLFormElement>(null);
  const rosterRef = useRef<HTMLDivElement>(null);
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Keep the input in sync when navigation (back/forward, a view chip) changes the query underneath
  // us — but never while the user is mid-debounce: the render that lands here can be the *previous*
  // search's, and syncing to it would resurrect text the user just cleared.
  // effect-ok: over the limit when the rule was set
  useEffect(() => {
    if (debounce.current) return;
    setTyped(query);
  }, [query]);
  // An open add panel (`?add=1`) owns the focus instead (`AddPanelFocus`).
  // effect-ok: over the limit when the rule was set
  useEffect(() => {
    if (document.querySelector("[data-add-panel-heading]")) return;
    searchRef.current?.focus({ preventScroll: true });
  }, []);
  // effect-ok: over the limit when the rule was set
  useEffect(() => () => clearTimeout(debounce.current ?? undefined), []);
  /**
   * One capture-phase listener over the whole roster body — the rows *and* the
   * pager — rather than an `onClick` threaded through `LedgerRow`: the
   * primitive's door is a stretched `<Link>` with no handler slot, and a click
   * anywhere in here means the staffer is leaving. That is exactly when a
   * keystroke still sitting in the debounce must not land 250ms later and
   * replace the page they just turned to, or the record they just opened, with
   * the list they just left (see `cancelPendingSearch`).
   *
   * **The pager has no other door.** `Pager` is a Server Component that arrives
   * as an element through the `pager` prop, so unlike `FilterChips` it cannot
   * take an `onNavigate`, and `hrefFor` carries no `page` — so a pending search
   * replacing the URL puts the staffer back on page one. Every other way out of
   * this surface already cancels; the pager was the one that did not.
   *
   * **Scoped to the roster body and deliberately not to the `<section>`**,
   * which also holds the search box: clicking back into your own search field
   * must not drop your own keystroke.
   *
   * A native listener on a ref rather than React's `onClickCapture`, because
   * the container is a plain `<div>`: an interaction handler on one is a
   * static-element-interaction the linter is right to ask about, and the honest
   * answer is that this is not an interaction at all — it is a timer being
   * dropped as the page unloads under the reader.
   *
   * The wrapper renders unconditionally, so this `[]`-deps effect can never
   * mount against a null ref — which it did whenever the roster first rendered
   * empty, leaving the ledger uncovered once rows arrived.
   */
  // effect-ok: over the limit when the rule was set
  useEffect(() => {
    const roster = rosterRef.current;
    if (!roster) return;
    const drop = () => {
      if (debounce.current) clearTimeout(debounce.current);
      debounce.current = null;
    };
    roster.addEventListener("click", drop, true);
    return () => roster.removeEventListener("click", drop, true);
  }, []);

  // One place builds every roster URL, so search, a view chip, and the pager all
  // carry both the text query and the active filter (never dropping one).
  const hrefFor = useCallback(
    (nextQuery: string, nextFilter: DiverFilter) => {
      const params = new URLSearchParams();
      if (nextQuery.trim()) params.set("q", nextQuery.trim());
      if (nextFilter !== "all") params.set("filter", nextFilter);
      if (sort !== "name") params.set("sort", sort);
      return params.size ? `${pathname}?${params}` : pathname;
    },
    [pathname, sort],
  );

  /** Drop any keystroke that has not reached the URL yet. */
  const cancelPendingSearch = () => {
    if (debounce.current) clearTimeout(debounce.current);
    debounce.current = null;
  };

  const search = (value: string) => {
    setTyped(value);
    cancelPendingSearch();
    // effect-ok: over the limit when the rule was set
    debounce.current = setTimeout(() => {
      // Cleared before the replace so the navigation this triggers is free to
      // sync the input again — the timer is no longer "pending" once it fires.
      debounce.current = null;
      router.replace(hrefFor(value, filter), { scroll: false });
    }, 250);
  };

  /** Enter is the fast path past whatever the debounce hasn't caught up to yet. */
  const submitSearch = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    const value = typed.trim();
    if (!value) return;
    if (typed !== query) {
      cancelPendingSearch();
      router.replace(hrefFor(typed, filter), { scroll: false });
      return;
    }
    const only = total === 1 ? rows[0] : undefined;
    if (only) {
      router.push(only.href);
      return;
    }
    quickAddFormRef.current?.requestSubmit();
  };

  /** A search box or a view chip is on, so "nothing here" is a filter result. */
  const narrowed = Boolean(query) || filter !== "all";
  /** The views row governs a roster. */
  const showViews = rows.length > 0 || narrowed;

  return (
    <section className="mt-8">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex w-full max-w-full flex-wrap items-center gap-2 sm:w-auto">
          <SearchField
            ref={searchRef}
            id="diver-search"
            label={t("divers.list.searchDiversLabel")}
            value={typed}
            onChange={(event) => search(event.target.value)}
            onKeyDown={submitSearch}
            placeholder={t("divers.list.searchPlaceholder")}
            className="min-w-0 grow basis-48 sm:w-80 sm:flex-none"
          />
          {quickAddAction ? (
            typed.trim() ? (
              <form ref={quickAddFormRef} action={quickAddAction} onSubmit={cancelPendingSearch}>
                <input type="hidden" name="query" value={typed.trim()} />
                <SubmitButton
                  pendingLabel={t("divers.list.addDiverAction")}
                  className={buttonClass({
                    variant: "primary",
                    className: "whitespace-nowrap",
                  })}
                >
                  {t("divers.list.addDiverAction")}
                </SubmitButton>
              </form>
            ) : (
              <Link
                href={`/shop/${shopSlug}/divers?add=1`}
                scroll={false}
                // Nothing is pending — the box is empty — but a timer from the text the staffer
                // just cleared could still be, and landing after this tap would put that search
                // back in the URL behind them (same reasoning as the view chips above).
                onClick={cancelPendingSearch}
                className={buttonClass({
                  variant: "primary",
                  className: "whitespace-nowrap",
                })}
              >
                {t("divers.list.addDiverAction")}
              </Link>
            )
          ) : null}
        </div>
        <p className="text-sm text-muted tabular-nums">
          {filter === "removed"
            ? t("divers.list.removedNote")
            : query
              ? t("divers.page.matchingCount", { count: total })
              : t("divers.list.pagination.total", { count: total })}
        </p>
      </div>
      {showViews ? (
        <FilterChips
          label={t("divers.list.viewsAriaLabel")}
          className="mt-3"
          // Dropped before the URL changes: a keystroke that has not reached the URL yet was
          // scheduled against the view being left, and letting it land would replace the URL with
          // that stale view (see `cancelPendingSearch`).
          onNavigate={cancelPendingSearch}
          chips={VIEWS.map((view) => ({
            key: view.filter,
            // `typed`, not `query`: the chip carries what is in the box right now, not the last
            // search that reached the URL. Built from `query` it re-applied a search the staffer
            // had just cleared but whose debounce had not landed yet.
            href: hrefFor(typed, view.filter),
            active: filter === view.filter,
            label: view.label,
          }))}
        />
      ) : null}
      <div ref={rosterRef}>
        {orderLine}
        {rows.length === 0 ? (
          <RosterEmpty
            showAllHref={narrowed ? hrefFor("", "all") : null}
            onShowAll={cancelPendingSearch}
            importHref={importHref}
          />
        ) : (
          <RosterLedger rows={rows} sort={sort} />
        )}
        {pager}
      </div>
    </section>
  );
}

function RosterEmpty({
  showAllHref,
  onShowAll,
  importHref,
}: {
  showAllHref: string | null;
  onShowAll: () => void;
  importHref: string | null;
}) {
  const t = useStaffTranslations();
  return (
    <EmptyState
      className="mt-8"
      title={showAllHref ? t("divers.list.noDiversMatchView") : t("divers.list.noDiversOnFile")}
      body={showAllHref ? null : t("divers.list.addOneHere")}
      /* Narrowed to nothing and empty on day one are different problems,
             so they get different doors: widen the view, or start the roster. */
      action={
        showAllHref ? (
          <Link
            href={showAllHref}
            scroll={false}
            // Same reasoning as the view chips: this link clears the search
            // and the view together, so a pending keystroke must not land
            // afterwards and put half of it back.
            onClick={onShowAll}
            className={buttonClass({ variant: "secondary", size: "sm" })}
          >
            {t("divers.list.emptyShowAll")}
          </Link>
        ) : importHref ? (
          <div className="flex flex-col items-center gap-2">
            <p className="max-w-md text-sm text-muted">{t("divers.list.emptyImportBody")}</p>
            <Link href={importHref} className={buttonClass({ variant: "secondary", size: "sm" })}>
              {t("divers.list.emptyImportAction")}
            </Link>
          </div>
        ) : null
      }
    />
  );
}

function RosterLedger({ rows, sort }: { rows: readonly RosterRow[]; sort: DiverSort }) {
  const t = useStaffTranslations();
  // Sorted by last dive, the letters mean nothing: one group, in the query's order.
  const groups = sort === "last_dived" ? [{ letter: null, rows: [...rows] }] : groupByLetter(rows);
  return (
    <div className="mt-8 flex flex-col gap-7">
      {groups.map((group, index) => {
        const labelId = `roster-letter-${index}`;
        return (
          <LedgerGroup
            // The index is part of the key on purpose: a collation can put
            // the same letter in two runs, and `groupByLetter` renders both
            // rather than reordering the page under the pager.
            key={labelId}
            as="h2"
            id={labelId}
            label={
              group.letter ??
              (sort === "last_dived"
                ? t("divers.list.lastDivedGroup")
                : t("divers.list.letterOther"))
            }
          >
            <ul aria-labelledby={labelId}>
              {group.rows.map((row) => (
                // Everything sits in the row's own content rather than in `LedgerRow`'s
                // `trailing` slot, and the row carries no control at all: `trailing` is
                // `z-10`, deliberately, so that a real button sits *above* the stretched link
                // — and a quiet date parked there would be a strip of dead pixels down the
                // right of every row on a page whose whole interaction is "tap the row".
                <LedgerRow key={row.personId} href={row.href} linkLabel={row.fullName}>
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <PersonAvatar name={row.fullName} photoPath={row.photoPath} size="sm" />
                    <div className="min-w-0 flex-1 sm:flex sm:items-center sm:gap-3">
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                        <span className="break-words font-semibold">{row.fullName}</span>
                        {row.badges.map((badge) => (
                          <Badge key={badge.label} tone={badge.tone} size="sm" className="shrink-0">
                            {badge.label}
                          </Badge>
                        ))}
                      </div>
                      {row.fact ? (
                        <div className="mt-1 flex min-w-0 shrink-0 items-center gap-2 text-sm text-muted tabular-nums sm:mt-0 sm:max-w-[45%]">
                          <span className="min-w-0 truncate">{row.fact}</span>
                        </div>
                      ) : null}
                    </div>
                  </div>
                </LedgerRow>
              ))}
            </ul>
          </LedgerGroup>
        );
      })}
    </div>
  );
}
