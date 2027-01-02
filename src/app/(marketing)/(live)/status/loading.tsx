import { MarketingFooterFallback } from "@/components/MarketingFooter";
import { StatusReportFallback } from "./_components/StatusReport";

/**
 * The `/status` segment's <Suspense> boundary, and what a client navigation into it paints (ADR
 * 20260804-instant-navigation).
 */
export default function StatusLoading() {
  return (
    <div className="flex flex-1 flex-col">
      <StatusReportFallback />
      <MarketingFooterFallback />
    </div>
  );
}
