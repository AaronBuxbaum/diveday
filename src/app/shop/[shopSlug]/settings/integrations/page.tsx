import type { Metadata } from "next";
import { INTEGRATION_SETTINGS_GATE } from "@/features/shop-setup/integrations";
import { staffPage } from "../../_components/declare-staff-page";
import { IntegrationsSettingsPageBody } from "./page-body";

export const instant = true;
export const metadata: Metadata = { title: "Integrations — DiveDay" };

export default staffPage(IntegrationsSettingsPageBody, INTEGRATION_SETTINGS_GATE);
