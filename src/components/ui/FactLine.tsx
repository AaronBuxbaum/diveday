import type { ReactNode } from "react";
import { byPlace } from "@/components/ui/by-place";

/**
 * One fact: a string is our own copy, kept whole; an object carries its own ink or `wraps` free text
 * a shop typed. A blank fact is dropped.
 */
export type Fact =
  | string
  | { value: ReactNode; className?: string; wraps?: boolean }
  | null
  | undefined
  | false;

/** A no-break space, the dot, then the one ordinary space: no line opens with "·". */
export const FACT_SEPARATOR = " · ";

/**
 * A line of facts that wraps only between them, each fact `whitespace-nowrap` unless `wraps`. Inline
 * content, no box. `joinFacts` (`src/lib/time/format.ts`) is the string twin for free text.
 */
export function FactLine({
  facts,
  empty = null,
  separatorClassName,
}: {
  facts: readonly Fact[];
  /** When no fact survives, e.g. "Not set". */
  empty?: ReactNode;
  /** The dots' own ink; the break space after them stays outside. */
  separatorClassName?: string;
}) {
  const kept = facts.flatMap((fact) => {
    if (fact === null || fact === undefined || fact === false) return [];
    if (typeof fact === "string") return fact.trim() ? [{ value: fact }] : [];
    return fact.value === null || fact.value === undefined || fact.value === "" ? [] : [fact];
  });
  if (kept.length === 0) return <>{empty}</>;
  const separator = separatorClassName ? (
    <>
      <span className={separatorClassName}>{FACT_SEPARATOR.trimEnd()}</span>{" "}
    </>
  ) : (
    FACT_SEPARATOR
  );
  return (
    <>
      {byPlace(kept, (fact, index) => {
        const nowrap = "wraps" in fact && fact.wraps ? "" : "whitespace-nowrap";
        const ink = "className" in fact && fact.className ? fact.className : "";
        const className = `${nowrap} ${ink}`.trim();
        return (
          <>
            {index > 0 ? separator : null}
            <span className={className || undefined}>{fact.value}</span>
          </>
        );
      })}
    </>
  );
}
