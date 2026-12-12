import { canPersonManageShopSettings } from "@/features/trips/trip-defaults-page";
import { staffPage } from "../../_components/declare-staff-page";
import { TripDefaultsPageBody } from "./page-body";

export const instant = true;

export const metadata = { title: "Trip defaults — DiveDay" };

export default staffPage(TripDefaultsPageBody, {
  allow: canPersonManageShopSettings,
  refusal: { notice: "settings-not-authorized" },
});
