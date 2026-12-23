import { isRecord } from "@/lib/platform/unknown-value";
/** One named control's state, addressed by name and position. */
export type FormControlSnapshot = {
  name: string;
  index: number;
  value: string;
  checked: boolean;
};

type FormControl = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement;

export function isFormControl(element: Element): element is FormControl {
  return (
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement ||
    element instanceof HTMLSelectElement ||
    element instanceof HTMLButtonElement
  );
}

export function isFormControlSnapshot(value: unknown): value is FormControlSnapshot {
  return (
    isRecord(value) &&
    typeof value.name === "string" &&
    typeof value.index === "number" &&
    typeof value.value === "string" &&
    typeof value.checked === "boolean"
  );
}

/** Capture every named, restorable control in document order. */
export function snapshotFormControls(form: HTMLFormElement): FormControlSnapshot[] {
  const seen = new Map<string, number>();
  const out: FormControlSnapshot[] = [];
  for (const field of Array.from(form.elements)) {
    if (!isFormControl(field) || !field.name) continue;
    // File values cannot be assigned during restoration, so the writer picks them again.
    if (field instanceof HTMLInputElement && field.type === "file") continue;
    const index = seen.get(field.name) ?? 0;
    seen.set(field.name, index + 1);
    out.push({
      name: field.name,
      index,
      value: field.value,
      checked: field instanceof HTMLInputElement ? field.checked : false,
    });
  }
  return out;
}
