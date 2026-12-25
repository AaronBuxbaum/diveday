"use client";

import type { PropsWithChildren } from "react";
import { useRef } from "react";
import { useClaimLostFocus } from "@/components/use-claim-lost-focus";

/** The same fragment target surrounds both the request and its receipt. */
export function MoveAskTarget({ children, className }: PropsWithChildren<{ className: string }>) {
  const ref = useRef<HTMLDivElement>(null);
  useClaimLostFocus(ref, { onlyAtHash: "#move-ask" });
  return (
    <div ref={ref} id="move-ask" tabIndex={-1} className={className}>
      {children}
    </div>
  );
}
