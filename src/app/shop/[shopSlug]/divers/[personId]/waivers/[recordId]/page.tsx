import { staffPage } from "../../../../_components/declare-staff-page";
import { SignedWaiverPageBody } from "./page-body";

export const instant = true;

export default staffPage(SignedWaiverPageBody, { uuids: ["personId", "recordId"] });
