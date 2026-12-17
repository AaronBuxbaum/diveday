import type { ReactNode } from "react";
import { type StaffPageWidth, staffPageClass } from "./staff-page";

/** A staff page's `<main>`, at one of the two widths (`staff-page.ts`). */
export function StaffPage({
  width = "reading",
  className,
  children,
}: {
  width?: StaffPageWidth;
  className?: string;
  children: ReactNode;
}) {
  return <main className={staffPageClass(width, className)}>{children}</main>;
}
