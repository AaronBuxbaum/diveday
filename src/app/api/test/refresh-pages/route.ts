import { revalidatePath } from "next/cache";
import { defineTestRoute } from "@/features/platform/e2e-test-routes";

/** Every kept page is rebuilt on its next visit, as on the day its time runs out. */
export const POST = defineTestRoute(async () => {
  revalidatePath("/", "layout");
  return new Response(null, { status: 204 });
});
