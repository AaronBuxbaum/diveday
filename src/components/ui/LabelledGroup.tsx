import type { ComponentProps } from "react";

type Name = { "aria-label": string } | { "aria-labelledby": string };

/**
 * Controls read as one named set where a `<fieldset>` cannot stand: its legend takes no grid track,
 * and a set of buttons has no fields.
 */
export function LabelledGroup(props: Omit<ComponentProps<"div">, "role"> & Name) {
  // biome-ignore lint/a11y/useSemanticElements: a fieldset's legend takes no grid track, and a set of buttons has no fields
  return <div role="group" {...props} />;
}
