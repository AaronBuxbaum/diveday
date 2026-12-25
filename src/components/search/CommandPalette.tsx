"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useMemo, useRef, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { forgetThisDevice } from "@/components/forget-device";
import type { LanguageChoice } from "@/components/LanguageChoices";
import { GroupLabel } from "@/components/ui/group-label";
import { LayerScrim } from "@/components/ui/layer";
import { useDialogBehaviour } from "@/components/ui/useDialogBehaviour";
import type { GearItemStatus } from "@/lib/gear/gear";
import { motionMs } from "@/lib/platform/motion";
import {
  type StaffDestinationGates,
  type StaffDestinationLabels,
  type StaffDestinationTitles,
  type staffPaletteDestinations,
  staffShopRoot,
} from "@/lib/platform/staff-destinations";
import { hintKeyClass, PaletteLegend } from "./PaletteLegend";
import { PaletteSearchField } from "./PaletteSearchField";
import { PaletteSearchStatus, paletteSearchPresentation } from "./PaletteSearchStatus";
import { PaletteTrigger } from "./PaletteTrigger";
import { usePaletteGroups } from "./palette-groups";
import { useCommandKey, usePaletteRecents, useShopSearch } from "./palette-hooks";
import { recentsStorageKey, rememberRecent, type StoredRecent } from "./palette-recents";
import { NO_TODAY_BOATS, type PaletteTodayBoat } from "./palette-start-rows";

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

type CommandPaletteProps = {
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
};

/**
 * Global search for the front desk (⌘K / Ctrl-K). A hand-rolled combobox;
 * results are shop-scoped server-side and debounced. A diver opens as a sheet over the day.
 */
export function CommandPalette({
  shopSlug,
  signOutAction,
  settingsShortcuts = NO_SETTINGS_SHORTCUTS,
  todayBoats = NO_TODAY_BOATS,
  readerId,
  copy,
  variant = "bar",
  ...doors
}: CommandPaletteProps) {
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

  const groups = usePaletteGroups({
    ...doors,
    results,
    searchSucceeded: status === "success",
    recents,
    todayBoats: visibleBoats,
    query,
    root,
    copy,
    signOutAction: signOutForgetting,
    settingsShortcuts,
    startTransition,
  });

  const flat = useMemo(() => groups.flatMap((group) => group.items), [groups]);

  const { searchMessage, resultsAnnouncement } = paletteSearchPresentation({
    status,
    query,
    groups,
    copy,
  });

  const { go, onKeyDown } = usePaletteMoves({ flat, active, setActive, setOpen, recentsKey });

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
                <PaletteResults
                  listId={listId}
                  groups={groups}
                  activeKey={activeKey}
                  empty={
                    flat.length === 0 && !searchMessage
                      ? query.trim().length < 2
                        ? copy.emptyShort
                        : copy.emptyNoMatches
                      : null
                  }
                  onHover={(item) => setActive(flat.findIndex((entry) => entry.key === item.key))}
                  onChoose={go}
                />
                <PaletteLegend copy={copy} />
              </div>
            </LayerScrim>,
            document.body,
          )
        : null}
    </>
  );
}

function PaletteResults({
  listId,
  groups,
  activeKey,
  empty,
  onHover,
  onChoose,
}: {
  listId: string;
  groups: readonly PaletteGroup[];
  activeKey: string | undefined;
  empty: string | null;
  onHover: (item: PaletteItem) => void;
  onChoose: (item: PaletteItem) => void;
}) {
  return (
    <div
      id={listId}
      role="listbox"
      className="max-h-[58vh] overflow-y-auto py-2 [mask-image:linear-gradient(to_bottom,black_calc(100%-1.25rem),transparent)]"
    >
      {empty !== null ? (
        <p className="px-5 py-6 text-center text-sm text-muted">{empty}</p>
      ) : (
        groups.map((group, groupIndex) => (
          <div
            key={group.id}
            className={
              !group.heading && groupIndex > 0 ? "mt-2 border-t border-border pt-2" : undefined
            }
          >
            {group.heading ? (
              <GroupLabel className="px-5 pt-2 pb-1">{group.heading}</GroupLabel>
            ) : null}
            {group.items.map((item) => (
              <PaletteRow
                key={item.key}
                id={`${listId}-${item.key}`}
                item={item}
                isActive={item.key === activeKey}
                onHover={onHover}
                onChoose={onChoose}
              />
            ))}
          </div>
        ))
      )}
    </div>
  );
}

function PaletteRow({
  id,
  item,
  isActive,
  onHover,
  onChoose,
}: {
  id: string;
  item: PaletteItem;
  isActive: boolean;
  onHover: (item: PaletteItem) => void;
  onChoose: (item: PaletteItem) => void;
}) {
  return (
    <button
      id={id}
      type="button"
      role="option"
      aria-label={item.ariaLabel ?? item.label}
      aria-selected={isActive}
      tabIndex={-1}
      onMouseMove={() => onHover(item)}
      onClick={() => onChoose(item)}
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
          <span className="block min-w-0 truncate font-medium sm:flex-1">{item.label}</span>
          {item.detail ? (
            <span className="block truncate text-sm text-muted sm:shrink-0">{item.detail}</span>
          ) : null}
        </span>
      )}
    </button>
  );
}

function usePaletteMoves({
  flat,
  active,
  setActive,
  setOpen,
  recentsKey,
}: {
  flat: readonly PaletteItem[];
  active: number;
  setActive: (update: (current: number) => number) => void;
  setOpen: (open: boolean) => void;
  recentsKey: ReturnType<typeof recentsStorageKey>;
}) {
  const router = useRouter();
  // Keep the active row in range as results change.
  useEffect(() => {
    setActive((current) => (flat.length === 0 ? 0 : Math.min(current, flat.length - 1)));
  }, [flat.length, setActive]);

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
    [router, recentsKey, setOpen],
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

  return { go, onKeyDown };
}
