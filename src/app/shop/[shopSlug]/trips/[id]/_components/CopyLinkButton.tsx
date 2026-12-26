"use client";

import { useState } from "react";
import { copyToClipboard } from "@/components/Copyable";
import { focusOnMount } from "@/components/focus-on-mount";
import { buttonClass } from "@/components/ui/button";
import { controlClass } from "@/components/ui/form";
import { TapButton } from "@/components/ui/TapButton";
import { useDismissAfter } from "@/components/use-dismiss-after";

/**
 * Copies an absolute URL built from a relative `path` — resolved against `window.location.origin`
 * at the tap, never a server-rendered origin, which would bake in whatever host rendered the page
 * (a preview deployment, a different custom domain) instead of the one the staffer is looking at.
 */
export function CopyLinkButton({
  path,
  label,
  copiedLabel,
  failedLabel,
  flush = false,
}: {
  path: string;
  label: string;
  copiedLabel: string;
  /** Names the link field the failure shows. */
  failedLabel: string;
  /** The button starts a line: its word sits on that line's edge. */
  flush?: boolean;
}) {
  const [status, setStatus, flash] = useDismissAfter<"idle" | "copied" | "failed">("idle", 4000);
  const [url, setUrl] = useState(path);

  async function copy() {
    const absolute = new URL(path, window.location.origin).toString();
    setUrl(absolute);
    if (await copyToClipboard(absolute)) {
      flash("copied");
    } else {
      setStatus("failed");
    }
  }

  return (
    <span className="inline-flex flex-col items-start gap-2">
      <TapButton onClick={copy} className={buttonClass({ variant: "ghost", size: "sm", flush })}>
        <span aria-live="polite">{status === "copied" ? copiedLabel : label}</span>
      </TapButton>
      {status === "failed" ? (
        <input
          ref={focusOnMount}
          readOnly
          value={url}
          aria-label={failedLabel}
          onFocus={(event) => event.currentTarget.select()}
          className={`${controlClass} min-w-0 max-w-full font-mono`}
        />
      ) : null}
    </span>
  );
}
