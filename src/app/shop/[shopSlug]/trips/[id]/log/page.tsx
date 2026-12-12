import { staffPage } from "../../../_components/declare-staff-page";
import { DepartureLogPageBody } from "./page-body";
export const instant = true;
export const metadata = { title: "Departure log — DiveDay" };
export default staffPage(DepartureLogPageBody, { uuids: ["id"] });
