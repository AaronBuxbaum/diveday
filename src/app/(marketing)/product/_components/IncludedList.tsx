"use client";

import { useState } from "react";
import { DiveDayIcon } from "@/components/DiveDayIcon";
import { buttonClass } from "@/components/ui/button";
import { TapButton } from "@/components/ui/TapButton";

/** How many lines a phone shows before "Show all". */
export const INCLUDED_PREVIEW_COUNT = 5;

/**
 * One row: a rule under every row, and over the first row of each column (the
 * second row is the right column's first from `sm`).
 */
const ROW_CLASS =
  "flex gap-3 border-b border-border py-3.5 leading-6 first:border-t sm:[&:nth-child(2)]:border-t";

/**
 * **A feature page's "What's in it" list**. The list is the whole group from the capability index,
 * ten to sixteen lines, so on a phone it folds behind one button rather than run two screens
 * between the steps and the first question.
 */
export function IncludedList({ items, showAllLabel }: { items: string[]; showAllLabel: string }) {
  const [expanded, setExpanded] = useState(false);
  const collapsible = items.length > INCLUDED_PREVIEW_COUNT;
  return (
    <>
      <ul className="grid gap-x-10 sm:grid-cols-2">
        {items.map((item, index) => (
          <li
            key={item}
            className={
              !expanded && index >= INCLUDED_PREVIEW_COUNT
                ? `${ROW_CLASS} max-sm:hidden`
                : ROW_CLASS
            }
          >
            <DiveDayIcon name="check" className="mt-1 size-4 shrink-0 text-primary" />
            <span>{item}</span>
          </li>
        ))}
      </ul>
      {collapsible && !expanded ? (
        <TapButton
          onClick={() => setExpanded(true)}
          className={buttonClass({ variant: "secondary", className: "mt-4 w-full sm:hidden" })}
        >
          {showAllLabel}
        </TapButton>
      ) : null}
    </>
  );
}
