import type { ReactNode } from "react";
import { LEAD_TITLE_CLASS } from "@/components/ui/typography";

/**
 * A bottom sheet's panel geometry, on the panel radius rung; motion stays the sheet's own.
 * `outline-none` goes on the `tabIndex={-1}` dialog, where `check:focus-rings` sees a container.
 */
export const SHEET_PANEL_CLASS =
  "max-h-[min(90dvh,48rem)] w-full overflow-y-auto overscroll-contain rounded-t-panel border-t border-border bg-surface px-5 pt-2 pb-[calc(1.25rem+env(safe-area-inset-bottom))] shadow-2xl sm:mx-auto sm:max-w-2xl sm:px-7";

/**
 * A sheet's header as a two-row grid: name and trailing group share the first row's centre, the
 * subtitle spans the second. The close's unseen 12px is handed back (`-my-1.5`) so the name's line,
 * not the close, sets the row. The close is the caller's.
 */
export function SheetHeader({
  titleId,
  descriptionId,
  title,
  subtitle,
  actions,
}: {
  titleId: string;
  descriptionId: string;
  title: ReactNode;
  subtitle: ReactNode;
  actions: ReactNode;
}) {
  return (
    <header className="mt-3 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1">
      <h2 id={titleId} className={LEAD_TITLE_CLASS}>
        {title}
      </h2>
      <div className="-my-1.5 flex items-center gap-2">{actions}</div>
      <p id={descriptionId} className="col-span-2 text-sm text-muted">
        {subtitle}
      </p>
    </header>
  );
}
