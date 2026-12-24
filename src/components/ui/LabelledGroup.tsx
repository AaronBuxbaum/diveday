import type { ComponentProps } from "react";

type Name = { "aria-label": string } | { "aria-labelledby": string };

/**
 * Controls read as one named set where a `<fieldset>` cannot stand: its legend takes no grid track,
 * and a set of buttons has no fields. The lint configuration allows `role="group"` in this file only.
 */
export function LabelledGroup(props: Omit<ComponentProps<"div">, "role"> & Name) {
  return <div role="group" {...props} />;
}
