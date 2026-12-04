import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { EntryShell } from "@/components/account/EntryShell";
import { DeadLink } from "@/components/DeadLink";
import { buttonClass } from "@/components/ui/button";
import { getDb } from "@/db/client";
import { boatIdFromTag, boatTagLanding, boatTagPath } from "@/features/crew-and-boats/boat-tag";
import { diverTranslator } from "@/i18n/messages";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import { auth } from "@/lib/accounts/auth";
import { authSecret } from "@/lib/accounts/auth-secret";
import { shopPath } from "@/lib/platform/staff-notices";
import { nowDate } from "@/lib/time/clock";

export const metadata: Metadata = {
  title: "Boat tag — DiveDay",
  robots: { index: false, follow: false },
};

export const instant = true;

/**
 * **A boat's tag** (glossary, "Boat tag"): the sticker by the helm. A signed-in
 * crew member of the boat's shop lands on today's roll call for this boat; one
 * signed out signs in and comes straight back here. Anyone else, and any
 * token that is not a boat's, gets the closed door.
 */
export default async function BoatTagPage({ params }: { params: Promise<{ token: string }> }) {
  await connection();
  const { token } = await params;
  const locale = await requestLocale();
  const boatId = boatIdFromTag(token, authSecret);
  if (!boatId) return <DeadLink t={diverTranslator(locale)} diveDayDoor={false} />;
  const session = await auth();
  if (!session?.user) {
    redirect(`/sign-in?${new URLSearchParams({ callbackUrl: boatTagPath(token) })}`);
  }
  const landing = await boatTagLanding(await getDb(), {
    boatId,
    personId: session.user.personId,
    now: nowDate(),
  });
  if (landing.kind === "departure") {
    redirect(shopPath(landing.shopSlug, "trips", landing.tripId, "manifest"));
  }
  if (landing.kind === "none_today") {
    const t = staffTranslator(locale);
    return (
      <EntryShell
        wordmark
        panel={false}
        title={t("dock.tagNoneTitle", { boat: landing.boatName })}
        description={t("dock.tagNoneBody")}
      >
        <Link href={shopPath(landing.shopSlug)} className={buttonClass()}>
          {t("dock.tagToday")}
        </Link>
      </EntryShell>
    );
  }
  return <DeadLink t={diverTranslator(locale)} diveDayDoor={false} />;
}
