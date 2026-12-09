import type { Metadata } from "next";
import { connection } from "next/server";
import { EntryShell } from "@/components/account/EntryShell";
import { MarketingFooter } from "@/components/MarketingFooter";
import { TimezoneOptions } from "@/components/TimezoneOptions";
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
 * **The trip leader's door** (glossary, "Group list"): a dive club officer or
 * trip leader with no shop and no account makes a free list for one trip on
 * anyone's boat. Linked from the marketing footer, never the main nav: it is
 * a door for divers who lead, not for the shops the rest of the site sells to.
 */
export default async function GroupsPage() {
  await connection();
  const t = diverTranslator(await requestLocale());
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
        <GroupStartForm
          words={{
            name: t("groupList.start.name"),
            namePlaceholder: t("groupList.start.namePlaceholder"),
            leaderName: t("groupList.start.leaderName"),
            leaderEmail: t("groupList.start.leaderEmail"),
            tripDate: t("groupList.start.tripDate"),
            timeZone: t("groupList.start.timeZone"),
            place: t("groupList.start.place"),
            placePlaceholder: t("groupList.start.placePlaceholder"),
            boatName: t("groupList.start.boatName"),
            optional: t("common.optional"),
            submit: t("groupList.start.submit"),
            sending: t("words.busy.sending"),
            errors: {
              required: t("groupList.errors.required"),
              invalid: t("groupList.errors.invalid"),
              email: t("groupList.errors.email"),
              past: t("groupList.errors.past"),
            },
            rateLimited: t("common.rateLimited"),
          }}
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
      </EntryShell>
      <MarketingFooter />
    </div>
  );
}
