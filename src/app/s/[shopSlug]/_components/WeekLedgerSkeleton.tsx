import { Fragment } from "react";
import {
  DAY_LABEL_COLUMN_CLASS,
  DAY_NUMERAL_CLASS,
  WEEK_ROW_BOX_CLASS,
  WEEK_TIME_RAIL_CLASS,
} from "./WeekLedger";

/**
 * **The week ledger drawn as bars** — two days of two departures, each rule and row in
 * `WeekLedger`'s own box, for a skeleton that stands in for the list.
 */
export function WeekLedgerSkeleton() {
  return (
    <div className="-mb-4 flex animate-pulse flex-col sm:-mb-5">
      {[0, 1].map((day) => (
        <Fragment key={day}>
          <div className="mt-8 flex items-center gap-3 pt-2 pb-3 first:mt-0">
            <div className={`${DAY_NUMERAL_CLASS} h-8 rounded bg-surface-sunken`} />
            <div className={`${DAY_LABEL_COLUMN_CLASS} h-10 gap-2`}>
              <div className="h-3 w-10 rounded bg-surface-sunken" />
              <div className="h-3 w-10 rounded bg-surface-sunken" />
            </div>
            <div className="h-px flex-1 bg-border" />
          </div>
          {[0, 1].map((row) => (
            <div key={row} className={`${WEEK_ROW_BOX_CLASS} lg:items-baseline`}>
              <div className={WEEK_TIME_RAIL_CLASS}>
                <LineBar height="h-6" width="w-36" />
              </div>
              <div className="min-w-0 flex-1">
                <LineBar height="h-6" width="w-56 max-w-full" />
                <LineBar height="mt-1 h-5" width="w-64 max-w-full" />
              </div>
              <LineBar height="h-6" width="w-24" />
            </div>
          ))}
        </Fragment>
      ))}
    </div>
  );
}

/** One line box, holding a bar a little shorter than the line so two lines read as two. */
function LineBar({ height, width }: { height: string; width: string }) {
  return (
    <div className={`flex ${height} items-center`}>
      <div className={`h-3/4 ${width} rounded bg-surface-sunken`} />
    </div>
  );
}
