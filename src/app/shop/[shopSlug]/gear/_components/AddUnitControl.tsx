"use client";

import { useState } from "react";
import { Dialog } from "@/components/ui/layer";
import { useHydrated } from "@/components/use-hydrated";

/** The one add door and sheet, composed at whichever register location is active. */
export function AddUnitControl({
  className,
  initialOpen,
  title,
  children,
}: {
  className?: string;
  /** Server-decided: a refusal from this form to show. */
  initialOpen: boolean;
  title: string;
  /** Server-rendered form slot. */
  children: React.ReactNode;
}) {
  const hydrated = useHydrated();
  const [open, setOpen] = useState(initialOpen);

  return (
    <>
      <button
        type="button"
        className={className}
        onClick={() => setOpen(true)}
        // Publish readiness for browser journeys; before hydration the painted
        // button has no handler attached.
        data-hydrated={hydrated ? "true" : undefined}
      >
        {title}
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} title={title} className="max-w-xl">
        <div id="add-unit">{children}</div>
      </Dialog>
    </>
  );
}
