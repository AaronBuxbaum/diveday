import type { Metadata } from "next";
import { connection } from "next/server";
import { EntryShell } from "@/components/account/EntryShell";
import { MarketingFooter } from "@/components/MarketingFooter";
import { TimezoneOptions } from "@/components/TimezoneOptions";
import { DiverIntlProvider } from "@/i18n/DiverIntlProvider";
import { diverTranslator } from "@/i18n/messages";
import { requestLocale } from "@/i18n/request";
import { timezonePickerLabels } from "@/i18n/timezone-picker-labels";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { DEFAULT_TIMEZONE } from "@/lib/time/timezones";
import { GroupStartForm } from "./_components/GroupStartForm";

export const metadata: Metadata = {
  title: "A list for your group trip — DiveDay",
  description:
    "Free for dive clubs and trip leaders: your divers add their cards and sizes through one link, and the boat gets a tidy list.",
};

// `instant = true`: the frame paints from the static shell while the locale
// streams in behind this segment's `loading.tsx` (ADR 20260804-instant-navigation).
export const instant = true;

/**
 * **The trip leader's door** (glossary, "Group list"): a dive club officer or trip leader with no
 * shop and no account makes a free list for one trip on anyone's boat.
 */
export default async function GroupsPage() {
  await connection();
  const locale = await requestLocale();
  const t = diverTranslator(locale);
  const { groupLabels, zoneLabels } = timezonePickerLabels(t);
  return (
    <div className="flex flex-1 flex-col">
      <EntryShell
        wordmark
        homeLink
        title={t("groupList.start.title")}
        description={t("groupList.start.description")}
        footer={<p>{t("groupList.start.footer")}</p>}
      >
        <DiverIntlProvider
          locale={locale}
          timeZone={DEFAULT_TIMEZONE}
          namespaces={["groupList.start", "groupList.errors", "common"]}
        >
          <GroupStartForm
            timezoneOptions={
              <TimezoneOptions
                selected={DEFAULT_TIMEZONE}
                groupLabels={groupLabels}
                zoneLabels={zoneLabels}
              />
            }
            defaultTimeZone={DEFAULT_TIMEZONE}
            minDate={calendarDateInTimezone(nowDate(), DEFAULT_TIMEZONE)}
          />
        </DiverIntlProvider>
      </EntryShell>
      <MarketingFooter />
    </div>
  );
}
