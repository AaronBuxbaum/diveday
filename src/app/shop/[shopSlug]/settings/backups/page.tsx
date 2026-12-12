import type { Metadata } from "next";
import { BACKUP_SETTINGS_GATE } from "@/features/records/backup-export";
import { staffPage } from "../../_components/declare-staff-page";
import { BackupsSettingsPageBody } from "./page-body";

// See the sibling pages of Your data (ADR 20260804-instant-navigation).
export const instant = true;

/** Static metadata resolves before locale negotiation, so it stays English (ADR 20260729-diver-copy-localization). */
export const metadata: Metadata = { title: "Backups — DiveDay" };

export default staffPage(BackupsSettingsPageBody, BACKUP_SETTINGS_GATE);
