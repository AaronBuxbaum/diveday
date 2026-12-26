import { HapticsToggle } from "@/components/HapticsToggle";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { PhoneAlerts } from "../../../../_components/PhoneAlerts";

/** What this phone does: wake for a refresh, and buzz. Per-device, not facts about the departure. */
export function ManifestDeviceSettings({
  t,
  locale,
  timeZone,
}: {
  t: StaffTranslator;
  locale: string;
  timeZone: string;
}) {
  return (
    <div className="grid gap-5">
      {/* Push is an optional device capability. The empty guard keeps a
        browser without notification support from leaving a blank inset
        behind while the device settings below keep their place. */}
      <div className="rounded-inset bg-surface-sunken/70 p-4 empty:hidden">
        <PhoneAlerts locale={locale} timeZone={timeZone} />
      </div>

      <div className="grid gap-3 empty:hidden sm:grid-cols-2">
        <HapticsToggle
          copy={{ toggleLabel: t("shared.haptics.toggleLabel") }}
          className="h-full w-full justify-start"
        />
      </div>
    </div>
  );
}
