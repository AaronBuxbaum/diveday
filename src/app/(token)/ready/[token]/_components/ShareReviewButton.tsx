"use client";

import { useState } from "react";
import { copyToClipboard } from "@/components/Copyable";
import { buttonClass } from "@/components/ui/button";

/** The one review ask left after an on-page rating. */
export function ShareReviewButton({
  reviewUrl,
  comment,
  cta,
  copiedLabel,
}: {
  reviewUrl: string;
  comment: string | null;
  cta: string;
  copiedLabel: string;
}) {
  const [copied, setCopied] = useState(false);

  function handleClick() {
    if (!comment) return;
    // A denied or unsupported clipboard is not worth an error state here: the link still opens
    // either way, and the diver's words were only ever a convenience on top of it.
    void copyToClipboard(comment).then((ok) => {
      if (ok) setCopied(true);
    });
  }

  return (
    <a
      href={reviewUrl}
      target="_blank"
      rel="noopener"
      onClick={handleClick}
      className={buttonClass()}
    >
      {copied ? copiedLabel : cta}
    </a>
  );
}
