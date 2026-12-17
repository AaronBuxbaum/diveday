import { isLiveShopStaff, requireShopSurface } from "@/features/accounts/session";
import { COURSE_PREVIEW_PARAM, signCoursePreview } from "@/features/training/course-preview-gate";
import { getCourseBySlug } from "@/features/training/courses";
import { publicCoursePath } from "@/lib/public-site/public-routes";

/**
 * **Where a course preview is minted**, and the only place it is. A Route Handler rather than a
 * `page.tsx` that redirects, for the reason `blockers/route.ts` gives: under `cacheComponents` a
 * page is partially prerendered, so a redirect thrown from its body answers 200 with the hop in the
 * streamed payload — a browser follows that, a bookmark manager and a `curl` do not.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ shopSlug: string; slug: string }> },
) {
  const { shopSlug, slug } = await params;
  const { db, shop, session } = await requireShopSurface(shopSlug);
  if (!shop.coursesEnabled || !(await isLiveShopStaff(db, shop.id, session))) {
    return new Response(null, { status: 404 });
  }
  // A token for a course that is not there would redirect to a URL the edge refuses anyway.
  const course = await getCourseBySlug(db, shop.id, slug);
  if (!course) return new Response(null, { status: 404 });
  // **The rows, not the request.** `requireShopSurface` has already refused a slug that is not this
  // session's shop and the read above a slug that names no course, so the two are equal to what
  // came in — but a `Location` built from a path segment is a header built from user input, and the
  // rule that keeps that honest is to build it from what the database returned.
  const token = signCoursePreview(shop.slug, course.slug);
  const target = publicCoursePath(encodeURIComponent(shop.slug), encodeURIComponent(course.slug));
  // Relative `Location`, by hand: `NextResponse.redirect()` demands an absolute
  // URL, and whichever host it resolves pins the visitor to that host — in the
  // e2e fleet that landed a signed-in owner on /sign-in.
  return new Response(null, {
    status: 307,
    headers: {
      Location: `${target}?${COURSE_PREVIEW_PARAM}=${encodeURIComponent(token)}`,
      // The hop carries a capability; nothing should keep it.
      "Cache-Control": "no-store",
    },
  });
}
