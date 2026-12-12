import { staffPage } from "../../../_components/declare-staff-page";
import { PageBody } from "./page-body";

export const instant = true;

export const metadata = { title: "How it went — DiveDay" };

export default staffPage(PageBody, { uuids: ["id"] });
