"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useMemo, useRef, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { forgetThisDevice } from "@/components/forget-device";
import type { LanguageChoice } from "@/components/LanguageChoices";
import { StaffDestinationIcon } from "@/components/StaffDestinationIcon";
import { GroupLabel } from "@/components/ui/group-label";
import { LayerScrim } from "@/components/ui/layer";
import { useDialogBehaviour } from "@/components/ui/useDialogBehaviour";
import type { GearItemStatus } from "@/lib/gear/gear";
import { motionMs } from "@/lib/platform/motion";
import type { SearchResults } from "@/lib/platform/search-results";
import {
  type StaffDestinationGates,
  type StaffDestinationLabels,
  type StaffDestinationTitles,
  staffDestinationHref,
  staffPaletteDestinations,
  staffShopRoot,
} from "@/lib/platform/staff-destinations";
import { PaletteGlyph } from "./PaletteGlyph";
import { hintKeyClass, PaletteLegend } from "./PaletteLegend";
import { PaletteSearchField } from "./PaletteSearchField";
import { PaletteSearchStatus, paletteSearchPresentation } from "./PaletteSearchStatus";
import { PaletteTrigger } from "./PaletteTrigger";
import { useCommandKey, usePaletteRecents, useShopSearch } from "./palette-hooks";
import { recentsStorageKey, rememberRecent, type StoredRecent } from "./palette-recents";
import {
  diverItem,
  gearItem,
  NO_TODAY_BOATS,
  orderItem,
  type PaletteRecents,
  type PaletteTodayBoat,
  startGroups,
  tripItem,
  workOrderItem,
} from "./palette-start-rows";

/** A row in the palette: a destination (`href`) or an act (`run`), e.g. switching language. */
export type PaletteItem = {
  key: string;
  label: string;
  detail?: string;
  /** The accessible name when `label` alone would name two rows. */
  ariaLabel?: string;
  href?: string;
  run?: () => void;
  /** The answer card's body (ADR 20260906-before-you-ask); only the first row of a one-thing query. */
  card?: { lines: string[]; act: string };
  /** A record this row opens, kept as one of this staffer's recents once chosen. */
  recent?: StoredRecent;
  /** The row's left rail; always decorative and always present. */
  icon?: React.ReactNode;
};
export type PaletteGroup = { id: string; heading?: string; items: PaletteItem[] };

/** One Settings rail row, already filtered for this reader in `settings-groups.ts`. */
export type SettingsShortcut = { id: string; label: string; group: string; href: string };

/** How many settings rows one query may add, so they never bury the diver. */
const MAX_SETTINGS_SHORTCUTS = 6;
const NO_SETTINGS_SHORTCUTS: readonly SettingsShortcut[] = [];

export type CommandPaletteCopy = {
  // copy-type-ok: there when the rule was set
  search: string;
  // copy-type-ok: there when the rule was set
  dialogAriaLabel: string;
  // copy-type-ok: there when the rule was set
  comboboxAriaLabel: string;
  // copy-type-ok: there when the rule was set
  placeholder: string;
  // copy-type-ok: there when the rule was set
  emptyShort: string;
  // copy-type-ok: there when the rule was set
  emptyNoMatches: string;
  // copy-type-ok: there when the rule was set
  searching: string;
  // copy-type-ok: there when the rule was set
  searchFailed: string;
  // copy-type-ok: there when the rule was set
  searchUnauthorized: string;
  // copy-type-ok: there when the rule was set
  retry: string;
  // copy-type-ok: there when the rule was set
  signInAgain: string;
  // copy-type-ok: there when the rule was set
  groupDivers: string;
  // copy-type-ok: there when the rule was set
  addDiver: string;
  // copy-type-ok: there when the rule was set
  groupTrips: string;
  // copy-type-ok: there when the rule was set
  groupDiveSites: string;
  // copy-type-ok: there when the rule was set
  groupCourses: string;
  // copy-type-ok: there when the rule was set
  groupOrders: string;
  // copy-type-ok: there when the rule was set
  groupGear: string;
  // copy-type-ok: there when the rule was set
  groupWorkOrders: string;
  /** Every gear status, worded — the palette has the translator, `src/db` does not. */
  gearStatuses: Record<GearItemStatus, string>;
  // copy-type-ok: there when the rule was set
  groupGoTo: string;
  /** What this staffer opened from here on this device, before anything is typed. */
  // copy-type-ok: there when the rule was set
  groupRecent: string;
  /** Today's departures, before anything is typed. */
  // copy-type-ok: there when the rule was set
  groupToday: string;
  /** Heading over the language rows — also what a staffer types to find them. */
  // copy-type-ok: there when the rule was set
  language: string;
  /** Heading over the rows about this session rather than this shop's work. */
  // copy-type-ok: there when the rule was set
  groupSession: string;
  /** The same word the shop-name menu signs out under — one act, one label. */
  // copy-type-ok: there when the rule was set
  signOut: string;
  /** The legend along the panel's bottom edge: which keys actually work. */
  // copy-type-ok: there when the rule was set
  hintMove: string;
  // copy-type-ok: there when the rule was set
  hintOpen: string;
  // copy-type-ok: there when the rule was set
  hintClose: string;
  // copy-type-ok: there when the rule was set
  close: string;
  /** The nav's own destination labels (src/lib/platform/staff-destinations.ts), so the words cannot drift. */
  destinationLabels: StaffDestinationLabels;
  /** What a destination calls itself on its page; searched, never shown. */
  destinationTitles: StaffDestinationTitles;
  /** Today's departure — a live href, not a fixed destination. */
  // copy-type-ok: there when the rule was set
  goToBoarding: string;
  /** The per-device offline snapshot, which is not shop-scoped. */
  // copy-type-ok: there when the rule was set
  goToOfflineRollCall: string;
};

/** What the palette offers for this query, group by group. Pure; memoised per query. */
// length-ok: over the limit when the rule was set
function paletteGroups({
  results,
  searchSucceeded,
  recents,
  todayBoats,
  query,
  boatBoardingHref,
  root,
  gates,
  switches,
  copy,
  languages,
  locale,
  setLocaleAction,
  signOutAction,
  createDiverAction,
  settingsShortcuts,
  startTransition,
}: {
  results: SearchResults;
  searchSucceeded: boolean;
  /** This staffer's recents on this device, as read back on opening (`palette-hooks.ts`). */
  recents: PaletteRecents;
  todayBoats: readonly PaletteTodayBoat[];
  query: string;
  boatBoardingHref: string | undefined;
  root: string;
  gates: StaffDestinationGates;
  switches: Parameters<typeof staffPaletteDestinations>[1];
  copy: CommandPaletteCopy;
  languages: readonly LanguageChoice[];
  locale: string;
  setLocaleAction: (locale: string) => Promise<void>;
  signOutAction: () => Promise<void>;
  createDiverAction: (formData: FormData) => Promise<void>;
  settingsShortcuts: readonly SettingsShortcut[];
  startTransition: (action: () => void | Promise<void>) => void;
}): PaletteGroup[] {
  const rawQuery = query.trim();
  const q = rawQuery.toLowerCase();
  const goto = gotoItems({
    q,
    root,
    boatBoardingHref,
    gates,
    switches,
    settingsShortcuts,
    copy,
  });
  const out: PaletteGroup[] = [];
  // Before anything is typed, what you were just doing (`palette-start-rows.tsx`).
  if (rawQuery === "") out.push(...startGroups({ recents, todayBoats, root, copy }));
  // The answer row: first when the query names one thing.
  if (results.answer) {
    const { answer } = results;
    const glyph = answer.kind === "diver" ? "diver" : answer.kind === "day" ? "boarding" : "trip";
    const items: PaletteItem[] = [
      {
        key: "answer",
        label: answer.title,
        href: answer.act.href,
        card: { lines: answer.lines, act: answer.act.label },
        icon: <PaletteGlyph name={glyph} />,
      },
    ];
    if (answer.more) {
      items.push({
        key: "answer:more",
        label: answer.more.label,
        href: answer.more.href,
        icon: <PaletteGlyph name={glyph} />,
      });
    }
    out.push({ id: "answer", items });
  }
  const diverItems: PaletteItem[] = results.divers.map((diver) => diverItem(diver, root));
  // "Add a diver called …" matches every query, so it goes after every real
  // match: never what Enter takes when something real matched.
  const addDiver: PaletteItem | null =
    q.length >= 2 && searchSucceeded
      ? (() => {
          const formData = new FormData();
          formData.set("query", rawQuery);
          return {
            key: "diver:add",
            label: copy.addDiver,
            detail: rawQuery,
            icon: <PaletteGlyph name="diver" />,
            run: () => startTransition(() => createDiverAction(formData)),
          };
        })()
      : null;
  if (goto.length > 0) out.push({ id: "go-to", heading: copy.groupGoTo, items: goto });
  if (diverItems.length > 0) {
    out.push({
      id: "divers",
      heading: copy.groupDivers,
      items: diverItems,
    });
  }
  if (results.trips.length > 0) {
    out.push({
      id: "trips",
      heading: copy.groupTrips,
      items: results.trips.map((trip) => tripItem(trip, root)),
    });
  }
  if (results.diveSites.length > 0) {
    out.push({
      id: "dive-sites",
      heading: copy.groupDiveSites,
      items: results.diveSites.map((site) => ({
        key: `dive-site:${site.id}`,
        label: site.name,
        href: `${root}/dive-sites/${site.id}`,
        icon: <PaletteGlyph name="diveSite" />,
      })),
    });
  }
  if (results.courses.length > 0) {
    out.push({
      id: "courses",
      heading: copy.groupCourses,
      items: results.courses.map((course) => ({
        key: `course:${course.id}`,
        label: course.title,
        href: `${root}/courses/${course.slug}/edit`,
        icon: <PaletteGlyph name="course" />,
      })),
    });
  }
  // A unit by the tag on it, with its status: "BCD 14" and "out for service" in one glance.
  if (results.gear.length > 0) {
    const items = results.gear.map((unit) => gearItem(unit, root, copy.gearStatuses));
    out.push({ id: "gear", heading: copy.groupGear, items });
  }
  if (results.workOrders.length > 0) {
    const items = results.workOrders.map((ticket) => workOrderItem(ticket, root));
    out.push({ id: "work-orders", heading: copy.groupWorkOrders, items });
  }
  if (results.orders.length > 0) {
    out.push({
      id: "orders",
      heading: copy.groupOrders,
      items: results.orders.map((order) => orderItem(order, root)),
    });
  }
  // Only the languages not in force; matched on the heading and each language's own name.
  const headingMatch = copy.language.toLowerCase().includes(q);
  const otherLanguages = languages
    .filter((choice) => choice.locale !== locale)
    .filter(
      (choice) =>
        q === "" ||
        headingMatch ||
        choice.label.toLowerCase().includes(q) ||
        choice.locale.toLowerCase().includes(q),
    );
  if (otherLanguages.length > 0) {
    out.push({
      id: "language",
      heading: copy.language,
      items: otherLanguages.map((choice) => ({
        key: `language:${choice.locale}`,
        label: choice.label,
        run: () => startTransition(() => setLocaleAction(choice.locale)),
        icon: <PaletteGlyph name="language" />,
      })),
    });
  }
  // Sign out, last: the same Server Action the shop-name menu performs. That
  // menu confirms in two taps; here deliberateness comes from position, never
  // the row an arrow key lands on first.
  if (
    q === "" ||
    copy.groupSession.toLowerCase().includes(q) ||
    copy.signOut.toLowerCase().includes(q)
  ) {
    out.push({
      id: "session",
      heading: copy.groupSession,
      items: [
        {
          key: "session:sign-out",
          label: copy.signOut,
          run: () => startTransition(() => signOutAction()),
          icon: <PaletteGlyph name="signOut" />,
        },
      ],
    });
  }
  if (addDiver) out.push({ id: "add-diver", items: [addDiver] });
  return out;
}

/** The "Go to" rows for one query. Pure. */
function gotoItems({
  q,
  root,
  boatBoardingHref,
  gates,
  switches,
  settingsShortcuts,
  copy,
}: {
  /** The trimmed, lower-cased query; "" lists every door. */
  q: string;
  root: string;
  boatBoardingHref: string | undefined;
  gates: StaffDestinationGates;
  switches: Parameters<typeof staffPaletteDestinations>[1];
  settingsShortcuts: readonly SettingsShortcut[];
  copy: CommandPaletteCopy;
}): PaletteItem[] {
  const goto: PaletteItem[] = [];
  if (boatBoardingHref && ("boarding".includes(q) || "boat".includes(q) || q === "")) {
    goto.push({
      key: "goto:boarding",
      label: copy.goToBoarding,
      href: boatBoardingHref,
      icon: <PaletteGlyph name="boarding" />,
    });
  }
  // Not shop-scoped: the offline snapshot lives per device, findable on a device about to lose signal.
  if (q === "" || "offline".includes(q) || "roll call".includes(q) || "manifest".includes(q)) {
    goto.push({
      key: "goto:offline-roll-call",
      label: copy.goToOfflineRollCall,
      href: "/offline-manifest",
      icon: <PaletteGlyph name="offline" />,
    });
  }
  for (const destination of staffPaletteDestinations(gates, switches)) {
    const label = copy.destinationLabels[destination.id];
    const title = copy.destinationTitles[destination.id];
    if (q === "" || label.toLowerCase().includes(q) || title?.toLowerCase().includes(q)) {
      goto.push({
        key: `goto:${destination.id}`,
        label,
        href: staffDestinationHref(root, destination),
        // The registry's own artwork, so the palette and the phone dock can
        // never draw one destination two ways.
        icon: <StaffDestinationIcon id={destination.id} className="size-5" />,
      });
    }
  }
  // Settings rows answer by name; a row whose page is already a destination above is not repeated.
  if (q !== "") {
    const offered = new Set(goto.map((item) => item.href));
    let added = 0;
    for (const shortcut of settingsShortcuts) {
      if (added >= MAX_SETTINGS_SHORTCUTS) break;
      if (offered.has(shortcut.href)) continue;
      const label = shortcut.label.toLowerCase();
      const group = shortcut.group.toLowerCase();
      if (!label.includes(q) && !group.includes(q)) continue;
      offered.add(shortcut.href);
      added += 1;
      goto.push({
        key: `goto:settings:${shortcut.id}`,
        label: shortcut.label,
        detail: shortcut.group,
        ariaLabel: `${shortcut.label} · ${shortcut.group}`,
        href: shortcut.href,
        icon: <StaffDestinationIcon id="settings" className="size-5" />,
      });
    }
  }
  return goto;
}

/**
 * Global search for the front desk (⌘K / Ctrl-K). A hand-rolled combobox;
 * results are shop-scoped server-side and debounced. A diver opens as a sheet over the day.
 */
// length-ok: over the limit when the rule was set
export function CommandPalette({
  shopSlug,
  boatBoardingHref,
  gates,
  switches,
  locale,
  languages,
  setLocaleAction,
  signOutAction,
  createDiverAction,
  settingsShortcuts = NO_SETTINGS_SHORTCUTS,
  todayBoats = NO_TODAY_BOATS,
  readerId,
  copy,
  variant = "bar",
}: {
  /** `bar`: the shell's control. `field`: full width, for a page with no shell (the staff 404). */
  variant?: "bar" | "field";
  shopSlug: string;
  boatBoardingHref?: string;
  /** Owner/manager gates (H-20260724-staff-role-reach), the same object the nav gets. */
  gates: StaffDestinationGates;
  /** Which Features-page switches are on; a switched-off feature's doors are not offered. */
  switches?: Parameters<typeof staffPaletteDestinations>[1];
  /** The language this render was written in; it is not offered as a choice. */
  locale: string;
  /** Every language DiveDay carries, each named in itself. */
  languages: readonly LanguageChoice[];
  setLocaleAction: (locale: string) => Promise<void>;
  /** The same Server Action the shop-name menu's Sign out submits to. */
  signOutAction: () => Promise<void>;
  /** Creates a typed search identity and lands on its Diver record. */
  createDiverAction: (formData: FormData) => Promise<void>;
  /** Settings rows this reader may open, offered once something is typed. */
  settingsShortcuts?: readonly SettingsShortcut[];
  /** Today's departures, offered before anything is typed. */
  todayBoats?: readonly PaletteTodayBoat[];
  /** The signed-in staffer: "Recent" is kept per shop and per staffer on this device. */
  readerId?: string;
  copy: CommandPaletteCopy;
}) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const recentsKey = recentsStorageKey(shopSlug, readerId);
  // A shared desk's next staffer inherits none of these; the wipe is awaited.
  const signOutForgetting = useCallback(async () => {
    await forgetThisDevice();
    return signOutAction();
  }, [signOutAction]);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const root = staffShopRoot(shopSlug);

  // 180ms matches .animate-scale-out in globals.css; the two must move together.
  const { mounted, closing, dialogProps } = useDialogBehaviour({
    open,
    onClose: () => setOpen(false),
    containerRef: dialogRef,
    exitMs: motionMs("base"),
  });

  const listening = useCommandKey(setOpen);

  useEffect(() => {
    if (open) {
      inputRef.current?.focus();
    } else {
      setQuery("");
      setActive(0);
    }
  }, [open]);

  const { results, status, authorizationLost, retry, onUnauthorized } = useShopSearch(query, open);
  const recents = usePaletteRecents(open && !authorizationLost, recentsKey, onUnauthorized);
  const visibleBoats = authorizationLost ? NO_TODAY_BOATS : todayBoats;

  const groups = useMemo(
    () =>
      paletteGroups({
        results,
        searchSucceeded: status === "success",
        recents,
        todayBoats: visibleBoats,
        query,
        boatBoardingHref,
        root,
        gates,
        switches,
        copy,
        languages,
        locale,
        setLocaleAction,
        signOutAction: signOutForgetting,
        createDiverAction,
        settingsShortcuts,
        startTransition,
      }),
    [
      results,
      status,
      recents,
      visibleBoats,
      query,
      boatBoardingHref,
      root,
      gates,
      switches,
      copy,
      languages,
      locale,
      setLocaleAction,
      signOutForgetting,
      createDiverAction,
      settingsShortcuts,
    ],
  );

  const flat = useMemo(() => groups.flatMap((group) => group.items), [groups]);

  const { searchMessage, resultsAnnouncement } = paletteSearchPresentation({
    status,
    query,
    groups,
    copy,
  });

  // Keep the active row in range as results change.
  useEffect(() => {
    setActive((current) => (flat.length === 0 ? 0 : Math.min(current, flat.length - 1)));
  }, [flat.length]);

  const go = useCallback(
    (item: PaletteItem | undefined) => {
      if (!item) return;
      setOpen(false);
      if (item.recent) rememberRecent(recentsKey, item.recent);
      if (item.run) {
        item.run();
        return;
      }
      if (item.href) router.push(item.href);
    },
    [router, recentsKey],
  );

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((current) => Math.max(0, Math.min(current + 1, flat.length - 1)));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((current) => Math.max(current - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      go(flat[active]);
    }
  }

  const activeKey = flat[active]?.key;

  return (
    <>
      <PaletteTrigger
        variant={variant}
        onOpen={() => setOpen(true)}
        hydrated={listening}
        search={copy.search}
        placeholder={copy.placeholder}
      />

      {mounted
        ? createPortal(
            // A portal escapes the header's `backdrop-blur` containing block so the backdrop covers the viewport.
            <LayerScrim anchor="top" closing={closing} onDismiss={() => setOpen(false)}>
              <div
                ref={dialogRef}
                role="dialog"
                {...dialogProps}
                aria-label={copy.dialogAriaLabel}
                className={`w-full max-w-xl overflow-hidden rounded-panel border border-border bg-surface shadow-2xl outline-none ${closing ? "animate-scale-out" : "animate-scale-in"}`}
              >
                {/* Counts per category, not every result, for screen readers. */}
                <div aria-live="polite" className="sr-only">
                  {resultsAnnouncement}
                </div>
                <PaletteSearchField
                  inputRef={inputRef}
                  pending={status === "pending"}
                  listId={listId}
                  activeId={activeKey ? `${listId}-${activeKey}` : undefined}
                  copy={copy}
                  query={query}
                  onQueryChange={(next) => {
                    setQuery(next);
                    setActive(0);
                  }}
                  onKeyDown={onKeyDown}
                  onClose={() => setOpen(false)}
                />
                <PaletteSearchStatus
                  message={searchMessage}
                  status={status}
                  retry={retry}
                  copy={copy}
                />
                <div
                  id={listId}
                  role="listbox"
                  className="max-h-[58vh] overflow-y-auto py-2 [mask-image:linear-gradient(to_bottom,black_calc(100%-1.25rem),transparent)]"
                >
                  {flat.length === 0 && !searchMessage ? (
                    <p className="px-5 py-6 text-center text-sm text-muted">
                      {query.trim().length < 2 ? copy.emptyShort : copy.emptyNoMatches}
                    </p>
                  ) : (
                    groups.map((group, groupIndex) => (
                      <div
                        key={group.id}
                        className={
                          !group.heading && groupIndex > 0
                            ? "mt-2 border-t border-border pt-2"
                            : undefined
                        }
                      >
                        {group.heading ? (
                          <GroupLabel className="px-5 pt-2 pb-1">{group.heading}</GroupLabel>
                        ) : null}
                        {group.items.map((item) => {
                          const isActive = item.key === activeKey;
                          return (
                            <button
                              key={item.key}
                              id={`${listId}-${item.key}`}
                              type="button"
                              role="option"
                              aria-label={item.ariaLabel ?? item.label}
                              aria-selected={isActive}
                              tabIndex={-1}
                              onMouseMove={() =>
                                setActive(flat.findIndex((entry) => entry.key === item.key))
                              }
                              onClick={() => go(item)}
                              className={`flex w-full items-center gap-3 px-5 py-2.5 text-start focus-visible:focus-ring-inset ${
                                isActive ? "bg-primary/10" : ""
                              }`}
                            >
                              <span
                                aria-hidden="true"
                                className={`flex size-5 shrink-0 items-center justify-center ${
                                  isActive ? "text-primary" : "text-muted"
                                }`}
                              >
                                {item.icon}
                              </span>
                              {item.card ? (
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate font-semibold">{item.label}</span>
                                  {item.card.lines.map((line) => (
                                    <span key={line} className="block truncate text-sm text-muted">
                                      {line}
                                    </span>
                                  ))}
                                  <span className="mt-1 block text-sm font-medium text-primary">
                                    <kbd className={hintKeyClass}>↵</kbd> {item.card.act}
                                  </span>
                                </span>
                              ) : (
                                /* Below `sm` the detail is the label's second line, so a long name is not cut. */
                                <span className="min-w-0 flex-1 sm:flex sm:items-center sm:gap-3">
                                  <span className="block min-w-0 truncate font-medium sm:flex-1">
                                    {item.label}
                                  </span>
                                  {item.detail ? (
                                    <span className="block truncate text-sm text-muted sm:shrink-0">
                                      {item.detail}
                                    </span>
                                  ) : null}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    ))
                  )}
                </div>
                <PaletteLegend copy={copy} />
              </div>
            </LayerScrim>,
            document.body,
          )
        : null}
    </>
  );
}
