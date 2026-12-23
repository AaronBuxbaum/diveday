"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  type ReactNode,
  Suspense,
  use,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { DiveDayIcon } from "@/components/DiveDayIcon";
import { StaffDestinationIcon } from "@/components/StaffDestinationIcon";
import { Badge } from "@/components/ui/badge";
import { MENU_PANEL } from "@/components/ui/menu";
import { SEGMENT_CORNER } from "@/components/ui/segmented";
import { useExitAnimation } from "@/components/useExitAnimation";
import { useMenuDismissal } from "@/components/useMenuDismissal";
import { isOneOf } from "@/lib/platform/is-one-of";
import { motionMs } from "@/lib/platform/motion";
import {
  currentStaffSection,
  isStaffDestinationPage,
  STAFF_DESTINATION_BADGE_TONES,
  STAFF_PHONE_TABS,
  type StaffDestinationGates,
  type StaffNavItem,
  type StaffSection,
  staffDestinationHref,
} from "@/lib/platform/staff-destinations";

/**
 * **The staff nav: the shop's sections, by name, always on screen** — ADR
 * 20261001-logbook, decision 1.
 *
 * Two forms of one nav, in one file because they read one registry and one
 * copy record and may not disagree: a labelled sidebar from `lg` up, and a
 * bottom tab bar below it whose fifth slot, More, holds the sections a phone
 * reaches for least.
 *
 * A staff component takes its words as props; `staffTranslator` is
 * server-side only.
 */
export type ShopSectionNavCopy = {
  // copy-type-ok: there when the rule was set
  navAriaLabel: string;
  sections: Record<StaffSection, string>;
  // copy-type-ok: there when the rule was set
  more: string;
  /** More's last row: the boats saved on this phone, `/offline-manifest` (mobile-dock-06). */
  // copy-type-ok: there when the rule was set
  savedBoats: string;
};

/** Today's blocked-diver count, with its sentence already pluralised for the number. */
export type NavBlockedCount = { count: number; label: string };

type NavProps = {
  root: string;
  gates: StaffDestinationGates;
  items: readonly StaffNavItem[];
  /**
   * Divers held back by medical review, badged on Today. **A promise, so the nav never waits on
   * it** (desk-ops-06): the count costs a readiness pass, and the rows paint while it runs. Until
   * it lands there is no badge at all, never a "0 blocked" a screen reader would read.
   */
  blocked?: Promise<NavBlockedCount>;
  copy: ShopSectionNavCopy;
};

/**
 * What a lit row says about itself: `"page"` only when its own link opens the
 * page being read, `"true"` when the reader is somewhere inside the section.
 */
function rowAriaCurrent(
  active: boolean,
  pathname: string,
  root: string,
  item: StaffNavItem,
): "page" | "true" | undefined {
  if (!active) return undefined;
  return isStaffDestinationPage(pathname, root, item.destination) ? "page" : "true";
}

const subscribeNever = () => () => {};

/**
 * **A key that changes once, the moment hydration is over**.
 *
 * Both navs stream in under their own `<Suspense>`, so a staffer quick off the
 * mark can click a link before they hydrate. They then hydrate against the
 * address the click moved to, over HTML the server wrote for the one it left,
 * and React does not patch an attribute or a class that differs at hydration:
 * the old row stayed lit and `aria-current` kept naming the page left behind.
 * Keyed on this, the sidebar and phone rail are drawn afresh right after
 * hydrating, from the address as it is. The phone's More trigger stays mounted
 * so a click replayed during hydration is not lost to that redraw.
 *
 * The redrawn nav carries `data-hydrated="true"`, and the e2e harness waits
 * for it before clicking a row: a press that lands before hydration,
 * or on the server-drawn row the redraw replaces, can be lost.
 */
function useHydratedKey(): string {
  return useSyncExternalStore(
    subscribeNever,
    () => "client",
    () => "server",
  );
}

function BlockedOnce({
  blocked,
  children,
}: {
  blocked: Promise<NavBlockedCount>;
  children: (count: NavBlockedCount) => ReactNode;
}) {
  const answer = use(blocked);
  return answer.count > 0 ? children(answer) : null;
}

/** The badge's slot: nothing until the count arrives, then the badge when anyone is blocked. */
function LateBlocked({
  blocked,
  children,
}: {
  blocked: Promise<NavBlockedCount> | undefined;
  children: (count: NavBlockedCount) => ReactNode;
}) {
  if (!blocked) return null;
  return (
    <Suspense fallback={null}>
      <BlockedOnce blocked={blocked}>{children}</BlockedOnce>
    </Suspense>
  );
}

function BlockedBadge({ count, label }: { count: number; label: string }) {
  return (
    <Badge
      tone={STAFF_DESTINATION_BADGE_TONES.blockers}
      size="sm"
      tabularNums
      // A count, not a status: the tone and the digit say it.
      toneMark={false}
      className="ms-auto px-1.5 py-0"
    >
      <span aria-hidden="true">{count}</span>
      <span className="sr-only">{label}</span>
    </Badge>
  );
}

// 44px, the floor every other row a hand can reach stands at (principles.md
// §2): the sidebar shows from `lg` up, and 1024px is a tablet held in the
// hand as often as a desk.
const sidebarRowClass = `flex min-h-11 items-center gap-3 ${SEGMENT_CORNER} px-3 text-sm transition-colors`;

/**
 * The sidebar, from `lg` up: every section as a row with its icon and its
 * name, Settings at the foot. It sticks under the bar and scrolls with
 * nothing, so the shop's map never leaves the screen.
 */
export function ShopSidebar({ root, gates, items, blocked, copy }: NavProps) {
  const hydratedKey = useHydratedKey();
  const pathname = usePathname() ?? "";
  const current = currentStaffSection(pathname, root, gates);
  const main = items.filter((item) => item.section !== "settings");
  const foot = items.filter((item) => item.section === "settings");
  const row = (item: StaffNavItem) => {
    const active = item.section === current;
    return (
      <li key={item.section}>
        <Link
          href={staffDestinationHref(root, item.destination)}
          aria-current={rowAriaCurrent(active, pathname, root, item)}
          className={`${sidebarRowClass} ${
            active
              ? "bg-primary-tint font-semibold text-primary"
              : "font-medium text-muted hover:bg-surface-sunken hover:text-foreground"
          }`}
        >
          <StaffDestinationIcon id={item.destination.id} className="size-5 shrink-0" />
          {copy.sections[item.section]}
          {item.destination.badge ? (
            <LateBlocked blocked={blocked}>
              {({ count, label }) => <BlockedBadge count={count} label={label} />}
            </LateBlocked>
          ) : null}
        </Link>
      </li>
    );
  };
  return (
    <nav
      key={hydratedKey}
      aria-label={copy.navAriaLabel}
      data-staff-nav=""
      data-hydrated={hydratedKey === "client" ? "true" : undefined}
      className="flex h-full flex-col justify-between gap-4 px-3 py-4"
    >
      <ul className="space-y-0.5">{main.map(row)}</ul>
      {foot.length > 0 ? <ul className="space-y-0.5">{foot.map(row)}</ul> : null}
    </nav>
  );
}

const tabClass =
  "flex h-full min-w-11 flex-1 flex-col items-center justify-center gap-0.5 px-1.5 text-xs transition-colors focus-visible:focus-ring-inset";

/**
 * The phone's tab bar, below `lg`: Today, Schedule, Divers and Inbox, then
 * More for the rest. Fixed to the foot, and `--tabbar-h` tells everything else
 * that sits there (a toast, a sticky Save bar) how far to stand off it.
 * Long labels keep their names and scroll in their own rail at enlarged text;
 * More stays outside that rail so its menu can extend above the bar.
 *
 * `data-staff-chrome` lets the live manifest hide it with the bar, because a
 * roll call owns the whole phone.
 */
// length-ok: over the limit when the rule was set
export function ShopTabBar({ root, gates, items, blocked, copy }: NavProps) {
  const hydratedKey = useHydratedKey();
  const pathname = usePathname() ?? "";
  const tabScrollRef = useRef<HTMLDivElement>(null);
  const scrollCueRef = useRef<HTMLSpanElement>(null);
  const [scrollCue, setScrollCue] = useState<"none" | "left" | "right" | "both">("none");
  const current = currentStaffSection(pathname, root, gates);
  const tabs = items.filter((item) => isOneOf(STAFF_PHONE_TABS, item.section));
  const rest = items.filter((item) => !isOneOf(STAFF_PHONE_TABS, item.section));
  const moreActive = rest.some((item) => item.section === current);
  // biome-ignore lint/correctness/useExhaustiveDependencies: hydration replaces the keyed rail.
  useLayoutEffect(() => {
    const rail = tabScrollRef.current;
    if (!rail) return;

    const update = () => {
      // The cue consumes space itself. Measure whether the tabs would fit
      // without it, or a cue left over from a narrow viewport can create the
      // very overflow that keeps it visible at a wider one.
      const cue = scrollCueRef.current;
      const previousScroll = rail.scrollLeft;
      if (cue) cue.style.display = "none";
      const fitsWithoutCue = rail.scrollWidth - rail.clientWidth <= 1;
      if (cue) {
        cue.style.removeProperty("display");
        rail.scrollLeft = previousScroll;
      }
      if (fitsWithoutCue) {
        setScrollCue("none");
        return;
      }
      const maxScroll = rail.scrollWidth - rail.clientWidth;
      const atStart = rail.scrollLeft <= 1;
      const atEnd = rail.scrollLeft >= maxScroll - 1;
      setScrollCue(maxScroll <= 1 ? "none" : atStart ? "right" : atEnd ? "left" : "both");
    };
    let frame = 0;
    const scheduleUpdate = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    };
    update();
    // A resize, a text-size change or the cue arriving can move a focused tab
    // past the rail's edge after its own focus scrolled it in. Only a
    // size change does this, so a swipe through the rail is never pulled back.
    const keepFocusedTabWhole = () => {
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && focused !== rail && rail.contains(focused)) {
        focused.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    };
    rail.addEventListener("scroll", scheduleUpdate, { passive: true });
    window.addEventListener("resize", scheduleUpdate);
    const resizeObserver =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            keepFocusedTabWhole();
            scheduleUpdate();
          });
    resizeObserver?.observe(rail);
    for (const item of rail.querySelectorAll<HTMLElement>("a, a > span")) {
      resizeObserver?.observe(item);
    }
    const fontObserver =
      typeof MutationObserver === "undefined" ? null : new MutationObserver(scheduleUpdate);
    fontObserver?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["style", "class"],
    });
    document.fonts?.addEventListener("loadingdone", scheduleUpdate);
    return () => {
      cancelAnimationFrame(frame);
      rail.removeEventListener("scroll", scheduleUpdate);
      window.removeEventListener("resize", scheduleUpdate);
      resizeObserver?.disconnect();
      fontObserver?.disconnect();
      document.fonts?.removeEventListener("loadingdone", scheduleUpdate);
    };
  }, [hydratedKey]);
  return (
    <nav
      aria-label={copy.navAriaLabel}
      data-staff-nav=""
      data-hydrated={hydratedKey === "client" ? "true" : undefined}
      data-staff-tabbar=""
      data-staff-tab-scroll-state={scrollCue}
      data-staff-chrome="true"
      className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-surface pb-[env(safe-area-inset-bottom)] lg:hidden"
    >
      <div className="mx-auto flex h-(--tabbar-h) w-full max-w-xl items-stretch">
        <div
          key={hydratedKey}
          ref={tabScrollRef}
          data-staff-tab-scroll=""
          className="min-w-0 overflow-x-auto overscroll-x-contain"
          style={{ flex: `${tabs.length} 1 0%` }}
        >
          <ul className="flex h-full w-max min-w-full items-stretch">
            {tabs.map((item) => {
              const active = item.section === current;
              return (
                <li key={item.section} className="flex min-w-max flex-1">
                  <Link
                    href={staffDestinationHref(root, item.destination)}
                    // Native focus already scrolls a tab into view; this only
                    // finishes the job when it stopped short. "nearest" moves
                    // the rail the least and, unlike "center", never asks for
                    // an offset the rail cannot reach.
                    onFocus={(event) =>
                      event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" })
                    }
                    aria-current={rowAriaCurrent(active, pathname, root, item)}
                    className={`${tabClass} ${
                      active ? "font-semibold text-primary" : "font-medium text-muted"
                    }`}
                  >
                    <span className="relative">
                      <StaffDestinationIcon id={item.destination.id} className="size-6" />
                      {item.destination.badge ? (
                        // A dot over the icon's corner: the digit would crowd a
                        // 64px tab. The sentence follows the name, for a screen
                        // reader.
                        <LateBlocked blocked={blocked}>
                          {() => (
                            <span
                              aria-hidden="true"
                              className="absolute -top-0.5 -end-1 size-2.5 rounded-full border-2 border-surface bg-danger"
                            />
                          )}
                        </LateBlocked>
                      ) : null}
                    </span>
                    <span className="whitespace-nowrap">{copy.sections[item.section]}</span>
                    {item.destination.badge ? (
                      <LateBlocked blocked={blocked}>
                        {({ label }) => <span className="sr-only"> {label}</span>}
                      </LateBlocked>
                    ) : null}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
        {scrollCue !== "none" ? (
          <span
            ref={scrollCueRef}
            aria-hidden="true"
            data-staff-tab-scroll-cue={scrollCue}
            className="flex w-6 flex-none items-center justify-center gap-px border-s border-e border-border text-muted"
          >
            {scrollCue === "left" || scrollCue === "both" ? (
              <DiveDayIcon name="chevron-left" className="size-2.5" />
            ) : null}
            {scrollCue === "right" || scrollCue === "both" ? (
              <DiveDayIcon name="chevron-right" className="size-2.5" />
            ) : null}
          </span>
        ) : null}
        {rest.length > 0 ? (
          <MoreMenu
            hydratedKey={hydratedKey}
            root={root}
            items={rest}
            current={current}
            active={moreActive}
            pathname={pathname}
            copy={copy}
          />
        ) : null}
      </div>
    </nav>
  );
}

function MoreMenu({
  hydratedKey,
  root,
  items,
  current,
  active,
  pathname,
  copy,
}: {
  hydratedKey: string;
  root: string;
  items: readonly StaffNavItem[];
  current: StaffSection | null;
  active: boolean;
  pathname: string;
  copy: ShopSectionNavCopy;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useMenuDismissal({ open, close, inside: [rootRef], returnFocus: triggerRef });
  // Matches .animate-scale-out in globals.css — the two must move together.
  const { mounted, closing } = useExitAnimation(open, motionMs("base"));
  return (
    <div ref={rootRef} className="relative flex min-w-max flex-1 basis-0">
      <button
        type="button"
        ref={triggerRef}
        onClick={() => setOpen((shown) => !shown)}
        aria-expanded={open}
        className={`${tabClass} cursor-pointer`}
      >
        {/* Keep the touch target on the stable button while its color redraws. */}
        <span
          key={hydratedKey}
          className={`pointer-events-none contents ${active ? "font-semibold text-primary" : "font-medium text-muted"}`}
        >
          <DiveDayIcon name="more" className="size-6" />
          <span>{copy.more}</span>
        </span>
      </button>
      {mounted ? (
        <ul
          className={`absolute end-2 bottom-full mb-2 min-w-48 ${MENU_PANEL} ${closing ? "animate-scale-out" : "animate-scale-in"}`}
        >
          {items.map((item) => {
            const lit = item.section === current;
            return (
              <li key={item.section}>
                <Link
                  href={staffDestinationHref(root, item.destination)}
                  onClick={close}
                  aria-current={rowAriaCurrent(lit, pathname, root, item)}
                  className={`flex min-h-11 items-center gap-3 ${SEGMENT_CORNER} px-3 text-sm ${
                    lit
                      ? "bg-primary-tint font-semibold text-primary"
                      : "font-medium text-foreground"
                  }`}
                >
                  <StaffDestinationIcon id={item.destination.id} className="size-5" />
                  {copy.sections[item.section]}
                </Link>
              </li>
            );
          })}
          <li>
            {/* Outside the shop's routes: the copy lives on this phone, not under a shop. */}
            <Link
              href="/offline-manifest"
              onClick={close}
              className={`flex min-h-11 items-center gap-3 ${SEGMENT_CORNER} px-3 text-sm font-medium text-foreground`}
            >
              <DiveDayIcon name="boat" className="size-5" />
              {copy.savedBoats}
            </Link>
          </li>
        </ul>
      ) : null}
    </div>
  );
}
