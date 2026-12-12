import type { Metadata } from "next";
import { staffPage } from "../_components/declare-staff-page";
import { CoursesPageBody } from "./page-body";

// `instant = true` asserts that navigating *into* this page paints
// immediately — this segment's `loading.tsx`, with no request read above it.
// Since the staff shell became synchronous that holds for a cold,
// direct visit too: the shell's session, shop row and nav stream in beside the
// page from `ShopChrome` rather than above it, so the route gets a static
// shell and its own reads are the only ones the reader waits on. See ADR
// 20260804-instant-navigation.
export const instant = true;

export const metadata: Metadata = {
  title: "Courses — DiveDay",
};

// **Find a course in one line**: 55 courses over
// three pages had paging and nothing else.
// The session's own shop, refused (`notFound()`) when the URL names another:
// the permission check below joins the session's personId against it.
export default staffPage(CoursesPageBody);
