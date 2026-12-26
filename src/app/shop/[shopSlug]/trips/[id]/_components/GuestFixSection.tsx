"use client";

import type { ReactNode } from "react";
import { sectionCardClass } from "@/components/ui/card";
import { StatusMark } from "@/components/ui/StatusMark";
import { TapButton } from "@/components/ui/TapButton";
import { type FixListGuest, type FixListRow, GuestFixRow } from "./GuestFixRow";
import { CARD_HEADING, CARD_INSET, NamesLine, QUIET_ACTION } from "./trip-ink";

export type FixListSection = {
  key: string;
  label: string;
  tone: "danger" | "default";
  /** Everyone fine, folded into one line of names until it is opened. */
  folded?: { names: string; mark: "success" | "none" };
  /**
   * Everyone fine as one counted line ("8 guests are ready"), whose toggle
   * ("All guests") lists them under it.
   */
  summary?: { label: string; phrase: string | null; toggle: string; rows: FixListRow[] };
  /** A card with no heading: the summary line and what follows it say it all. */
  headless?: boolean;
  /** Quiet lines at the card's foot ("Crew and plan are set"). */
  after?: ReactNode;
  /** One quiet fact the whole card shares, said once on its heading row ("Reminder goes out …"). */
  note?: string;
  /** One message to the whole group ("Ask all 3"), beside its count. Never a record. */
  action?: ReactNode;
  rows: FixListRow[];
};

/** One card of the fix list: its heading or folded line, its rows, and what stands at its foot. */
export function GuestFixSection({
  section,
  byId,
  openId,
  toggle,
  unfolded,
  unfold,
  addGuest,
}: {
  section: FixListSection;
  byId: ReadonlyMap<string, FixListGuest>;
  openId: string | null;
  toggle: (id: string) => void;
  /** The folds the reader has opened: a section's key, or `<key>:summary`. */
  unfolded: ReadonlySet<string>;
  unfold: (key: string) => void;
  /** Its door, on the last folded card alone. */
  addGuest: { href: string; label: string } | null;
}) {
  const summaryRows = section.summary?.rows ?? [];
  if (section.rows.length === 0 && summaryRows.length === 0 && !section.after) return null;
  const holdsOpen = [...section.rows, ...summaryRows].some(
    (row) => openId && row.guestIds.includes(openId),
  );
  const expanded = !section.folded || holdsOpen || unfolded.has(section.key);
  const summaryOpen = holdsOpen || unfolded.has(`${section.key}:summary`);
  const rowList = (rows: FixListRow[], className = "") => (
    <ul className={`divide-y divide-border ${className}`}>
      {rows.map((row) => (
        <GuestFixRow key={row.key} row={row} byId={byId} openId={openId} toggle={toggle} />
      ))}
    </ul>
  );
  return (
    <section
      aria-label={section.label}
      data-fix-group={section.key}
      className={sectionCardClass({ padding: "none", className: "overflow-hidden" })}
    >
      {section.folded ? (
        <NamesLine
          label={section.label}
          names={section.folded.names}
          lead={
            section.folded.mark === "success" ? (
              <StatusMark variant="success" size="md" className="shrink-0" />
            ) : null
          }
          toggle={{
            expanded,
            onToggle: () => unfold(section.key),
            data: { "data-fix-fold": section.key },
          }}
          action={
            addGuest ? (
              <a href={addGuest.href} className={QUIET_ACTION}>
                {addGuest.label}
              </a>
            ) : null
          }
        />
      ) : section.headless ? null : (
        <div className={`flex items-baseline justify-between gap-4 pt-4 pb-1 ${CARD_INSET}`}>
          <div className="min-w-0">
            <h3
              className={`${CARD_HEADING} ${section.tone === "danger" ? "text-danger" : "text-foreground"}`}
            >
              {section.label}
            </h3>
            {section.note ? <p className="text-sm text-muted">{section.note}</p> : null}
          </div>
          <span className="flex items-center gap-3">
            {section.action}
            {/* People, not reasons: a guest is on one row. */}
            <span className="text-sm text-muted tabular-nums">
              {[...section.rows, ...summaryRows].filter((row) => !row.title).length || null}
            </span>
          </span>
        </div>
      )}
      {section.summary && summaryRows.length > 0 ? (
        <div className="border-b border-border last:border-b-0">
          <NamesLine
            label={section.summary.label}
            names={section.summary.phrase}
            lead={<StatusMark variant="success" size="md" className="shrink-0" />}
            action={
              <TapButton
                data-fix-fold={`${section.key}:summary`}
                aria-expanded={summaryOpen}
                onClick={() => unfold(`${section.key}:summary`)}
                className={QUIET_ACTION}
              >
                {section.summary.toggle}
              </TapButton>
            }
          />
          {summaryOpen ? rowList(summaryRows, "border-t border-border") : null}
        </div>
      ) : null}
      {expanded && section.rows.length > 0
        ? rowList(section.rows, section.folded ? "border-t border-border" : "")
        : null}
      {section.after ? (
        <div className="divide-y divide-border border-t border-border first:border-t-0">
          {section.after}
        </div>
      ) : null}
    </section>
  );
}
