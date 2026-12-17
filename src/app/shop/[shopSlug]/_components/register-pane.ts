import { staffPageClass } from "./staff-page";

/**
 * The one `<main>` a register page draws (boats, trip tags, the pre-departure checklist): a staff
 * page at `reading` width (`staff-page.ts`), the width of a column of rows.
 */
export function registerPaneClass(): string {
  return staffPageClass("reading");
}
