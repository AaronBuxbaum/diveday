"use client";

import { useId } from "react";
import { copyToClipboard } from "@/components/Copyable";
import { buttonClass } from "@/components/ui/button";
import { Field, type TextareaRows, textareaClassFor } from "@/components/ui/form";
import { TapButton } from "@/components/ui/TapButton";
import { useDismissAfter } from "@/components/use-dismiss-after";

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
  const [status, , flash] = useDismissAfter<"idle" | "copied" | "failed">("idle", 4000);
  const id = useId();

  async function copy() {
    const ok = await copyToClipboard(snippet);
    flash(ok ? "copied" : "failed");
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
        <TapButton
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
        </TapButton>
      </div>
    </Field>
  );
}
