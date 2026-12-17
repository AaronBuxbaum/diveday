import { StaffPage } from "@/app/shop/[shopSlug]/_components/StaffPage";
import { ShopPageHeader } from "@/components/ShopPageHeader";
import { Bone, Pending } from "@/components/ui/pending";
import { EditorFormSkeleton } from "../../../dive-sites/_components/EditorFormSkeleton";
import {
  COURSE_EDITOR_CLOSED_SECTIONS,
  COURSE_EDITOR_OPEN_SECTIONS,
} from "./course-editor-sections";

/** Form-shaped skeleton for the course editor (design principle 1). */
export default function EditCourseLoading() {
  return (
    <StaffPage width="reading">
      <Pending>
        <ShopPageHeader
          pending
          description={false}
          meta={<Bone className="h-5 w-72 max-w-full" />}
        />
        <div className="mt-6">
          <EditorFormSkeleton
            open={COURSE_EDITOR_OPEN_SECTIONS.length}
            closed={COURSE_EDITOR_CLOSED_SECTIONS.length}
          />
        </div>
      </Pending>
    </StaffPage>
  );
}
