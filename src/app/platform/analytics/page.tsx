import type { Metadata } from "next";
import { Suspense } from "react";
import { readSiteReport } from "@/features/reports/site-report";
import { sitePeriod } from "@/features/reports/site-totals";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import { nowDate } from "@/lib/time/clock";
import { openForPlatformOwner } from "../_components/owner";
import { SiteReportFallback, SiteReportView } from "./_components/SiteReportView";

export const instant = true;

export async function generateMetadata(): Promise<Metadata> {
  const t = staffTranslator(await requestLocale());
  return { title: t("platform.analytics.title"), robots: { index: false, follow: false } };
}

type Props = { searchParams: Promise<{ days?: string | string[] }> };

export default function AnalyticsPage({ searchParams }: Props) {
  return (
    <Suspense fallback={<SiteReportFallback />}>
      <AnalyticsBody searchParams={searchParams} />
    </Suspense>
  );
}

export async function AnalyticsBody({ searchParams }: Props) {
  const db = await openForPlatformOwner();
  const [{ days }, locale] = await Promise.all([searchParams, requestLocale()]);
  const report = await readSiteReport(db, sitePeriod(days, nowDate()));
  return <SiteReportView locale={locale} report={report} />;
}
