import type { Metadata } from "next";
import { staffPage } from "../../_components/declare-staff-page";
import { CounterCardPageBody } from "./page-body";

export const instant = true;

export const metadata: Metadata = {
  title: "Counter card — DiveDay",
  robots: { index: false, follow: false },
};

export default staffPage(CounterCardPageBody);
