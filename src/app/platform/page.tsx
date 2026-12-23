import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { getDb } from "@/db/client";
import { requireStaffSession } from "@/features/accounts/session";
import { configuredWalletPlatforms } from "@/features/boarding/wallet-pass";
import {
  accountAddress,
  isPlatformOwner,
  listPlatformSignals,
  platformHealth,
} from "@/features/platform/platform-health";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import { founderDigestRecipient } from "@/lib/platform/platform-mail";
import { nowDate } from "@/lib/time/clock";
import { PlatformHealthFallback, PlatformHealthReport } from "./_components/PlatformHealthReport";

export const instant = true;

export async function generateMetadata(): Promise<Metadata> {
  const t = staffTranslator(await requestLocale());
  return { title: t("platform.title"), robots: { index: false, follow: false } };
}

export default function PlatformHealthPage() {
  return (
    <Suspense fallback={<PlatformHealthFallback />}>
      <PlatformHealthBody />
    </Suspense>
  );
}

/** DiveDay's own operations, not a shop's: every other signed-in person gets a 404. */
export async function PlatformHealthBody() {
  const session = await requireStaffSession();
  const db = await getDb();
  const account = await accountAddress(db, session.user.personId);
  if (!isPlatformOwner(account, founderDigestRecipient())) notFound();

  const [locale, stored] = await Promise.all([requestLocale(), listPlatformSignals(db)]);
  const off = configuredWalletPlatforms().length > 0 ? [] : ["wallet-passes"];
  return <PlatformHealthReport locale={locale} health={platformHealth(stored, nowDate(), off)} />;
}
