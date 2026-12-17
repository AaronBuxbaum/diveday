import { getDb } from "@/db/client";
import { sendNotification } from "@/db/messages/notifications";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { recordPreviewActivity } from "@/features/demo/demo-preview";
import { recordDemoEntry } from "@/features/reports/funnel";
import type { DemoRoleId } from "@/lib/demo/demo-roles";
import { trackEvent } from "@/lib/platform/analytics";
import { log } from "@/lib/platform/log";
import { alertRecipient } from "@/lib/platform/platform-mail";
import type { FunnelSource } from "@/lib/reports/funnel";

/**
 * What DiveDay records when somebody tries the live demo: the typed funnel event, a `demo_entries`
 * row for the founder digest, and the founder's alert mail (docs ADR 20260805-demo-try-alerts,
 * 20261007-founder-metrics).
 */

/** Announce one demo entry, best-effort. */
export async function announceDemoEntry(input: {
  slug: string;
  role: DemoRoleId;
  source: FunnelSource | "unknown";
}): Promise<void> {
  const { slug, role, source } = input;

  // Two independent observers, two independent guards — never one try block around both.
  try {
    await trackEvent({ name: "demo_entered", source, role });
  } catch (error) {
    log("demo.entered_event_failed", "warn", {
      errorCode: error instanceof Error ? error.name : "unknown_error",
    });
  }

  // The founder digest's count (ADR 20261007-founder-metrics): a row of DiveDay's own, unkeyed from
  // the minted shop so the idle-demo reaper does not take the count with it.
  try {
    await recordDemoEntry(await getDb(), { source, role });
  } catch (error) {
    log("demo.entry_row_failed", "error", {
      errorCode: error instanceof Error ? error.name : "unknown_error",
    });
  }

  try {
    const db = await getDb();
    // The alert needs the minted shop's row id: `notification_send_queue` FKs
    // to it, which is what lets a retryable failure be durable and what lets
    // the idle-demo reaper clear the row along with the shop it belongs to.
    const shop = await getShopBySlug(db, slug);
    if (!shop) return;
    await sendNotification(db, {
      kind: "operator_alert",
      event: "demo_started",
      shopId: shop.id,
      to: alertRecipient(),
      shopSlug: slug,
      role,
      source,
    });
  } catch (error) {
    log("demo.entry_alert_failed", "error", {
      errorCode: error instanceof Error ? error.name : "unknown_error",
    });
  }
}

/**
 * Note real input inside whatever shop a staff session just touched, and mail the founder the first
 * time that shop is a prospect's preview (ADR 20261116-demo-previews).
 */
export async function announcePreviewActivity(shopId: string): Promise<void> {
  try {
    const db = await getDb();
    const preview = await recordPreviewActivity(db, shopId);
    if (!preview) return;
    await sendNotification(db, {
      kind: "operator_alert",
      event: "preview_active",
      shopId,
      to: alertRecipient(),
      previewId: preview.id,
      prospectName: preview.prospectName,
      shopSlug: preview.shopSlug,
      fetchCount: preview.fetchCount,
      openCount: preview.openCount,
    });
  } catch (error) {
    log("preview.activity_failed", "error", {
      errorCode: error instanceof Error ? error.name : "unknown_error",
    });
  }
}
