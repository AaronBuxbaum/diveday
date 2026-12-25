import type { StaffTranslator } from "@/i18n/staff-messages";

/** "2h ago": how long since a seat was offered, from the clock the caller reads. */
export function offeredAgoText(t: StaffTranslator, at: Date, now: Date): string {
  const mins = Math.max(0, Math.round((now.getTime() - at.getTime()) / 60000));
  if (mins < 1) return t("trips.whoWantsIn.justNow");
  if (mins < 60) return t("trips.whoWantsIn.minutesAgo", { mins });
  const hours = Math.round(mins / 60);
  if (hours < 24) return t("trips.whoWantsIn.hoursAgo", { hours });
  return t("trips.whoWantsIn.daysAgo", { days: Math.round(hours / 24) });
}
