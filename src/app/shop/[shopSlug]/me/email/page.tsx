import type { Metadata } from "next";
import { staffPage } from "../../_components/declare-staff-page";
import { EmailSettingsPageBody } from "./page-body";

// `instant = true`: every request-scoped read below sits inside this segment's
// `loading.tsx` boundary (ADR 20260804-instant-navigation).
export const instant = true;

/** Static English, like every other staff page's title. */
export const metadata: Metadata = { title: "Email — DiveDay" };

export default staffPage(EmailSettingsPageBody);
