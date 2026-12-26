import type { ActionGate } from "@/features/platform/server-action";

export function editCourseGate(bound: string | { readonly slug: string }): ActionGate {
  const slug = typeof bound === "string" ? bound : bound.slug;
  return { allow: "editCourseTemplates", refusal: { landing: ["courses", slug, "edit"] } };
}
