import {
  controlsWithSnapshots,
  type FormControlSnapshot,
  isFormControlSnapshot,
  matchesSnapshot,
  snapshotFormControls,
  writeSnapshot,
} from "./form-control-snapshot";

/**
 * Never carried in a draft: it is this render's optimistic-concurrency token, and restoring a stale
 * one would aim the save at a generation of the row that somebody else has since replaced
 * (`ConflictGuardedForm`).
 */
const NEVER_RESTORED = new Set(["expectedVersion"]);

/**
 * **The forms a course asks for are never put back from a draft**. They save with the page's one
 * Save now, from a section that is closed at rest, so a restored draft could untick a required
 * medical statement out of sight, and the next Save (of a price, say) would drop it and clear
 * students readiness should hold.
 */
function neverRestored(name: string): boolean {
  return (
    NEVER_RESTORED.has(name) ||
    name === "formId" ||
    name === "formsSection" ||
    name.startsWith("order-") ||
    name.startsWith("maxAge-")
  );
}

/** The row version this page was rendered against, as the form carries it. */
function versionOnPage(): string | null {
  const field = document.querySelector('input[name="expectedVersion"]');
  return field instanceof HTMLInputElement ? field.value : null;
}

/** **A submit is an intent; the row version is the outcome.** */
export function liveDraft(storageKey: string): FormControlSnapshot[] | null {
  try {
    const stored = window.sessionStorage.getItem(storageKey);
    if (!stored) return null;
    const parsed: unknown = JSON.parse(stored);
    if (!Array.isArray(parsed)) return null;
    const saved = parsed.filter(isFormControlSnapshot);
    const typedAgainst = saved.find(
      (field) => field.name === "expectedVersion" && field.index === 0,
    )?.value;
    const now = versionOnPage();
    if (now !== null && typedAgainst !== now) {
      window.sessionStorage.removeItem(storageKey);
      return null;
    }
    return saved;
  } catch {
    // Unparseable, or storage unavailable (private mode, quota).
    return null;
  }
}

/** Write a draft back into the form it came from. Returns what it changed. */
export function restoreDraft(form: HTMLFormElement, saved: FormControlSnapshot[]): number {
  let changed = 0;
  for (const { field, was } of controlsWithSnapshots(form, saved)) {
    if (neverRestored(field.name) || matchesSnapshot(field, was)) continue;
    writeSnapshot(field, was);
    changed += 1;
    // React owns some of these boxes (the day-by-day plan and the FAQ are
    // controlled), so an assignment alone leaves its state behind the DOM.
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }
  return changed;
}

/** Keep the form as the writer has it now. */
export function saveDraft(storageKey: string, form: HTMLFormElement): void {
  try {
    window.sessionStorage.setItem(storageKey, JSON.stringify(snapshotFormControls(form)));
  } catch {
    // Out of quota, or storage refused.
  }
}

/**
 * One field's value out of a stored draft, for an editor that cannot be restored by assignment. It
 * cannot work for `DayByDayEditor` or `FaqEditor`: those hold their rows in React state and post
 * one hidden JSON field, so setting that field's `value` changes nothing a writer can see and is
 * overwritten on the next render.
 */
export function draftFieldValue(storageKey: string, name: string): string | null {
  // Through `liveDraft`, so a draft the row has moved past is not one. These
  // editors' effects run *before* the guard's — React runs a child's effects
  // first — so they cannot rely on the guard having dropped a stale draft.
  const saved = liveDraft(storageKey);
  if (!saved) return null;
  return saved.find((field) => field.name === name && field.index === 0)?.value ?? null;
}
