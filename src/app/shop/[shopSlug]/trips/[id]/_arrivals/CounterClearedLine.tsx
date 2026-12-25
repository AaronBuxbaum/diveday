"use client";

import { useState } from "react";

/** Animate only a client-side false-to-true transition; an already-cleared
 * first render stays static. The instrument mounts this unconditionally so the
 * component can observe that transition.
 */
export function CounterClearedLine({
  cleared,
  children,
}: {
  cleared: boolean;
  /** The words, resolved by the server component above. */
  children: React.ReactNode;
}) {
  const [seen, setSeen] = useState(cleared);
  const [entering, setEntering] = useState(false);
  if (cleared !== seen) {
    setSeen(cleared);
    setEntering(cleared);
  }

  if (!cleared) return null;
  return (
    <p
      role="status"
      className={`${entering ? "rise-in " : ""}mt-4 rounded-lg border border-success/30 bg-success-tint px-3 py-2 text-sm font-semibold text-success-strong`}
    >
      {children}
    </p>
  );
}
