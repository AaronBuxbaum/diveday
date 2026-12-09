"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { canPersonBackfillIntegrations, canPersonManageShopSettings } from "@/db/accounts/authz";
import { getDb } from "@/db/client";
import { recordShopActivity } from "@/db/day/shop-activity";
import { getShopById } from "@/db/shop-setup/shops";
import { requireStaffSession } from "@/features/accounts/session";
import {
  formValue,
  parseForm,
  readForm,
  single,
  text,
  trimmedText,
} from "@/features/platform/form-parse";
import { type NoticeRedirect, revalidateWithNotice } from "@/features/platform/navigation";
import { defineAction, land } from "@/features/platform/server-action";
import { runIntegrationBackfill } from "@/features/shop-setup/integration-backfill";
import {
  chooseSquareLocation,
  createIntegrationOAuthState,
  disconnectShopIntegration,
  editShopIntegrationSettings,
  getShopIntegration,
  INTEGRATION_PROVIDER_REGISTRY,
  integrationCallbackUrl,
  normalizeShopifyDomain,
  normalizeZapierEventTypes,
  normalizeZapierWebhookUrl,
  quickBooksAuthorizationUrl,
  quickBooksConfigFromEnvironment,
  readIntegrationCredentials,
  recordShopIntegration,
  sendZapierTest,
  shopifyAuthorizationUrl,
  shopifyConfigFromEnvironment,
  squareAuthorizationUrl,
  squareConfigFromEnvironment,
  syncShopifyCatalog,
} from "@/features/shop-setup/integrations";
import { publicAppUrl } from "@/lib/messages/notifications";
import { secretKeyFromEnvironment } from "@/lib/platform/secret-box";
import { noticeUrl, shopPath } from "@/lib/platform/staff-notices";
import { backfillSince } from "./earlier-checkouts";

type Notice =
  | "connected"
  | "saved"
  | "disconnected"
  | "sync-complete"
  | "test-sent"
  | "invalid"
  | "not-configured"
  | "not-authorized"
  | "failed"
  | "encryption-key-unset"
  | "encryption-key-invalid"
  | "earlier-sent"
  | "earlier-partial"
  | "earlier-none"
  | "earlier-not-owner"
  | "earlier-invalid";

const shopifyDomainSchema = z.object({
  shopDomain: single(z.string().trim().min(1).max(120), ""),
});
const zapierForm = z.object({ webhookUrl: text() });
const quickBooksForm = z.object({ incomeAccountId: trimmedText() });
const providerForm = z.object({ provider: formValue() });

async function integrationContext() {
  const session = await requireStaffSession();
  const db = await getDb();
  const path = shopPath(session.user.shopSlug, "settings", "integrations");
  const allowed = await canPersonManageShopSettings(db, session.user.shopId, session.user.personId);
  if (!allowed) redirect(noticeUrl(shopPath(session.user.shopSlug), "integrations-not-authorized"));
  return { db, session, path };
}

function secureStorageNotice(): "encryption-key-unset" | "encryption-key-invalid" | null {
  const result = secretKeyFromEnvironment();
  if (result.status === "ok") return null;
  return result.status === "unset" ? "encryption-key-unset" : "encryption-key-invalid";
}

const done: NoticeRedirect<Notice> = revalidateWithNotice;

export const startShopifyConnectionAction = defineAction({
  gate: "staff",
  run: async (ctx, _input) => {
    const { db, session, path } = await integrationContext();
    const parsed = parseForm(shopifyDomainSchema, ctx.form);
    const config = shopifyConfigFromEnvironment();
    const appHost = publicAppUrl();
    if (!parsed.ok || !config || !appHost || secureStorageNotice())
      done(path, !parsed.ok ? "invalid" : "not-configured");
    // Normalized *before* the state row is minted. The schema only bounds the
    // length, and `shopifyAuthorizationUrl` throws on anything that is not
    // `*.myshopify.com` -- so a shop typing its own name or its storefront
    // domain, which is the likeliest first attempt, got Next's error boundary
    // instead of the refusal this action already has a notice for, and left an
    // orphaned OAuth state row behind it.
    const shopDomain = normalizeShopifyDomain(parsed.data.shopDomain);
    if (!shopDomain) done(path, "invalid");
    const state = await createIntegrationOAuthState(db, {
      shopId: session.user.shopId,
      personId: session.user.personId,
      provider: "shopify",
      context: { shopDomain },
    });
    return land(
      shopifyAuthorizationUrl({
        config,
        shopDomain,
        state,
        redirectUri: integrationCallbackUrl(appHost, "shopify"),
      }),
    );
  },
});

export const startQuickBooksConnectionAction = defineAction({
  gate: "staff",
  run: async (_ctx, _input) => {
    const { db, session, path } = await integrationContext();
    const config = quickBooksConfigFromEnvironment();
    const appHost = publicAppUrl();
    const storageNotice = secureStorageNotice();
    if (!config || !appHost || storageNotice) done(path, storageNotice ?? "not-configured");
    const state = await createIntegrationOAuthState(db, {
      shopId: session.user.shopId,
      personId: session.user.personId,
      provider: "quickbooks",
    });
    return land(
      quickBooksAuthorizationUrl({
        config,
        state,
        redirectUri: integrationCallbackUrl(appHost, "quickbooks"),
      }),
    );
  },
});

export const saveZapierIntegrationAction = defineAction({
  gate: "staff",
  run: async (ctx, _input) => {
    const { db, session, path } = await integrationContext();
    const url = normalizeZapierWebhookUrl(readForm(zapierForm, ctx.form).webhookUrl);
    const eventTypes = normalizeZapierEventTypes(
      ctx.form.getAll("eventType").filter((value): value is string => typeof value === "string"),
    );
    const storageNotice = secureStorageNotice();
    if (!url || eventTypes.length === 0) done(path, "invalid");
    if (storageNotice) done(path, storageNotice);
    try {
      await recordShopIntegration(db, {
        shopId: session.user.shopId,
        provider: "zapier",
        credentials: { webhookUrl: url },
        externalLabel: "Zapier Catch Hook",
        settings: { eventTypes },
      });
    } catch {
      done(path, "failed");
    }
    done(path, "connected");
  },
});

export const updateZapierEventsAction = defineAction({
  gate: "staff",
  run: async (ctx, _input) => {
    const { db, session, path } = await integrationContext();
    const eventTypes = normalizeZapierEventTypes(
      ctx.form.getAll("eventType").filter((value): value is string => typeof value === "string"),
    );
    if (eventTypes.length === 0) done(path, "invalid");
    const row = await getShopIntegration(db, session.user.shopId, "zapier");
    if (!row) done(path, "failed");
    await editShopIntegrationSettings(db, {
      shopId: session.user.shopId,
      provider: "zapier",
      settings: { ...row.settings, eventTypes },
    });
    done(path, "saved");
  },
});

export const updateQuickBooksSettingsAction = defineAction({
  gate: "staff",
  input: quickBooksForm,
  run: async (_ctx, { incomeAccountId }) => {
    const { db, session, path } = await integrationContext();
    if (incomeAccountId && !/^\d{1,32}$/.test(incomeAccountId)) done(path, "invalid");
    const row = await getShopIntegration(db, session.user.shopId, "quickbooks");
    if (!row) done(path, "failed");
    await editShopIntegrationSettings(db, {
      shopId: session.user.shopId,
      provider: "quickbooks",
      settings: {
        ...row.settings,
        eventTypes: [...INTEGRATION_PROVIDER_REGISTRY.quickbooks.eventTypes],
        ...(incomeAccountId ? { incomeAccountId } : {}),
      },
    });
    done(path, "saved");
  },
});

export const syncShopifyCatalogAction = defineAction({
  gate: "staff",
  run: async (_ctx, _input) => {
    const { db, session, path } = await integrationContext();
    const config = shopifyConfigFromEnvironment();
    if (!config) done(path, "not-configured");
    // `done()` throws to unwind the action (Next's `redirect()` sentinel), so it
    // must sit outside the `try` -- inside, the bare `catch` swallowed the
    // *success* redirect and the only outcome this button could produce was
    // "failed", after a sync that had already pushed the whole catalog.
    let synced: number;
    try {
      const result = await syncShopifyCatalog(db, session.user.shopId, config);
      // A partial sync still moved products and left the failures on the
      // integration's health; only a sync that moved nothing is "failed".
      if (result.synced === 0 && result.failed > 0) throw new Error(result.firstError ?? "failed");
      synced = result.synced;
    } catch {
      done(path, "failed");
    }
    done(path, "sync-complete", { count: synced });
  },
});

export const testZapierIntegrationAction = defineAction({
  gate: "staff",
  run: async (_ctx, _input) => {
    const { db, session, path } = await integrationContext();
    const row = await getShopIntegration(db, session.user.shopId, "zapier");
    if (!row) done(path, "failed");
    const stored = await readIntegrationCredentials(row);
    if (stored.status !== "ok" || typeof stored.credentials.webhookUrl !== "string")
      done(path, "failed");
    const result = await sendZapierTest(
      stored.credentials.webhookUrl as string,
      session.user.shopId,
    );
    done(path, result.status === "sent" ? "test-sent" : "failed");
  },
});

export const disconnectIntegrationAction = defineAction({
  gate: "staff",
  run: async (ctx, _input) => {
    const { db, session, path } = await integrationContext();
    const provider = readForm(providerForm, ctx.form).provider;
    if (
      provider !== "shopify" &&
      provider !== "quickbooks" &&
      provider !== "zapier" &&
      provider !== "square"
    )
      done(path, "invalid");
    await disconnectShopIntegration(db, session.user.shopId, provider);
    done(path, "disconnected");
  },
});

const earlierForm = z.object({ integrationId: single(z.uuid()), since: formValue() });

/**
 * **"Send earlier checkouts"**: queue the checkouts, tips and
 * refunds this provider has never been handed. Owner only, checked live on
 * every call and not only by the page drawing the card; the preview the owner
 * confirmed is not trusted, the run recomputes what is unsent.
 */
export const sendEarlierCheckoutsAction = defineAction({
  gate: "staff",
  run: async (ctx, _input) => {
    const { db, session, path } = await integrationContext();
    if (!(await canPersonBackfillIntegrations(db, session.user.shopId, session.user.personId))) {
      done(path, "earlier-not-owner");
    }
    const parsed = parseForm(earlierForm, ctx.form);
    const shop = await getShopById(db, session.user.shopId);
    const since = parsed.ok && shop ? backfillSince(parsed.data.since, shop.timezone) : null;
    if (!parsed.ok || !since) done(path, "earlier-invalid");
    const result = await runIntegrationBackfill(db, {
      shopId: session.user.shopId,
      integrationId: parsed.data.integrationId,
      since,
    });
    if (!result.ok) done(path, "earlier-invalid");
    const sent = result.sent.checkouts + result.sent.tips + result.sent.refunds;
    // Provider, how many, from which day: no ids and no diver. Skipped when the
    // run sent nothing, so a re-run is not a line.
    if (sent > 0) {
      await recordShopActivity(db, {
        shopId: session.user.shopId,
        actorPersonId: session.user.personId,
        write: {
          code: "integration_backfill_sent",
          provider: result.provider,
          count: sent,
          since: String(parsed.data.since),
        },
      });
    }
    if (result.remaining > 0) done(path, "earlier-partial", { count: result.remaining });
    done(path, sent === 0 ? "earlier-none" : "earlier-sent", { count: sent });
  },
});

export const startSquareConnectionAction = defineAction({
  gate: "staff",
  run: async (_ctx, _input) => {
    const { db, session, path } = await integrationContext();
    const shop = await getShopById(db, session.user.shopId);
    if (!shop || shop.isDemo) done(path, "invalid");
    const config = squareConfigFromEnvironment();
    const appHost = publicAppUrl();
    const storageNotice = secureStorageNotice();
    if (!config || !appHost || storageNotice) done(path, storageNotice ?? "not-configured");
    const state = await createIntegrationOAuthState(db, {
      shopId: session.user.shopId,
      personId: session.user.personId,
      provider: "square",
      context: { environment: config.environment },
    });
    return land(
      squareAuthorizationUrl({
        config,
        state,
        redirectUri: integrationCallbackUrl(appHost, "square"),
      }),
    );
  },
});

const squareLocationForm = z.object({ locationId: single(z.string().min(1).max(192)) });
export const chooseSquareLocationAction = defineAction({
  gate: "staff",
  run: async (ctx, _input) => {
    const { db, session, path } = await integrationContext();
    const parsed = parseForm(squareLocationForm, ctx.form);
    if (!parsed.ok) done(path, "invalid");
    const selected = await chooseSquareLocation(db, {
      shopId: session.user.shopId,
      personId: session.user.personId,
      locationId: parsed.data.locationId,
    });
    done(path, selected ? "saved" : "failed");
  },
});
