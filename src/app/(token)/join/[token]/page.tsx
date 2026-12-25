import type { Metadata } from "next";
import { connection } from "next/server";
import { EntryShell } from "@/components/account/EntryShell";
import { DeadLink } from "@/components/DeadLink";
import { getDb } from "@/db/client";
import { readJoinPage } from "@/features/groups/group-list";
import { DiverIntlProvider } from "@/i18n/DiverIntlProvider";
import { diverTranslator } from "@/i18n/messages";
import { requestLocale } from "@/i18n/request";
import { formatCalendarDate } from "@/lib/time/calendar-date";
import { DEFAULT_TIMEZONE } from "@/lib/time/timezones";
import { JoinForm } from "./JoinForm";

export const metadata: Metadata = {
  title: "Join the group — DiveDay",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export const instant = true;

/** **The shared diver link** (glossary, "Group list"): the trip, and two boxes. */
export default async function JoinPage({ params }: { params: Promise<{ token: string }> }) {
  await connection();
  const { token } = await params;
  const locale = await requestLocale();
  const t = diverTranslator(locale);
  const page = await readJoinPage(await getDb(), token);
  if (!page) return <DeadLink t={t} next={t("groupList.join.deadLinkNext")} />;
  const { list } = page;
  return (
    <div className="flex flex-1 flex-col">
      <EntryShell
        wordmark
        eyebrow={t("groupList.join.eyebrow", { leader: list.leaderName })}
        title={list.name}
        description={t("groupList.join.description", {
          date: formatCalendarDate(list.tripDate, locale),
          place: list.place,
          leader: list.leaderName,
        })}
        footer={<p>{t("groupList.join.footer")}</p>}
      >
        <DiverIntlProvider
          locale={locale}
          timeZone={DEFAULT_TIMEZONE}
          namespaces={["groupList.join", "groupList.errors", "common"]}
        >
          <JoinForm token={token} />
        </DiverIntlProvider>
      </EntryShell>
    </div>
  );
}
