import { staffPage } from "../../../../_components/declare-staff-page";
import { PrintDepartureLogPageBody } from "./page-body";
export const instant = true;
export const metadata = { title: "Print departure log — DiveDay" };
export default staffPage(PrintDepartureLogPageBody, { uuids: ["id"] });
