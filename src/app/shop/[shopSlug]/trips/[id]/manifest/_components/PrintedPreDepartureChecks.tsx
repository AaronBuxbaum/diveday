import { sectionCardClass } from "@/components/ui/card";
import { StatusMark } from "@/components/ui/StatusMark";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { scopedId } from "@/lib/trips/element-id";
import type { SnagViewItem } from "./BoatSnagControls";
import type { PreDepartureCheckListItem } from "./PreDepartureCheckList";

/**
 * **The boat check on a sheet**: the list stated, never a disclosure, so the paper a captain
 * carries offline still says what was checked. No check, snag answer or note form.
 */
export function PrintedPreDepartureChecks({
  idPrefix,
  items,
  carried = [],
  t,
}: {
  /** Scopes this section's element ids to one departure — see `scopedId`. */
  idPrefix?: string;
  items: readonly PreDepartureCheckListItem[];
  /** Open snags an earlier departure of this boat handed on. */
  carried?: readonly SnagViewItem[];
  t: StaffTranslator;
}) {
  if (items.length === 0) return null;
  return (
    <section
      aria-labelledby={scopedId(idPrefix, "pre-departure-check-heading")}
      data-device-text-checklist=""
      className={sectionCardClass({ padding: "none" })}
    >
      <div className="px-4 py-3">
        <h2 className="text-base font-semibold">{t("trips.preDepartureCheck.heading")}</h2>
        <ul className="mt-1 flex flex-col gap-1">
          {items.map((item) => (
            <li key={item.id} className="text-sm">
              {/* `inline`: a bare mark is a block (preflight), and printed the
                  box above its line rather than in front of it (K-15). */}
              <StatusMark
                variant={item.checkedByLine !== undefined ? "checked" : "unchecked"}
                size="sm"
                inline
              />{" "}
              {item.printLine}
            </li>
          ))}
          {[...carried, ...items.flatMap((item) => item.snags ?? [])].map((snag) => (
            <li key={snag.id} className="text-sm font-medium">
              {snag.printLine}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
