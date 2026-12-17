import { type ReactNode, Suspense } from "react";
import { MarketingNav, MarketingNavFallback } from "@/app/_components/MarketingNav";

/**
 * The marketing face's one header, drawn once for the pages in this group (home, product, pricing,
 * switching, about, status, terms, privacy). The fallback is the same `ChromeBar`, at the same
 * `--chrome-h`, so nothing below it moves when the real one lands.
 */
export default function MarketingLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-1 flex-col">
      <Suspense fallback={<MarketingNavFallback />}>
        <MarketingNav />
      </Suspense>
      {children}
    </div>
  );
}
