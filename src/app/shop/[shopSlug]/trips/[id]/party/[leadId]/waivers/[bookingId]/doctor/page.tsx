import { staffPage } from "../../../../../../../_components/declare-staff-page";
import { CounterDoctorFormPageBody } from "./page-body";

export const instant = true;

export default staffPage(CounterDoctorFormPageBody, { uuids: ["id", "leadId", "bookingId"] });
