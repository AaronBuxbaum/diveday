import { type ReactNode, Suspense } from "react";
import { MarketingNav, MarketingNavFallback } from "@/app/_components/MarketingNav";

/**
 * The header over DiveDay's own pages that answer per visit (status, the water today, find your booking).
 * The pages built ahead of time bring theirs with them (`MarketingFrame`).
 */
export default function LiveMarketingLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-1 flex-col">
      <Suspense fallback={<MarketingNavFallback />}>
        <MarketingNav />
      </Suspense>
      {children}
    </div>
  );
}
