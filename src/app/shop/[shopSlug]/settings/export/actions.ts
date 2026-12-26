"use server";

import { z } from "zod";
import { getShopById } from "@/db/shop-setup/shops";
import { stepUpChallengeUrl } from "@/features/accounts/security-step-up";
import { hasRequiredStepUp } from "@/features/accounts/step-up";
import { feedLabels } from "@/features/crew-and-boats/calendar-sync";
import { parseForm, single } from "@/features/platform/form-parse";
import { type NoticeRedirect, revalidateWithNotice } from "@/features/platform/navigation";
import { type ActionContext, defineAction, land } from "@/features/platform/server-action";
import {
  disconnectShopBackupDestination,
  recordShopBackupDestination,
  runShopBackup,
  type SaveBackupDestinationRefusal,
} from "@/features/records/backup-export";
import { toDiverLocale } from "@/i18n/settings";
import { staffTranslator } from "@/i18n/staff-messages";
import { publicAppUrl } from "@/lib/messages/notifications";
import { BACKUP_GATES } from "../action-gates";

/**
 * Configure, test, and disconnect a shop's backup destination (docs ADR
 * 20260804-shop-owned-backup-export).
 *
 * These live beside the export page because scheduled delivery *is* the export
 * bundle on a schedule — one surface, `/settings/export`, since ADR
 * 20260806-one-data-out-surface.
 *
 * Two rules run through all three actions, the same two as the WhatsApp
 * settings beside them. The gate is re-checked against live roles on every
 * mutation — this surface configures a continuous export of the whole shop,
 * medical evidence included, so it holds the same owner/manager bar as the
 * export download, checked in the database rather than the JWT. And the
 * secret access key travels one way only: in through the form, sealed
 * straight into the row, and never back out to a response, a redirect
 * parameter, or a log line.
 */

/** Notices are codes; `page.tsx` picks the words (ADR 20260731-domain-layer-copy-leaks). */
export type Notice =
  | "saved"
  | "invalid"
  | "endpoint-invalid"
  | "endpoint-not-https"
  | "endpoint-private-host"
  | "secret-required"
  | "encryption-key-unset"
  | "encryption-key-invalid"
  | "disconnected"
  | "test-delivered"
  | "test-failed"
  | "no-destination";

const destinationSchema = z.object({
  endpoint: single(z.string().trim().min(1).max(500), ""),
  region: single(z.string().trim().min(1).max(100), ""),
  bucket: single(z.string().trim().min(1).max(200), ""),
  prefix: single(z.string().trim().max(200).optional(), ""),
  accessKeyId: single(z.string().trim().min(1).max(200), ""),
  // Optional: blank on an update means "keep the stored secret" — the form
  // never echoes it back, so blank must not mean "erase".
  secretAccessKey: single(z.string().max(500).optional(), ""),
});

function backupContext({ session, shopId, personId, path }: ActionContext) {
  return { session, shopId, personId, path: path("settings", "backups") };
}

/**
 * `SaveBackupDestinationRefusal` rides along beside `Notice` because the feature module answers in
 * its own snake_case domain spelling; `noticeUrl` normalises it to the kebab the bundle key uses,
 * so the refusal arrives worded rather than silent.
 */
const done: NoticeRedirect<Notice | SaveBackupDestinationRefusal> = revalidateWithNotice;

export const saveBackupDestinationAction = defineAction({
  gate: BACKUP_GATES,
  run: async (ctx, _input) => {
    const { session, shopId, path } = backupContext(ctx);
    const db = ctx.db;
    if (!(await hasRequiredStepUp(db, session, "backup"))) {
      return land(stepUpChallengeUrl(ctx.shopSlug, "backup", path));
    }

    const parsed = parseForm(destinationSchema, ctx.form);
    if (!parsed.ok) done(path, "invalid");

    const result = await recordShopBackupDestination(db, { shopId, ...parsed.data });
    if (result.status === "refused") done(path, result.reason);
    done(path, "saved");
  },
});

/**
 * Run a real backup right now — the same bundle, the same upload path the weekly cron takes — so
 * "is this bucket actually reachable with this key" is answered by a delivery row, not by hope.
 */
export const testBackupAction = defineAction({
  gate: BACKUP_GATES,
  run: async (ctx, _input) => {
    const { session, shopId, personId, path } = backupContext(ctx);
    const db = ctx.db;
    if (!(await hasRequiredStepUp(db, session, "backup"))) {
      return land(stepUpChallengeUrl(ctx.shopSlug, "backup", path));
    }

    const shop = await getShopById(db, shopId);
    const t = staffTranslator(toDiverLocale(shop?.defaultLocale));
    // Server configuration, never a request header (src/lib/messages/notifications/app-url.ts).
    const origin = publicAppUrl();

    const result = await runShopBackup(db, {
      shopId,
      trigger: "manual",
      readerPersonId: personId,
      origin,
      icsLabels: feedLabels(t, { shop: shop?.slug ?? "", scope: "shop_trips" }),
    });

    if (result.status === "delivered") done(path, "test-delivered");
    if (result.status === "failed") done(path, "test-failed", { reason: result.errorCode });
    done(path, "no-destination");
  },
});

export const disconnectBackupAction = defineAction({
  gate: BACKUP_GATES,
  run: async (ctx, _input) => {
    const { session, shopId, path } = backupContext(ctx);
    const db = ctx.db;
    if (!(await hasRequiredStepUp(db, session, "backup"))) {
      return land(stepUpChallengeUrl(ctx.shopSlug, "backup", path));
    }
    await disconnectShopBackupDestination(db, shopId);
    done(path, "disconnected");
  },
});
