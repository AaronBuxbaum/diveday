import type { Metadata } from "next";
import { staffPage } from "../_components/declare-staff-page";
import { ShopDayPrintPageBody } from "./page-body";

export const metadata: Metadata = {
  title: "Day packet — DiveDay",
};

export const instant = true;

export default staffPage(ShopDayPrintPageBody);
