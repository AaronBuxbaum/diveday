"use client";

import { useEffect, useId, useRef, useState } from "react";
import { copyToClipboard } from "@/components/Copyable";
import { buttonClass } from "@/components/ui/button";
import { Field, type TextareaRows, textareaClassFor } from "@/components/ui/form";

/** A labeled, read-only, select-on-focus snippet box with a copy button. */
export function SnippetField({
  label,
  rows,
  snippet,
  copyLabel,
  copiedLabel,
  failedLabel,
}: {
  label: string;
  /** The box's fewest lines; it grows to show the whole snippet. */
  rows: TextareaRows;
  snippet: string;
  copyLabel: string;
  copiedLabel: string;
  failedLabel: string;
}) {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  const id = useId();
  const resetTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(resetTimer.current), []);

  async function copy() {
    const ok = await copyToClipboard(snippet);
    setStatus(ok ? "copied" : "failed");
    clearTimeout(resetTimer.current);
    resetTimer.current = setTimeout(() => setStatus("idle"), 4000);
  }

  return (
    <Field label={label} htmlFor={id}>
      <div className="relative">
        <textarea
          id={id}
          readOnly
          rows={rows}
          value={snippet}
          onFocus={(event) => event.currentTarget.select()}
          className={`${textareaClassFor(rows)} pe-24 font-mono text-xs`}
        />
        <button
          type="button"
          onClick={copy}
          className={buttonClass({
            variant: "secondary",
            size: "sm",
            className: "absolute end-2 top-2",
          })}
        >
          <span aria-live="polite" className={status === "failed" ? "text-danger" : undefined}>
            {status === "copied" ? copiedLabel : status === "failed" ? failedLabel : copyLabel}
          </span>
        </button>
      </div>
    </Field>
  );
}
