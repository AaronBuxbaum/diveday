/** **The two widths a staff page comes in, set here and nowhere else.** */
export const STAFF_PAGE_WIDTHS = {
  reading: "max-w-3xl",
  full: "max-w-6xl",
} as const;

export type StaffPageWidth = keyof typeof STAFF_PAGE_WIDTHS;

/** The one inset every staff page takes, phone and desk alike. */
const STAFF_PAGE_INSET = "px-4 py-8 sm:px-6 sm:py-10";

/** The `<main>` class of a staff page: centred, at one of the two widths. */
export function staffPageClass(width: StaffPageWidth = "reading", className?: string): string {
  return ["mx-auto w-full", STAFF_PAGE_WIDTHS[width], "flex-1", STAFF_PAGE_INSET, className]
    .filter(Boolean)
    .join(" ");
}
