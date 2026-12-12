import { canPersonMergeDiver } from "@/features/people/diver-merge-page";
import { staffPage } from "../../../../_components/declare-staff-page";
import { MergeDiverPageBody } from "./page-body";

export const instant = true;

export default staffPage(MergeDiverPageBody, {
  allow: canPersonMergeDiver,
  refusal: ({ personId }) => ({ notice: "not-authorized-merge", landing: ["divers", personId] }),
  uuids: ["personId", "survivorId"],
});
