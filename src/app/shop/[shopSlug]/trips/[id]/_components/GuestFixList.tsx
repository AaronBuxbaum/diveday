"use client";

import { type ReactNode, useState } from "react";
import { flushSync } from "react-dom";
import { useLandedFragment } from "@/components/use-landed-fragment";
import type { FixListGuest } from "./GuestFixRow";
import { type FixListSection, GuestFixSection } from "./GuestFixSection";
import { QUIET_ACTION } from "./trip-ink";

export type { FixListGuest, FixListRow } from "./GuestFixRow";
export type { FixListSection } from "./GuestFixSection";

/**
 * **The guest list as a fix list** (ADR 20261117-trip-page-clock): who can't board yet, each with
 * the one button that fixes it; who is worth a minute; at Check-in who is still to come, each with
 * Check in; and everyone else folded into one line.
 */
export function GuestFixList({
  sections,
  guests,
  top,
  addGuest,
  initialOpenId,
}: {
  sections: FixListSection[];
  guests: FixListGuest[];
  /** Above the groups: the desk's bar at Check-in. */
  top: ReactNode;
  addGuest: { href: string; label: string } | null;
  initialOpenId: string | undefined;
}) {
  // The guests' ids, not the array's identity: a refresh draws a new array.
  const ids = guests.map((guest) => guest.id).join(" ");
  const isListed = (id: string) => guests.some((guest) => guest.id === id);
  // A refused action names its guest (`bid`), and the list opens them, again on each new naming.
  const named = initialOpenId && isListed(initialOpenId) ? initialOpenId : null;
  const [openId, setOpenId] = useState(named);
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
  const naming = `${initialOpenId ?? ""} ${ids}`;
  const [seenNaming, setSeenNaming] = useState(naming);
  if (naming !== seenNaming) {
    setSeenNaming(naming);
    if (named) setOpenId(named);
  }

  // A deep link (`#booking-…`, `#move-booking-…`) opens that guest, unless the page named one.
  useLandedFragment((fragment, how) => {
    const linked = fragment.match(/^(?:move-)?booking-(.+)$/)?.[1];
    if (linked && isListed(linked) && !(how === "arrival" && named)) setOpenId(linked);
  }, ids);

  const toggle = (id: string) => {
    const next = openId === id ? null : id;
    // Drawn now, so the row scrolls into view at its opened height.
    flushSync(() => setOpenId(next));
    const url = new URL(window.location.href);
    url.hash = next ? `booking-${next}` : "roster";
    window.history.replaceState(window.history.state, "", url);
    if (next) document.getElementById(`booking-${next}`)?.scrollIntoView?.({ block: "nearest" });
  };
  const unfold = (key: string) =>
    setUnfolded((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const byId = new Map(guests.map((guest) => [guest.id, guest]));
  const lastFolded = sections.findLast((section) => section.folded && section.rows.length)?.key;

  return (
    <div
      data-guest-folios
      data-guest-folio={openId ?? undefined}
      className="space-y-6 sm:space-y-8"
    >
      {top}
      {sections.map((section) => (
        <GuestFixSection
          key={section.key}
          {...{ section, byId, openId, toggle, unfolded, unfold }}
          addGuest={section.key === lastFolded ? addGuest : null}
        />
      ))}
      {addGuest && !lastFolded ? (
        <a href={addGuest.href} className={QUIET_ACTION}>
          {addGuest.label}
        </a>
      ) : null}
    </div>
  );
}
