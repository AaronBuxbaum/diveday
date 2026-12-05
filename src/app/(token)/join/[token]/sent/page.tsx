import type { Metadata } from "next";
import { connection } from "next/server";
import { EntryDone } from "@/components/account/EntryShell";
import { diverTranslator } from "@/i18n/messages";
import { requestLocale } from "@/i18n/request";

export const metadata: Metadata = {
  title: "Check your email — DiveDay",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export const instant = true;

/** The address already had answers saved: their own link is on its way to it. */
export default async function JoinSentPage() {
  await connection();
  const t = diverTranslator(await requestLocale());
  return (
    <div className="flex flex-1 flex-col">
      <EntryDone
        wordmark
        glyph="sent"
        title={t("groupList.join.sentTitle")}
        text={t("groupList.join.sentText")}
      />
    </div>
  );
}
