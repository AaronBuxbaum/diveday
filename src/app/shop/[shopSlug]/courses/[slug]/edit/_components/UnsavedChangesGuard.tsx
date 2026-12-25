"use client";

import { createContext, type SyntheticEvent, useContext, useRef, useState } from "react";
import { useDirtySections } from "@/components/editor/EditorRail";
import { useDebouncedSave } from "@/components/use-debounced-save";
import { useFormPutBack } from "@/components/use-form-put-back";
import { useHydrated } from "@/components/use-hydrated";
import { useUnloadWarning } from "@/components/use-unload-warning";
import { liveDraft, restoreDraft, saveDraft } from "./course-draft";

const DirtyContext = createContext<{ dirty: boolean; restored: boolean }>({
  dirty: false,
  restored: false,
});

/** How long after the last keystroke the draft is written. */
const SAVE_DELAY_MS = 500;

/**
 * **Keeps the writer's unsaved work, and says when it has.**
 *
 * The course editor is one long page with no autosave. It used to guard only
 * a real browser unload with `beforeunload`, and its own comment noted that a
 * same-app `<Link>` never fires that event — which read like an open hole and
 * was reported as one: tap Today, lose an afternoon.
 *
 * **Measured, that is not what happens.** Under Cache Components, Next hides a
 * navigated-away page with React's `<Activity>` rather than unmounting it, so
 * the DOM — and every word typed into it — is still there when you come back,
 * by Back *or* by clicking your way in again. What is true is narrower and
 * nastier: Activity keeps **three** routes, so the loss depends on how many
 * places you visited in between. Four hops away and the draft is gone, with no
 * prompt and nothing to distinguish that trip from the one before it.
 *
 * Which is why this does not prompt on navigation. A confirm dialog would fire
 * on every nav tap, and would be a false alarm in exactly the common case
 * where nothing is lost. Instead the draft is written to `sessionStorage` and
 * put back on mount:
 *
 * - **`sessionStorage`, not `localStorage`.** It dies with the tab, so a
 *   half-written course page cannot surface tomorrow on a shared front-desk
 *   machine.
 * - **Restoring is announced**, through `UnsavedChangesNote` — a form that
 *   quietly differs from the row it claims to be editing is worse than one
 *   that lost the edit, because the writer has no reason to look.
 * - **`beforeunload` stays.** A closed tab takes `sessionStorage` with it, so
 *   that is still the one exit where the warning is the only protection.
 */
export function UnsavedChangesGuard({
  storageKey,
  children,
}: {
  /** Scopes the draft to one row — a second course's draft must not land here. */
  storageKey: string;
  children: React.ReactNode;
}) {
  const [dirty, setDirty] = useState(false);
  const [restored, setRestored] = useState(false);
  // The e2e suite waits on this before it types: the dirty flag is React's `onInputCapture`, so a
  // keystroke that lands before hydration is a native event nobody is listening to — the box holds
  // the text and the bar never says so.
  const hydrated = useHydrated();
  const wrapper = useRef<HTMLDivElement>(null);
  // The form element itself, held from the first keystroke.
  const formEl = useRef<HTMLFormElement | null>(null);

  useUnloadWarning(dirty);
  // Put a draft back, once, after hydration — before that the boxes hold the
  // server's values and React has not attached to them yet.
  useFormPutBack(wrapper, storageKey, (form) => {
    formEl.current = form;
    const saved = liveDraft(storageKey);
    if (!saved || restoreDraft(form, saved) === 0) return;
    setDirty(true);
    setRestored(true);
  });
  const { saveSoon, saveNow } = useDebouncedSave(() => {
    if (formEl.current) saveDraft(storageKey, formEl.current);
  }, SAVE_DELAY_MS);

  function noteEdit(event: SyntheticEvent) {
    formEl.current = event.target instanceof Element ? event.target.closest("form") : null;
    setDirty(true);
    saveSoon();
  }

  return (
    <DirtyContext.Provider value={{ dirty, restored }}>
      <div
        ref={wrapper}
        data-hydrated={hydrated ? "true" : undefined}
        onInputCapture={noteEdit}
        onChangeCapture={noteEdit}
        onSubmit={() => {
          setDirty(false);
          setRestored(false);
          // **Kept, not dropped** — see `liveDraft`.
          saveNow();
        }}
      >
        {children}
      </div>
    </DirtyContext.Provider>
  );
}

/**
 * The two states of this form a screenshot cannot show: that it holds edits nobody has saved, and
 * that those edits were put back rather than read from the row. Since ADR
 * 20260827-the-shops-shelves put this editor on a section rail, the unsaved half also **names the
 * section**.
 */
export function UnsavedChangesNote({
  unsavedLabel,
  restoredLabel,
  sections,
  countSentences,
}: {
  /** The fallback: dirty, but nothing that traces to a section. */
  unsavedLabel: string;
  restoredLabel: string;
  /** Every section of the form, each with the sentence naming it as the dirty one. */
  sections: readonly { id: string; unsavedSentence: string }[];
  /** `countSentences[n - 1]` is the sentence for `n` dirty sections. */
  countSentences: readonly string[];
}) {
  const { dirty, restored } = useContext(DirtyContext);
  // Called first, and from a component that is mounted from the first paint: the listener has to be
  // attached before the keystroke that flips `dirty`, not one render after it.
  const dirtySections = useDirtySections(sections);
  const named =
    dirtySections.length === 1
      ? sections.find((section) => section.id === dirtySections[0])?.unsavedSentence
      : dirtySections.length > 1
        ? countSentences[dirtySections.length - 1]
        : undefined;
  const sentence = !dirty ? "" : restored ? restoredLabel : (named ?? unsavedLabel);
  // *Announcement* needs the region itself in the page before its text changes: one inserted
  // already carrying its first sentence is often not read at all.
  return (
    <p className="text-sm font-medium text-muted empty:absolute" aria-live="polite">
      {sentence}
    </p>
  );
}
