import type { StaffTranslator } from "@/i18n/staff-messages";
import { readLearningMaterials } from "@/lib/training/courses";
import { CourseSection, type CourseSectionRef } from "./CourseSection";
import { LearningMaterialsEditor } from "./LearningMaterialsEditor";

/**
 * The editor's "Learning materials" section (ADR 20261008-course-learning-materials):
 * the stored list, read defensively, handed to the client editor.
 */
export function LearningMaterialsSection({
  section,
  stored,
  storageKey,
  t,
}: {
  section: CourseSectionRef;
  /** `courses.learning_materials` as stored; read through `readLearningMaterials`. */
  stored: unknown;
  storageKey: string;
  t: StaffTranslator;
}) {
  return (
    <CourseSection
      unsavedTag={t("shared.formDraft.unsavedSection")}
      {...section}
      as="fieldset"
      description={t("courses.edit.materialsDescription")}
    >
      <LearningMaterialsEditor
        initialMaterials={readLearningMaterials(stored)}
        storageKey={storageKey}
      />
    </CourseSection>
  );
}
