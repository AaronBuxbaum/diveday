// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { COURSE_TEMPLATES } from "@/content/course-templates";
import { staffTranslator } from "@/i18n/staff-messages";
import { CourseEnrollSection } from "./CourseDetailSections";

afterEach(cleanup);

// A box shorter than the note it opens with refuses to save once one word changes.
it.each(
  COURSE_TEMPLATES.flatMap(({ slug, content }) =>
    content.prerequisiteNote ? [{ slug, note: content.prerequisiteNote }] : [],
  ),
)("has room for $slug's prerequisite note", ({ note }) => {
  render(
    <CourseEnrollSection
      course={{ prerequisiteNote: note }}
      enroll={{ id: "enroll", label: "Who can enroll" }}
      levelAge="Open Water, 18"
      t={staffTranslator("en-US")}
    />,
  );
  const box = screen.getByDisplayValue(note);
  expect(Number(box.getAttribute("maxlength"))).toBeGreaterThanOrEqual(note.length);
});
