"use client";

import { useRef, useState, useTransition } from "react";
import { callAction } from "@/components/call-action";
import { ErrorToast } from "@/components/Toast";
import { buttonClass } from "@/components/ui/button";
import { byPlace } from "@/components/ui/by-place";
import { fillField } from "./AssistDraftButton";

/**
 * **A field drafted from a PDF the owner chooses** (ADR
 * 20261018-claude-assists; the `waiver-import` assist). The file input has no
 * `name`, so the form around it never submits the file: the bytes go only to
 * `draft`, and the text it answers fills the field for the owner to read and
 * edit. Nothing is saved or published by this control.
 *
 * Every paragraph the draft left out is listed under the button with its
 * reason, so the owner can hold each one against the PDF: the draft may drop
 * the signature blanks and a medical questionnaire, and nothing else.
 */
export type PdfDraftAnswer =
  | {
      status: "drafted";
      body: string;
      leftOut: { reason: "signature" | "medical"; excerpt: string }[];
    }
  | { status: "too_long" }
  | { status: "failed" };
export function PdfDraftButton({
  draft,
  fieldId,
  words,
}: {
  /** A server action answering the drafted text and what it left out. */
  draft: (formData: FormData) => Promise<PdfDraftAnswer>;
  fieldId: string;
  words: {
    // copy-type-ok: there when the rule was set
    label: string;
    // copy-type-ok: there when the rule was set
    hint: string;
    // copy-type-ok: there when the rule was set
    draft: string;
    // copy-type-ok: there when the rule was set
    drafting: string;
    // copy-type-ok: there when the rule was set
    failed: string;
    // copy-type-ok: there when the rule was set
    tooLong: string;
    // copy-type-ok: there when the rule was set
    leftOutHeading: string;
    // copy-type-ok: there when the rule was set
    leftOutReason: { signature: string; medical: string };
  };
}) {
  const input = useRef<HTMLInputElement>(null);
  const [pending, startTransition] = useTransition();
  const [failed, setFailed] = useState<string | null>(null);
  const [leftOut, setLeftOut] = useState<Extract<PdfDraftAnswer, { status: "drafted" }>["leftOut"]>(
    [],
  );

  function run() {
    const file = input.current?.files?.[0];
    if (!file) {
      input.current?.click();
      return;
    }
    const body = new FormData();
    body.set("pdf", file);
    setFailed(null);
    setLeftOut([]);
    startTransition(async () => {
      const call = await callAction(() => draft(body));
      const answer: PdfDraftAnswer = call.ok ? call.value : { status: "failed" };
      if (answer.status !== "drafted" || !answer.body.trim()) {
        setFailed(answer.status === "too_long" ? words.tooLong : words.failed);
        return;
      }
      fillField(fieldId, answer.body);
      setLeftOut(answer.leftOut);
    });
  }

  return (
    <div className="grid gap-2 rounded-inset bg-surface-sunken px-4 py-3">
      <p className="text-sm font-medium text-foreground">{words.label}</p>
      <p className="text-sm text-muted">{words.hint}</p>
      <div className="flex flex-wrap items-center gap-3">
        <input
          ref={input}
          type="file"
          accept="application/pdf,.pdf"
          aria-label={words.label}
          className="text-sm"
          onChange={() => setFailed(null)}
        />
        <button
          type="button"
          onClick={run}
          disabled={pending}
          aria-busy={pending || undefined}
          className={buttonClass({ variant: "ghost", size: "sm", busy: pending })}
        >
          {pending ? words.drafting : words.draft}
        </button>
      </div>
      {leftOut.length > 0 ? (
        <div className="text-sm">
          <p className="font-medium text-foreground">{words.leftOutHeading}</p>
          <ul className="mt-1 list-disc space-y-1 ps-5 text-muted">
            {byPlace(leftOut, (paragraph) => (
              <li>
                {words.leftOutReason[paragraph.reason]}: “{paragraph.excerpt}”
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {failed ? <ErrorToast message={failed} /> : null}
    </div>
  );
}
