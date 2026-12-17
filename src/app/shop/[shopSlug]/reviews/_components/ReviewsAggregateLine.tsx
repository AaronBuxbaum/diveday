import { Fragment } from "react";
import type { StaffTranslator } from "@/i18n/staff-messages";
import type { ReviewAggregate } from "@/lib/after-the-dive/reviews";

/**
 * **How this shop is rated, said once** (ADR 20260827-people-not-lists, decision 3; the language is
 * 20260827-clearwater-surface-language).
 */
export function ReviewsAggregateLine({
  aggregate,
  month,
  t,
  className = "",
}: {
  /** The shop's whole published record. */
  aggregate: ReviewAggregate;
  /** The same reading over the current calendar month, in the shop's own zone. */
  month: ReviewAggregate;
  t: StaffTranslator;
  className?: string;
}) {
  if (aggregate.count === 0 || aggregate.average === null) return null;
  const parts = [
    t("reviews.aggregate", {
      rating: aggregate.average.toFixed(1),
      count: aggregate.count,
    }),
  ];
  if (month.count > 0 && month.average !== null) {
    parts.push(
      t("reviews.aggregateMonth", { rating: month.average.toFixed(1), count: month.count }),
    );
  }
  return (
    <p className={`text-sm text-muted tabular-nums ${className}`.trim()}>
      {parts.map((part, index) => (
        <Fragment key={part}>
          {index > 0 ? "\u00A0· " : null}
          <span className="inline-block">{part}</span>
        </Fragment>
      ))}
    </p>
  );
}
