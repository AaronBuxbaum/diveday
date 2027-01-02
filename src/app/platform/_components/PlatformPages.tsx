import { FilterChips } from "@/components/ui/FilterChips";
import type { StaffTranslator } from "@/i18n/staff-messages";

export function PlatformPages({
  current,
  t,
}: {
  current: "health" | "analytics";
  t: StaffTranslator;
}) {
  return (
    <FilterChips
      label={t("platform.pages.label")}
      className="mb-10"
      chips={[
        {
          key: "health",
          href: "/platform",
          active: current === "health",
          label: t("platform.title"),
        },
        {
          key: "analytics",
          href: "/platform/analytics",
          active: current === "analytics",
          label: t("platform.analytics.title"),
        },
      ]}
    />
  );
}
