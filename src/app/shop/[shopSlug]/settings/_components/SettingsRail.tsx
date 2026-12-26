"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { DisclosureCaret } from "@/components/ui/DisclosureCaret";
import { GroupLabel } from "@/components/ui/group-label";
import { DoorChevron } from "@/components/ui/ledger";
import { RAIL_ROW_CLASS, RAIL_ROW_CURRENT, RAIL_ROW_IDLE } from "@/components/ui/rail";
import { TapButton } from "@/components/ui/TapButton";
import { useScrollEdges } from "@/components/use-scroll-edges";
import { useSettledReveal } from "@/components/use-settled-reveal";
import { useWindowValue } from "@/components/use-window-value";
import {
  BASICS_GROUP_ID,
  currentSettingsRailRowId,
  SETTINGS_GROUPS,
  type SettingsRailRow,
} from "../settings-groups";
import { SETTINGS_SELECTION_EVENT } from "./SettingsSelection";
import {
  SETTINGS_RAIL_COLUMN_CLASS,
  SETTINGS_RAIL_CONTENT_CLASS,
  SETTINGS_RAIL_FRAME_CLASS,
  SETTINGS_RAIL_LABEL_CLASS,
  SETTINGS_RAIL_LABEL_WORDS_CLASS,
} from "./settings-rail-geometry";

/**
 * **The settings rail** — the left column of ADR 20260827-clearwater-surface-language's decision 6,
 * "Settings is a rail and a pane".
 */

export type SettingsRailGroupView = {
  id: string;
  label: string;
  rows: readonly SettingsRailRow[];
};

export function SettingsRail({
  groups,
  labels,
  badges,
  shopBasePath,
  ariaLabel,
  restLabel,
}: {
  groups: readonly SettingsRailGroupView[];
  /** Row id → the word on the row. Resolved on the server; this is chrome. */
  labels: Readonly<Record<string, string>>;
  /** Row id → its one warning word, when a summary reader produced one. */
  badges?: Readonly<Record<string, string>>;
  /** `/shop/<slug>`, so a row composes its own destination. */
  shopBasePath: string;
  ariaLabel: string;
  restLabel: string;
}) {
  const pathname = usePathname();
  const sectionId = useSelectedSection(groups);
  const rows = groups.flatMap((group) => group.rows);
  const currentId = currentSettingsRailRowId(rows, {
    pathname,
    basePath: shopBasePath,
    sectionId,
  });
  const hubPath = `${shopBasePath}/settings`;
  const onHub = pathname === hubPath;
  const currentGroupId =
    groups.find((group) => group.rows.some((row) => row.id === currentId))?.id ??
    (onHub ? sectionId : null);
  const place = `${pathname}#${sectionId ?? ""}`;
  const [toggled, setToggled] = useState<{ place: string; open: boolean } | null>(null);
  const restOpen =
    toggled?.place === place
      ? toggled.open
      : currentGroupId !== null && currentGroupId !== BASICS_GROUP_ID;
  const scrollerRef = useRef<HTMLDivElement>(null);
  const settled = useSettledReveal(scrollerRef, currentId, revealCurrentRow);
  const edges = useScrollEdges(scrollerRef);

  const drawGroup = (group: SettingsRailGroupView) => {
    const isCurrentGroup = group.id === currentGroupId;
    return (
      <div key={group.id} className="contents lg:block">
        <GroupLabel
          id={`settings-rail-${group.id}`}
          tone={isCurrentGroup ? "primary" : "muted"}
          className={`settings-rail-label sticky top-0 z-10 hidden ${SETTINGS_RAIL_LABEL_CLASS} lg:block`}
        >
          <span className={SETTINGS_RAIL_LABEL_WORDS_CLASS}>{group.label}</span>
        </GroupLabel>
        <ul
          aria-labelledby={`settings-rail-${group.id}`}
          className="flex w-max items-stretch gap-1 lg:block lg:w-auto"
        >
          {group.rows.map((row) => {
            const selected = row.id === currentId;
            const badge = badges?.[row.id];
            const isDoor = row.target.kind === "route";
            return (
              <li key={row.id} className="shrink-0 lg:shrink">
                <RailLink
                  href={
                    row.target.kind === "route"
                      ? `${shopBasePath}${row.target.path}`
                      : `${onHub ? "" : hubPath}#${row.target.id}`
                  }
                  sameDocument={row.target.kind !== "route" && onHub}
                  selected={selected}
                >
                  <span className="min-w-0 text-pretty">{labels[row.id]}</span>
                  {badge || isDoor ? (
                    <span className="flex shrink-0 items-center gap-2">
                      {badge ? (
                        <Badge tone="warning" size="sm" toneMark={false}>
                          {badge}
                        </Badge>
                      ) : null}
                      {isDoor ? <DoorChevron /> : null}
                    </span>
                  ) : null}
                </RailLink>
              </li>
            );
          })}
        </ul>
      </div>
    );
  };

  return (
    <nav aria-label={ariaLabel} className={`relative ${SETTINGS_RAIL_COLUMN_CLASS}`}>
      <div
        ref={scrollerRef}
        id="settings-rail-content"
        data-settings-rail-scroller
        data-rail-settled={settled ? "" : undefined}
        data-more-below={edges.below ? "" : undefined}
        data-more-start={edges.start ? "" : undefined}
        data-more-end={edges.end ? "" : undefined}
        className={`${SETTINGS_RAIL_FRAME_CLASS} overflow-y-hidden lg:overflow-x-hidden lg:overflow-y-auto`}
      >
        <div className={SETTINGS_RAIL_CONTENT_CLASS}>
          {groups.filter((group) => group.id === BASICS_GROUP_ID).map(drawGroup)}
          <TapButton
            aria-expanded={restOpen}
            onClick={() => setToggled({ place, open: !restOpen })}
            className={`${RAIL_ROW_CLASS} ${RAIL_ROW_IDLE} w-max shrink-0 justify-between gap-2 whitespace-nowrap text-base! lg:w-full lg:text-sm!`}
          >
            {restLabel}
            <DisclosureCaret direction="down" className={restOpen ? "rotate-180" : undefined} />
          </TapButton>
          {restOpen ? groups.filter((group) => group.id !== BASICS_GROUP_ID).map(drawGroup) : null}
        </div>
      </div>
    </nav>
  );
}

/**
 * Scroll the rail's own box so its current row is in sight when it is not: along the phone's
 * horizontal bar, below the desktop box's fold, or under a group label stuck at the top.
 */
function revealCurrentRow(scroller: HTMLElement, { recentre }: { recentre: boolean }) {
  const row = scroller.querySelector<HTMLElement>('[aria-current="true"]');
  if (!row) return;
  // Re-measure after a resize or route change; a banner above the rail can
  // make its CSS maximum taller than the space actually left on screen.
  scroller.style.maxHeight = "";
  let box = scroller.getBoundingClientRect();
  if (box.height === 0) return;
  if (scroller.scrollWidth > scroller.clientWidth + 1) {
    const rect = row.getBoundingClientRect();
    // Untouched, the bar centres the row from the layout alone, as the desktop
    // map does; a row "already in sight" would keep wherever an earlier width
    // left it, so a capture taken after a resize differed by the old position.
    if (!recentre && rect.left >= box.left && rect.right <= box.right) return;
    scroller.scrollLeft += rect.left + rect.width / 2 - (box.left + box.width / 2);
    return;
  }
  if (box.bottom > window.innerHeight) {
    scroller.style.maxHeight = `${Math.max(0, window.innerHeight - box.top - 4)}px`;
    box = scroller.getBoundingClientRect();
  }
  const rect = row.getBoundingClientRect();
  const label = row.closest("ul")?.previousElementSibling;
  const cover = label instanceof HTMLElement ? label.getBoundingClientRect().height : 0;
  // While rows sit below the fold the box's foot fades out (`data-more-below`
  // in globals.css), so a current row in that last 3rem is washed out, not in
  // sight: "Calendar subscriptions" at the rail's foot read as nearly blank.
  const fade =
    scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 1
      ? 3 * (Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16)
      : 0;
  // A demo banner or other chrome can put the bottom of the rail below the
  // viewport even when the row fits inside the rail's own scroll box.
  const visibleBottom = Math.min(box.bottom, window.innerHeight);
  if (!recentre && rect.top >= box.top + cover && rect.bottom <= visibleBottom - fade) return;
  scroller.scrollTop += rect.top + rect.height / 2 - (box.top + visibleBottom) / 2;
  settleOnRowEdge(scroller, box);
  if (scroller.style.maxHeight) {
    const overflow = row.getBoundingClientRect().bottom - visibleBottom;
    if (overflow > 0) scroller.scrollTop += overflow;
  }
}

/** Finish the move on a row's edge. */
function settleOnRowEdge(scroller: HTMLElement, box: DOMRect) {
  const stuck = Array.from(scroller.querySelectorAll<HTMLElement>(".settings-rail-label")).find(
    (label) => Math.abs(label.getBoundingClientRect().top - box.top) < 1,
  );
  if (!stuck) return;
  const labelBottom = stuck.getBoundingClientRect().bottom;
  const cut = Array.from(scroller.querySelectorAll("li"))
    .map((item) => item.getBoundingClientRect())
    .find((item) => item.bottom > labelBottom);
  if (cut && cut.top < labelBottom) scroller.scrollTop -= labelBottom - cut.top;
}

function RailLink({
  href,
  sameDocument,
  selected,
  children,
}: {
  href: string;
  /** A `#fragment` on the page already open: a plain anchor, so the browser's
   * own reveal algorithm opens the target row and scrolls to it. */
  sameDocument: boolean;
  selected: boolean;
  children: React.ReactNode;
}) {
  // The page rail's one row, ringed inside itself (`ui/rail.ts` says why);
  // `justify-between` keeps a warning badge on the row's far edge.
  const className = `${RAIL_ROW_CLASS} w-max justify-between gap-2 whitespace-nowrap text-base! lg:w-full lg:whitespace-normal lg:text-sm! ${
    selected ? RAIL_ROW_CURRENT : RAIL_ROW_IDLE
  }`;
  const current = selected ? ("true" as const) : undefined;
  if (sameDocument) {
    return (
      <a href={href} aria-current={current} className={className}>
        {children}
      </a>
    );
  }
  return (
    <Link href={href} aria-current={current} className={className}>
      {children}
    </Link>
  );
}

/** The hub shows one section, identified by its fragment or saved notice. */
function useSelectedSection(groups: readonly SettingsRailGroupView[]): string | null {
  const sectionIds = groups
    .flatMap((group) => group.rows)
    .flatMap((row) => (row.target.kind === "section" ? [row.target.id] : []))
    .join(",");
  return useWindowValue(
    null,
    ["hashchange", SETTINGS_SELECTION_EVENT],
    sectionIds,
    selectedSection,
  );
}

function selectedSection(sectionIds: string, event: Event | null): string | null {
  const sections = sectionIds.split(",").filter(Boolean);
  if (event?.type === SETTINGS_SELECTION_EVENT) {
    const selected = String(event instanceof CustomEvent ? event.detail : undefined);
    const group = SETTINGS_GROUPS.find(({ id }) => `group:${id}` === selected);
    return sections.find((id) => id === selected) ?? group?.id ?? null;
  }
  const fragment = window.location.hash.slice(1);
  const saved = new URLSearchParams(window.location.search).get("saved");
  return (
    sections.find((id) => id === fragment) ??
    SETTINGS_GROUPS.find((group) => group.id === fragment)?.id ??
    sections.find((id) => id === saved) ??
    BASICS_GROUP_ID
  );
}
