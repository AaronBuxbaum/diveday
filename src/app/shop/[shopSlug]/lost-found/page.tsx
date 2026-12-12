import type { Metadata } from "next";
import { staffPage } from "../_components/declare-staff-page";
import { LostFoundPageBody } from "./page-body";

// `instant = true`: this segment's `loading.tsx` paints while the list
// streams (ADR 20260804-instant-navigation).
export const instant = true;

export const metadata: Metadata = {
  title: "Lost and found — DiveDay",
};

export default staffPage(LostFoundPageBody);
