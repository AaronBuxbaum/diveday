import type { ReactNode } from "react";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { CheckInQueueRefresh } from "../_arrivals/CheckInQueueRefresh";

/**
 * Pull-to-refresh while the desk is open — a phone at the counter re-reads the list with the same
 * gesture the boat's roll call uses.
 */
export function DeskRefresh({
  open,
  t,
  children,
}: {
  open: boolean;
  t: StaffTranslator;
  children: ReactNode;
}) {
  if (!open) return <>{children}</>;
  return (
    <CheckInQueueRefresh
      copy={{
        pulling: t("checkIn.pullToRefresh.pulling"),
        release: t("checkIn.pullToRefresh.release"),
        refreshing: t("checkIn.pullToRefresh.refreshing"),
      }}
    >
      <div className="space-y-10">{children}</div>
    </CheckInQueueRefresh>
  );
}
