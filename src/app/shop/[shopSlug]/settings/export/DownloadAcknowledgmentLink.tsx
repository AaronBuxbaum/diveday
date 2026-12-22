"use client";

import { buttonClass } from "@/components/ui/button";
import { useDismissAfter } from "@/components/use-dismiss-after";

/** A download link that briefly confirms the click, since browsers give no in-page signal. */
export function DownloadAcknowledgmentLink({
  href,
  idleLabel,
  acknowledgedLabel,
}: {
  href: string;
  idleLabel: string;
  acknowledgedLabel: string;
}) {
  const [acknowledged, , acknowledge] = useDismissAfter(false, 2500);

  return (
    <a
      href={href}
      download
      className={buttonClass({ variant: "primary" })}
      aria-live="polite"
      onClick={() => {
        acknowledge(true);
      }}
    >
      {acknowledged ? acknowledgedLabel : idleLabel}
    </a>
  );
}
