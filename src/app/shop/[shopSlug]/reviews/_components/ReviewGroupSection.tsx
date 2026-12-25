import type { ReactElement, ReactNode } from "react";
import { GroupLabel } from "@/components/ui/group-label";

/** One group of reviews under its count, with the group's own act beside it; nothing when it holds none. */
export function ReviewGroupSection({
  id,
  label,
  act,
  children,
}: {
  id: string;
  label: string;
  /** Left out where the group offers no act: the label then stands without a row around it. */
  act?: ReactNode;
  children: ReactElement[];
}) {
  if (children.length === 0) return null;
  const heading = (
    <GroupLabel as="h2" id={id}>
      {label}
    </GroupLabel>
  );
  return (
    <section aria-labelledby={id}>
      {act === undefined ? (
        heading
      ) : (
        <div className="flex items-baseline justify-between gap-3">
          {heading}
          {act}
        </div>
      )}
      <ul className="mt-2">{children}</ul>
    </section>
  );
}
