import type { Metadata } from "next";
import { staffPage } from "../_components/declare-staff-page";
import { OrdersIndexPageBody } from "./page-body";

export const instant = true;

export const metadata: Metadata = { title: "Orders — DiveDay" };

export default staffPage(OrdersIndexPageBody);
