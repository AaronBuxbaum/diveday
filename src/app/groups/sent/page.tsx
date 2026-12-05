import type { Metadata } from "next";
import { connection } from "next/server";
import { EntryDone } from "@/components/account/EntryShell";
import { diverTranslator } from "@/i18n/messages";
import { requestLocale } from "@/i18n/request";

export const metadata: Metadata = {
  title: "Check your email — DiveDay",
  robots: { index: false, follow: false },
};

export const instant = true;

/** After a list is made: its link is on the way to the leader's inbox. */
export default async function GroupSentPage() {
  await connection();
  const t = diverTranslator(await requestLocale());
  return (
    <div className="flex flex-1 flex-col">
      <EntryDone
        wordmark
        homeLink
        glyph="sent"
        title={t("groupList.sent.title")}
        text={t("groupList.sent.text")}
      />
    </div>
  );
}
