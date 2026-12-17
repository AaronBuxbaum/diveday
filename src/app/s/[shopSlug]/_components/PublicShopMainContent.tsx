import type { ReactNode } from "react";

/**
 * **The region a shop's page renders into** — the skip link's target (`PublicShopChrome` and its
 * placeholder both point at this id), between the shop's header and its footer.
 */
export function PublicShopMainContent({ children }: { children: ReactNode }) {
  return (
    <div id="public-shop-main-content" tabIndex={-1} className="flex flex-1 flex-col outline-none">
      {children}
    </div>
  );
}
