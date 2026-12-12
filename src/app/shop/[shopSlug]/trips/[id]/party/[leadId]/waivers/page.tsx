import { staffPage } from "../../../../../_components/declare-staff-page";
import { PartyWaiversPageBody } from "./page-body";

export const instant = true;

export default staffPage(PartyWaiversPageBody, { uuids: ["id", "leadId"] });
