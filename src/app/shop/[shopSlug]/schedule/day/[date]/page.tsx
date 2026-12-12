import type { Metadata } from "next";
import { isShopDayParam } from "@/lib/time/calendar-date";
import { staffPage } from "../../../_components/declare-staff-page";
import { PastDayPageBody } from "./page-body";

// The staff family's contract (ADR 20260804-instant-navigation): this
// segment's `loading.tsx` paints first, and nothing above it reads the request.
export const instant = true;

export const metadata: Metadata = {
  title: "A day on the water — DiveDay",
};

export default staffPage(PastDayPageBody, { segments: { date: isShopDayParam } });
