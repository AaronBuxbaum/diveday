import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { MarketingFooter, MarketingFooterFallback } from "@/components/MarketingFooter";
import { checkDatabase } from "@/features/platform/health";
import { overallPlatformStatus, type PlatformComponent } from "@/features/platform/platform-status";
import { requestLocale, requestTranslator } from "@/i18n/request";
import { SUPPORT_EMAIL } from "@/lib/platform/platform-mail";
import { openGraphSite } from "@/lib/public-site/site-metadata";
import { nowDate } from "@/lib/time/clock";
import { formatDateTimeTz } from "@/lib/time/format";
import { StatusReport, StatusReportFallback } from "./_components/StatusReport";

// `instant = true`: the chrome and the page's shape paint immediately from
// `loading.tsx` while the checks below run (ADR 20260804-instant-navigation).
export const instant = true;

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await requestTranslator();
  const title = t("marketing.status.meta.title");
  const share = { title, description: t("marketing.status.meta.shareDescription") };
  return {
    title,
    description: t("marketing.status.meta.description"),
    alternates: { canonical: "/status" },
    openGraph: { ...openGraphSite, ...share, url: "/status" },
    twitter: { card: "summary", ...share },
    robots: { index: false, follow: true },
  };
}

/**
 * The page a shop owner opens when they think DiveDay is down. See ADR
 * 20260907-external-uptime-monitor. Nothing here is cacheable: no `"use cache"` anywhere near the
 * body, unlike every other marketing page.
 */
export default async function StatusPage() {
  return (
    <div className="flex flex-1 flex-col">
      <Suspense fallback={<StatusReportFallback />}>
        <StatusBody />
      </Suspense>
      <Suspense fallback={<MarketingFooterFallback />}>
        <MarketingFooter />
      </Suspense>
    </div>
  );
}

/** Runs the checks, then hands codes and finished strings to the view. */
async function StatusBody() {
  // The same line `/api/health` opens with, for the same reason.
  await connection();

  const [locale, database] = await Promise.all([requestLocale(), checkDatabase()]);

  const components: PlatformComponent[] = [
    // Not a check: there is a page, so the app is serving.
    { id: "serving", state: "up" },
    { id: "database", state: database },
  ];

  return (
    <StatusReport
      locale={locale}
      status={overallPlatformStatus(components)}
      components={components}
      // UTC, named on the page: the reader is anonymous, so there is no shop timezone to render in,
      // and an unlabelled time on an incident page is the one that gets misread by hours.
      checkedAt={formatDateTimeTz(nowDate(), locale, "UTC")}
      supportEmail={SUPPORT_EMAIL}
    />
  );
}
