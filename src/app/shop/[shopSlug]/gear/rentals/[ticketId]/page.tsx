import type { Metadata } from "next";
import { staffPage } from "../../../_components/declare-staff-page";
import { CounterRentalTicketPageBody } from "./page-body";

export const instant = true;

export const metadata: Metadata = {
  title: "Rental ticket — DiveDay",
  robots: { index: false, follow: false },
};

export default staffPage(CounterRentalTicketPageBody, { uuids: ["ticketId"] });
