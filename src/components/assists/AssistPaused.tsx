import { buttonClass } from "@/components/ui/button";

/**
 * An assist the shop has spent this month's AI allowance on: its button stays
 * where staff expect it, disabled, with the shop's own day it comes back. A
 * button that simply vanished mid-month reads as broken; any
 * other dark reason (switched off, no key) still renders nothing.
 */
export function AssistPaused({ label, line }: { label: string; line: string }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button type="button" disabled className={buttonClass({ variant: "ghost", size: "sm" })}>
        {label}
      </button>
      <span className="text-xs text-muted">{line}</span>
    </span>
  );
}
