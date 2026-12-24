import { type RefObject, useEffect, useEffectEvent } from "react";
import { applyFormFields } from "./apply-form-fields";

/** Puts `fields` into the form around `anchor` as soon as there are any, `unless` it may not. */
export function useFillForm({
  anchor,
  fields,
  unless,
  onFilled,
}: {
  anchor: RefObject<HTMLElement | null>;
  fields: Record<string, string> | null;
  unless: () => boolean;
  onFilled: () => void;
}) {
  const fill = useEffectEvent((form: HTMLFormElement, values: Record<string, string>) => {
    if (unless()) return;
    applyFormFields(form, values);
    onFilled();
  });
  useEffect(() => {
    const form = anchor.current?.closest("form");
    if (fields && form) fill(form, fields);
  }, [anchor, fields]);
}
