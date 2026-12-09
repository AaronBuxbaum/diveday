import type { Metadata } from "next";
import { connection } from "next/server";
import { EntryShell } from "@/components/account/EntryShell";
import { DeadLink } from "@/components/DeadLink";
import { getDb } from "@/db/client";
import { readJoinPage } from "@/features/groups/group-list";
import { diverTranslator } from "@/i18n/messages";
import { requestLocale } from "@/i18n/request";
import { formatCalendarDate } from "@/lib/time/calendar-date";
import { JoinForm } from "./JoinForm";

export const metadata: Metadata = {
  title: "Join the group — DiveDay",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export const instant = true;

/**
 * **The shared diver link** (glossary, "Group list"): the trip, and two
 * boxes. It names the leader and the trip and nobody else on it.
 */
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
        <JoinForm
          token={token}
          words={{
            fullName: t("groupList.join.fullName"),
            email: t("groupList.join.email"),
            submit: t("groupList.join.submit"),
            sending: t("words.busy.saving"),
            errors: {
              required: t("groupList.errors.required"),
              invalid: t("groupList.errors.invalid"),
              email: t("groupList.errors.email"),
              past: t("groupList.errors.past"),
            },
            rateLimited: t("common.rateLimited"),
            full: t("groupList.join.full"),
          }}
        />
      </EntryShell>
    </div>
  );
}
