import { CourseSection, type CourseSectionRef } from "./CourseSection";
import type { EditableCourse } from "./course-types";
import { DayByDayEditor } from "./DayByDayEditor";
import { FaqEditor } from "./FaqEditor";

/**
 * The editor's day-by-day and frequently-asked-questions sections, one
 * component each: the page opens the first and closes the second.
 */
export function CourseDayByDaySection({
  course,
  dayByDay,
}: {
  course: EditableCourse;
  dayByDay: CourseSectionRef;
}) {
  return (
    <CourseSection {...dayByDay} as="fieldset">
      <DayByDayEditor initialDays={course.scheduleDays} storageKey={`course-draft:${course.id}`} />
    </CourseSection>
  );
}

export function CourseFaqSection({
  course,
  faq,
}: {
  course: EditableCourse;
  faq: CourseSectionRef;
}) {
  return (
    <CourseSection {...faq} as="fieldset">
      <FaqEditor initialFaqs={course.faqs} storageKey={`course-draft:${course.id}`} />
    </CourseSection>
  );
}
