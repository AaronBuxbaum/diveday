import type { Metadata } from "next";
import { canPersonManageMessagingSettings } from "@/features/messages/diver-messages-page";
import { staffPage } from "../../_components/declare-staff-page";
import { DiverMessagesPageBody } from "./page-body";

/** Static metadata resolves before locale negotiation, so it stays English. */
export const metadata: Metadata = { title: "Messages your divers get — DiveDay" };

// `instant = true` asserts that navigating into this page paints its
// `loading.tsx` at once (ADR 20260804-instant-navigation).
export const instant = true;

export default staffPage(DiverMessagesPageBody, {
  allow: canPersonManageMessagingSettings,
  refusal: { notice: "settings-not-authorized" },
});
