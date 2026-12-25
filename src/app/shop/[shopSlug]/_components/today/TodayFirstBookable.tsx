import type { StaffTranslator } from "@/i18n/staff-messages";
import { publicSchedulePath } from "@/lib/public-site/public-routes";
import { FirstBookableCard } from "./FirstBookableCard";

/** The once-in-a-shop's-life share card, when the first departure lands on the board. */
export function TodayFirstBookable({
  shopSlug,
  created,
  seriesCount,
  publicScheduleUrl,
  t,
}: {
  shopSlug: string;
  created: string;
  seriesCount: number;
  publicScheduleUrl: string;
  t: StaffTranslator;
}) {
  return (
    <FirstBookableCard
      scheduleUrl={publicScheduleUrl}
      scheduleHref={publicSchedulePath(shopSlug)}
      title={created}
      seriesCount={seriesCount}
      t={t}
    />
  );
}
