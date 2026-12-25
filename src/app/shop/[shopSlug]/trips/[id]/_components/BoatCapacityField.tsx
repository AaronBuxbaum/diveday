"use client";

import { type ReactNode, useRef } from "react";
import { controlClass, Field } from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import { useFormReading } from "@/components/use-form-reading";
import { fill } from "@/i18n/fill";

/** Follow both form fields, including a change of boat, without blocking a save. */
export function BoatCapacityField({
  label,
  hint,
  children,
  picker,
  boats,
  initialMode,
  assignedBoatId,
  currentCapacity,
  copy,
}: {
  label: string;
  hint?: string;
  /** The seats box. The boat picker is `picker`, drawn here so its label reaches it. */
  children?: ReactNode;
  picker?: { assigned: string | null; unassigned: string };
  boats: { id: string; name: string; capacity: number }[];
  initialMode: string;
  /** The persisted assignment when this editor does not submit a boat. */
  assignedBoatId?: string | null;
  /** The persisted seats when this editor does not submit capacity. */
  currentCapacity?: number;
  copy: string;
}) {
  const anchor = useRef<HTMLDivElement>(null);
  const limit = useFormReading(anchor, (data) => {
    const mode = data.get("diveMode") ?? initialMode;
    const boatId = data.has("boatId") ? data.get("boatId") : assignedBoatId;
    const boat = mode === "boat" ? boats.find((item) => item.id === boatId) : undefined;
    const capacity = data.has("capacity") ? Number(data.get("capacity")) : (currentCapacity ?? 0);
    return boat && capacity > boat.capacity ? boat.capacity : null;
  });
  return (
    <div ref={anchor} className="contents">
      <Field
        label={label}
        hint={hint}
        description={
          limit === null ? undefined : (
            <span aria-live="polite" className="text-warning">
              {fill(copy, { count: limit })}
            </span>
          )
        }
      >
        {picker ? (
          <Select name="boatId" defaultValue={picker.assigned ?? ""} className={controlClass}>
            <option value="">{picker.unassigned}</option>
            {boats.map((boat) => (
              <option key={boat.id} value={boat.id}>
                {boat.name}
              </option>
            ))}
          </Select>
        ) : (
          children
        )}
      </Field>
    </div>
  );
}
