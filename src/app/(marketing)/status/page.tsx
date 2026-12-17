import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { MarketingFooter, MarketingFooterFallback } from "@/components/MarketingFooter";
import { checkDatabase } from "@/features/platform/health";
import { overallPlatformStatus, type PlatformComponent } from "@/features/platform/platform-status";
import { requestLocale } from "@/i18n/request";
import { SUPPORT_EMAIL } from "@/lib/platform/platform-mail";
import { openGraphSite } from "@/lib/public-site/site-metadata";
import { nowDate } from "@/lib/time/clock";
import { formatDateTimeTz } from "@/lib/time/format";
import { StatusReport, StatusReportFallback } from "./_components/StatusReport";

// `instant = true`: the chrome and the page's shape paint immediately from
// `loading.tsx` while the checks below run (ADR 20260804-instant-navigation).
export const instant = true;

export const metadata: Metadata = {
  title: "DiveDay status",
  description: "Whether DiveDay is running right now, checked when you open the page.",
  alternates: { canonical: "/status" },
  openGraph: {
    // `openGraphSite` rather than `sharedLinkCard`: no card image of its own,
    // and Next merges `metadata` shallowly, so a page-level `openGraph` block
    // that omitted this would drop `og:site_name` (src/lib/public-site/site-metadata.ts).
    ...openGraphSite,
    title: "DiveDay status",
    description: "Whether DiveDay is running right now.",
    url: "/status",
  },
  twitter: {
    card: "summary",
    title: "DiveDay status",
    description: "Whether DiveDay is running right now.",
  },
  // Not indexed.
  robots: { index: false, follow: true },
};

/**
 * The page a shop owner opens when they think DiveDay is down. See ADR
 * 20260907-external-uptime-monitor. ## Nothing here is cacheable No `"use cache"` anywhere near the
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
