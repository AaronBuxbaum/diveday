import type { ReactNode } from "react";

/** A sideways-scrolling box a keyboard reader can stop on and scroll with the arrow keys. */
export function ScrollRegion({
  as: Tag = "section",
  label,
  className,
  children,
}: {
  as?: "section" | "ul";
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Tag aria-label={label} tabIndex={0} className={className}>
      {children}
    </Tag>
  );
}
