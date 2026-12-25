import { useMemo } from "react";
import type { LanguageChoice } from "@/components/LanguageChoices";
import { StaffDestinationIcon } from "@/components/StaffDestinationIcon";
import type { SearchResults } from "@/lib/platform/search-results";
import {
  type StaffDestinationGates,
  staffDestinationHref,
  staffPaletteDestinations,
} from "@/lib/platform/staff-destinations";
import type {
  CommandPaletteCopy,
  PaletteGroup,
  PaletteItem,
  SettingsShortcut,
} from "./CommandPalette";
import { PaletteGlyph } from "./PaletteGlyph";
import {
  diverItem,
  gearItem,
  orderItem,
  type PaletteRecents,
  type PaletteTodayBoat,
  startGroups,
  tripItem,
  workOrderItem,
} from "./palette-start-rows";

/** How many settings rows one query may add, so they never bury the diver. */
const MAX_SETTINGS_SHORTCUTS = 6;

type PaletteInput = {
  results: SearchResults;
  searchSucceeded: boolean;
  /** This staffer's recents on this device, as read back on opening (`palette-hooks.ts`). */
  recents: PaletteRecents;
  todayBoats: readonly PaletteTodayBoat[];
  query: string;
  boatBoardingHref?: string;
  root: string;
  gates: StaffDestinationGates;
  switches?: Parameters<typeof staffPaletteDestinations>[1];
  copy: CommandPaletteCopy;
  languages: readonly LanguageChoice[];
  locale: string;
  setLocaleAction: (locale: string) => Promise<void>;
  signOutAction: () => Promise<void>;
  createDiverAction: (formData: FormData) => Promise<void>;
  settingsShortcuts: readonly SettingsShortcut[];
  startTransition: (action: () => void | Promise<void>) => void;
};

export function usePaletteGroups({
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
}: PaletteInput): PaletteGroup[] {
  return useMemo(
    () =>
      paletteGroups({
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
      }),
    [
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
    ],
  );
}

/** What the palette offers for this query, group by group. Pure; memoised per query. */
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
}: PaletteInput): PaletteGroup[] {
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
  if (results.answer) out.push(answerGroup(results.answer));
  if (goto.length > 0) out.push({ id: "go-to", heading: copy.groupGoTo, items: goto });
  out.push(...recordGroups(results, root, copy));
  out.push(...languageGroups({ q, copy, languages, locale, setLocaleAction, startTransition }));
  out.push(...sessionGroups({ q, copy, signOutAction, startTransition }));
  if (q.length >= 2 && searchSucceeded)
    out.push({
      id: "add-diver",
      items: [addDiverItem({ rawQuery, copy, createDiverAction, startTransition })],
    });
  return out;
}

function answerGroup(answer: NonNullable<SearchResults["answer"]>): PaletteGroup {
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
  return { id: "answer", items };
}

// "Add a diver called …" matches every query, so it goes after every real
// match: never what Enter takes when something real matched.
function addDiverItem({
  rawQuery,
  copy,
  createDiverAction,
  startTransition,
}: Pick<PaletteInput, "copy" | "createDiverAction" | "startTransition"> & {
  rawQuery: string;
}): PaletteItem {
  const formData = new FormData();
  formData.set("query", rawQuery);
  return {
    key: "diver:add",
    label: copy.addDiver,
    detail: rawQuery,
    icon: <PaletteGlyph name="diver" />,
    run: () => startTransition(() => createDiverAction(formData)),
  };
}

function recordGroups(
  results: SearchResults,
  root: string,
  copy: CommandPaletteCopy,
): PaletteGroup[] {
  const out: PaletteGroup[] = [];
  const diverItems: PaletteItem[] = results.divers.map((diver) => diverItem(diver, root));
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
  return out;
}

function languageGroups({
  q,
  copy,
  languages,
  locale,
  setLocaleAction,
  startTransition,
}: Pick<PaletteInput, "copy" | "languages" | "locale" | "setLocaleAction" | "startTransition"> & {
  q: string;
}): PaletteGroup[] {
  const out: PaletteGroup[] = [];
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
  return out;
}

function sessionGroups({
  q,
  copy,
  signOutAction,
  startTransition,
}: Pick<PaletteInput, "copy" | "signOutAction" | "startTransition"> & {
  q: string;
}): PaletteGroup[] {
  const out: PaletteGroup[] = [];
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
