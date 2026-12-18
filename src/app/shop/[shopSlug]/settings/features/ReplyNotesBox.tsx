"use client";

import type { ComponentPropsWithoutRef } from "react";
import { textareaClassFor } from "@/components/ui/form";
import { useHydrated } from "@/components/use-hydrated";
import { REPLY_NOTES_MAX_LENGTH } from "@/lib/ai/assists/inbox";

/**
 * The notes box itself. React's hydration of a server-drawn textarea can reset a selection made a
 * moment before, so a staffer's first keystrokes (or a test's `fill`) land beside the old notes
 * instead of replacing them. It publishes the staff surfaces' `data-hydrated` flag, which the e2e
 * suite waits on before typing.
 */
export function ReplyNotesBox(props: ComponentPropsWithoutRef<"textarea">) {
  const hydrated = useHydrated();
  return (
    <textarea
      rows={4}
      maxLength={REPLY_NOTES_MAX_LENGTH}
      className={textareaClassFor(4)}
      {...props}
      data-hydrated={hydrated ? "true" : undefined}
    />
  );
}
