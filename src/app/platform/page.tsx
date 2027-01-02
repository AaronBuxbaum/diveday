import type { Metadata } from "next";
import { Suspense } from "react";
import { configuredWalletPlatforms } from "@/features/boarding/wallet-pass";
import { listPlatformSignals, platformHealth } from "@/features/platform/platform-health";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import { nowDate } from "@/lib/time/clock";
import { openForPlatformOwner } from "./_components/owner";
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

export async function PlatformHealthBody() {
  const db = await openForPlatformOwner();

  const [locale, stored] = await Promise.all([requestLocale(), listPlatformSignals(db)]);
  const off = configuredWalletPlatforms().length > 0 ? [] : ["wallet-passes"];
  return <PlatformHealthReport locale={locale} health={platformHealth(stored, nowDate(), off)} />;
}
