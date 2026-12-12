import { staffPage } from "../../../_components/declare-staff-page";
import { ComputerDivesPageBody } from "./page-body";

export const instant = true;

export default staffPage(ComputerDivesPageBody, { uuids: ["personId"] });
