"use client";

import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { CALL_NOTE_MAX, type CallNoteReading } from "@/components/assists/call-note";
import { fillCallFields } from "@/components/assists/fill-call-fields";
import { buttonClass } from "@/components/ui/button";
import { Field, textareaClassFor } from "@/components/ui/form";
import { TapButton } from "@/components/ui/TapButton";
import { fill } from "@/i18n/fill";
import type { StaffMessages } from "@/i18n/staff-messages";

type CallNoteWords = Omit<StaffMessages["assistsFront"]["callNote"], "callback">;

/**
 * **Took a call, typed as it came** (ADR 20261018-claude-assists; the
 * `call-note` assist). The staffer types the call the way they would on a
 * pad; Fill reads it into the form's own fields, in the form, for them to
 * check before Log. The note field gets the scribble exactly as typed, with
 * the callback time after it, so nothing they wrote is lost to the reading.
 * When the number or address belongs to a diver on file, the line under the
 * button links to them. Nothing is recorded until the form is submitted.
 *
 * Fields that appear only once the call's outcome is chosen are filled on a
 * second pass, after the outcome's own render.
 */
export function CallNoteAssist({
  read,
  words,
}: {
  read: (text: string) => Promise<CallNoteReading | null>;
  words: CallNoteWords;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<CallNoteReading | "nothing" | null>(null);

  function run() {
    const scribble = ref.current;
    const form = scribble?.closest("form");
    const text = scribble?.value.trim() ?? "";
    if (!form || !text) return;
    startTransition(async () => {
      let reading: CallNoteReading | null = null;
      try {
        reading = await read(text);
      } catch {
        reading = null;
      }
      if (!reading) {
        setResult("nothing");
        return;
      }
      await fillCallFields(form, reading.fields);
      setResult(reading);
    });
  }

  return (
    <div className="mb-6 grid gap-2">
      <Field label={words.label} description={words.hint} hint={words.optionalHint}>
        <textarea
          ref={ref}
          name="scribble"
          rows={3}
          maxLength={CALL_NOTE_MAX}
          className={textareaClassFor(3)}
        />
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <TapButton
          onClick={run}
          disabled={pending}
          aria-busy={pending || undefined}
          className={buttonClass({ variant: "ghost", size: "sm", busy: pending })}
        >
          {pending ? words.filling : words.fill}
        </TapButton>
        <p className="text-sm text-muted" aria-live="polite">
          {result === "nothing" ? (
            words.nothing
          ) : result?.match ? (
            <Link href={result.match.href} className="font-medium text-primary hover:underline">
              {fill(words.onFile, { name: result.match.name })}
            </Link>
          ) : null}
        </p>
      </div>
    </div>
  );
}
