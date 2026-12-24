import { expect, type Page } from "@playwright/test";
import { disclosureSettled } from "./dom-helpers";
import { acceptAgeAttestation, daysFromNow, diver, staff } from "./helpers";
import { createTrip, openTripAbout, tripPathByTitle } from "./trip-page-helpers";

const courseNeedsInstructorCopy = staff("trips.crew.courseNeedsInstructor");

/** Write a course form on the waivers page and wait for its save. The door is a native `<details>`. */
export async function writeCourseForm(page: Page, title: string, body: string): Promise<void> {
  await page.goto("/shop/blue-mantis/settings/waivers#course-form-new");
  // Toggling while the fragment's client reveal is still arriving can close the destination.
  const definitions = page.locator("#course-forms").filter({ visible: true });
  const newForm = page.locator("#course-form-new").filter({ visible: true });
  await expect(definitions).toHaveAttribute("open", "");
  await expect(newForm).toHaveAttribute("open", "");
  await disclosureSettled(definitions);
  await disclosureSettled(newForm);
  await page.locator("#course-form-title-new").fill(title);
  await page.locator("#course-form-body-new").fill(body);
  await page.getByRole("button", { name: staff("waiversStaff.courseForms.create") }).click();
  // The exact title: `hasText` substring-matched a seeded form before the save landed.
  await expect(
    page.locator("#course-forms summary").getByText(title, { exact: true }),
  ).toBeVisible();
}

/** Choose a written course form on a course's page and wait for the save. */
export async function requireCourseForm(
  page: Page,
  courseSlug: string,
  title: string,
): Promise<void> {
  await page.goto(`/shop/blue-mantis/courses/${courseSlug}/edit`);
  // A closed row of the course page's one form.
  const forms = page.locator("#forms");
  await forms.locator("> summary").click();
  await forms.getByRole("checkbox", { name: title, exact: true }).check();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText(staff("courses.edit.noticeSaved"))).toBeVisible();
}

/**
 * Schedule a session of a course with an instructor on its crew, and return its Trip page's path.
 */
export async function scheduleCrewedOpenWaterSession(
  page: Page,
  title: string,
  daysOut: number,
  course = "Open Water Diver",
): Promise<string> {
  await createTrip(page, {
    course,
    title,
    date: daysFromNow(daysOut),
    departsAt: "08:00",
    returnsAt: "17:00",
  });
  const tripPath = await tripPathByTitle(page, "blue-mantis", new RegExp(`^${title}$`));
  await page.goto(tripPath);
  await openTripAbout(page);
  // The refusal line is server-rendered, so the Details tab has painted; the picker is controlled, so a
  // pick before hydration no-ops.
  await expect(page.getByText(courseNeedsInstructorCopy)).toBeVisible();
  await expect(page.getByLabel(staff("trips.crew.assignLabel"))).toHaveAttribute(
    "data-hydrated",
    "true",
  );
  await page.getByLabel(staff("trips.crew.assignLabel")).selectOption({ label: "Marcus Webb" });
  await expect(page.getByRole("button", { name: "Unassign Marcus Webb" })).toBeVisible();
  return tripPath;
}

/**
 * Book the last-listed Open Water session as a signed-out visitor and return the prep link's path:
 * sessions list soonest first, and a spec schedules past every seeded one.
 */
export async function bookOpenWaterSession(
  page: Page,
  name: string,
  email: string,
): Promise<string> {
  await page.goto("/s/blue-mantis/courses/open-water-diver");
  await page
    .getByRole("link", { name: diver("course.enrollOnThisDate") })
    .last()
    .click();
  await expect(page.getByLabel("People", { exact: true })).toHaveAttribute("data-hydrated", "true");
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByLabel("Email", { exact: true }).fill(email);
  await acceptAgeAttestation(page);
  await page
    .locator("form", { has: page.getByLabel("People", { exact: true }) })
    .getByRole("button", { name: /^(Book|Enroll)/ })
    .click();
  await expect(page).toHaveURL(/\/ready\//);
  return new URL(page.url()).pathname;
}
