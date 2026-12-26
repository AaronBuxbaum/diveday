"use client";

import { buttonClass } from "@/components/ui/button";
import { TapButton } from "@/components/ui/TapButton";

/**
 * Opens the browser's print dialog for the page it sits on. It sits outside
 * the page's sheets, so it never prints. `quiet` is the ghost weight a rare
 * door wears beside a row's own facts (the week pager); the default is the
 * bordered button a document's own toolbar carries. `className` adds placement, such as staying off a phone row
 * the door would otherwise wrap.
 */
export function PrintButton({ label }: { label: string }) {
  return (
    <TapButton onClick={() => window.print()} className={buttonClass({ variant: "secondary" })}>
      {label}
    </TapButton>
  );
}
