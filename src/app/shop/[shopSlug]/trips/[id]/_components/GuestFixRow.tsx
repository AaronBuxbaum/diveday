"use client";

import { type ReactNode, useState } from "react";
import { PersonAvatar } from "@/components/PersonAvatar";
import { buttonClass } from "@/components/ui/button";
import { StatusMark } from "@/components/ui/StatusMark";
import { TapButton } from "@/components/ui/TapButton";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { GuestMenuSlot } from "./guest-actions";
import { CARD_INSET, REMEDY_ACTION, TONE_INK, type Tone } from "./trip-ink";

/** One guest the list can open in place. */
export type FixListGuest = {
  id: string;
  name: string;
  photoPath: string | null;
  /** The opened guest: fixes, then facts, then the rare actions. */
  panel: ReactNode;
};

export type FixListRow = {
  key: string;
  guestIds: string[];
  /** A row about the trip rather than a guest (no crew, a hull on two departures): its words. */
  title?: string;
  /** Every reason that stands for the guest, in one line. */
  phrase: string | null;
  tone: Tone;
  /** The row's one button, drawn by the server: Check in, Send waiver, a link. */
  control: ReactNode | null;
  /** With no control, the remedy that opens the guest in place, worded. */
  openLabel: string | null;
  /** The opened guest already offers the control (its waiver block sends it). */
  panelHoldsControl?: boolean;
  /** Undo arrival alongside a separate remedy, when this guest is already here. */
  arrivalControl?: ReactNode;
  panelHoldsArrival?: boolean;
};

/** One line of the fix list: a guest who opens in place, or a job about the trip itself. */
export function GuestFixRow({
  row,
  byId,
  openId,
  toggle,
}: {
  row: FixListRow;
  byId: ReadonlyMap<string, FixListGuest>;
  openId: string | null;
  toggle: (id: string) => void;
}) {
  const t = useStaffTranslations();
  const [menuSlot, setMenuSlot] = useState<Element | null>(null);
  const phrase = row.phrase ? (
    <span className={`block text-sm ${TONE_INK[row.tone]}`}>{row.phrase}</span>
  ) : null;
  if (row.title) {
    return (
      <li data-trip-fix={row.key} className={`flex items-center gap-3 py-3 ${CARD_INSET}`}>
        <StatusMark
          variant={row.tone === "danger" ? "danger" : "warning"}
          size="md"
          className="shrink-0"
        />
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">{row.title}</span>
          {phrase}
        </span>
        {row.control ? <div className="shrink-0">{row.control}</div> : null}
      </li>
    );
  }
  const id = row.guestIds[0];
  const guest = id ? byId.get(id) : undefined;
  if (!id || !guest) return null;
  const open = openId === id;
  return (
    <li
      id={`booking-${id}`}
      data-guest-row={id}
      className={`scroll-mt-24 ${open ? "bg-primary-tint" : ""}`}
    >
      <div
        className={`flex items-center gap-3 py-2 ${CARD_INSET} ${row.arrivalControl && !open ? "flex-wrap sm:flex-nowrap" : ""}`}
      >
        <TapButton
          data-guest-open={id}
          aria-expanded={open}
          aria-controls={`guest-panel-${id}`}
          aria-labelledby={`guest-name-${id}`}
          aria-describedby={row.phrase ? `guest-phrase-${id}` : undefined}
          onClick={() => toggle(id)}
          className="flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-lg text-start focus-visible:focus-ring-inset"
        >
          <PersonAvatar name={guest.name} photoPath={guest.photoPath} size="sm" />
          <span className="min-w-0">
            <span id={`guest-name-${id}`} className="block font-semibold [overflow-wrap:anywhere]">
              {guest.name}
            </span>
            {row.phrase ? (
              <span id={`guest-phrase-${id}`} className={`block text-sm ${TONE_INK[row.tone]}`}>
                {row.phrase}
              </span>
            ) : null}
          </span>
        </TapButton>
        <div
          className={`flex shrink-0 items-center gap-2 ${row.arrivalControl && !open ? "basis-full justify-end sm:basis-auto" : ""}`}
        >
          {!open ? row.arrivalControl : null}
          {open ? (
            <>
              {/* The opened guest's More menu draws itself here (`GuestMoreMenu`). */}
              <span ref={setMenuSlot} />
              <TapButton
                onClick={() => toggle(id)}
                className={buttonClass({ variant: "ghost", size: "sm" })}
              >
                {t("trips.fixList.close")}
              </TapButton>
            </>
          ) : (
            (row.control ??
            (row.openLabel ? (
              <TapButton onClick={() => toggle(id)} className={REMEDY_ACTION}>
                {row.openLabel}
              </TapButton>
            ) : null))
          )}
        </div>
      </div>
      {open ? (
        <div id={`guest-panel-${id}`} className={`border-t border-border pt-4 pb-5 ${CARD_INSET}`}>
          {row.control && !row.panelHoldsControl ? <div className="mb-4">{row.control}</div> : null}
          {row.arrivalControl && !row.panelHoldsArrival ? (
            <div className="mb-4">{row.arrivalControl}</div>
          ) : null}
          <GuestMenuSlot value={menuSlot ?? "drawing"}>{guest.panel}</GuestMenuSlot>
        </div>
      ) : null}
    </li>
  );
}
