import { and, eq, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { violatesUniqueIndex } from "@/db/platform/query-helpers";
import type { ShopWhatsappAccount } from "@/db/schema";
import { shopWhatsappAccounts } from "@/db/schema";
import type { CourtesyProvider } from "@/lib/messages/notifications";
import {
  type WhatsAppCredentials,
  type WhatsAppProviderOptions,
  type WhatsAppTextSender,
  whatsAppProvider,
  whatsAppTextSender,
} from "@/lib/messages/notifications";
import { log } from "@/lib/platform/log";
import { mustExist } from "@/lib/platform/must-exist";
import {
  openSecret,
  resolveSecretKey,
  type SecretKey,
  sealSecret,
} from "@/lib/platform/secret-box";
import { nowDate } from "@/lib/time/clock";

/**
 * A shop's own WhatsApp sender (ADR 20260802-whatsapp-cloud-api-per-shop). The plaintext token never leaves this
 * module: callers get a ready-made {@link CourtesyProvider} closed over it. Returns codes, never sentences.
 */

type WhatsAppKeyRefusal = "encryption_key_unset" | "encryption_key_invalid";

/**
 * Why a connection was not stored. The number is the inbound tenant key (H-20260916-may-dive-chain-share), so it
 * resolves to one shop or none; a WABA may be shared across a chain's shops.
 */
export type WhatsAppConnectRefusal = WhatsAppKeyRefusal | "phone_number_already_connected";

/** Named so its 23505 can be told apart; the signup itself runs under {@link claimWhatsAppNumber}'s locks. */
const PHONE_NUMBER_UNIQUE_INDEX = "shop_whatsapp_accounts_phone_number_unique";

export type ConnectWhatsAppInput = {
  shopId: string;
  phoneNumberId: string;
  /** Plaintext, straight from the staff form; sealed before it reaches a column. */
  accessToken: string;
  templateName: string;
  templateLanguage: string;
  displayPhoneNumber?: string | null;
  wabaId?: string | null;
  /** Sealed with the token, for re-registering with Meta. Omit on a reconnect: the stored PIN is the only copy. */
  registrationPin?: string | null;
  now?: Date;
};

export type ConnectWhatsAppResult =
  | { status: "connected"; account: ShopWhatsappAccount }
  | { status: "refused"; reason: WhatsAppConnectRefusal };

/** Options exist so tests can supply a key and a fake fetch without touching the environment. */
export type WhatsAppSenderOptions = {
  key?: SecretKey | null;
  fetchImpl?: typeof fetch;
  providerOptions?: WhatsAppProviderOptions;
};

/** The sealing key, or why not: a missing key refuses rather than letting Connect appear to succeed. */
function resolveKey(options: WhatsAppSenderOptions): SecretKey | WhatsAppKeyRefusal {
  return resolveSecretKey(options.key);
}

/**
 * The `template_name` of a row *parked* after registering its number: it keeps the sealed PIN (else Meta answers
 * 133005 on the next Connect) and claims the WABA, and every reader treats it as not connected.
 */
export const SETUP_INCOMPLETE_TEMPLATE = "";

/** Whether a stored row finished signup, rather than being parked to keep its PIN. */
export function isWhatsAppSetupComplete(account: Pick<ShopWhatsappAccount, "templateName">) {
  return account.templateName !== SETUP_INCOMPLETE_TEMPLATE;
}

/** The shop's connected account, or null (also for a parked row). */
export async function getShopWhatsAppAccount(
  db: DbExecutor,
  shopId: string,
): Promise<ShopWhatsappAccount | null> {
  const row = await getShopWhatsAppRegistration(db, shopId);
  return row && isWhatsAppSetupComplete(row) ? row : null;
}

/** The one public fact: the number, for the footer, from a finished row; the select never reaches the credential. */
export async function shopPublicWhatsAppNumber(
  db: DbExecutor,
  shopId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ number: shopWhatsappAccounts.displayPhoneNumber })
    .from(shopWhatsappAccounts)
    .where(
      and(
        eq(shopWhatsappAccounts.shopId, shopId),
        ne(shopWhatsappAccounts.templateName, SETUP_INCOMPLETE_TEMPLATE),
      ),
    )
    .limit(1);
  return row?.number ?? null;
}

/** The stored row whether or not signup finished; the signup flow alone needs a parked row's PIN. */
export async function getShopWhatsAppRegistration(
  db: DbExecutor,
  shopId: string,
): Promise<ShopWhatsappAccount | null> {
  const [row] = await db
    .select()
    .from(shopWhatsappAccounts)
    .where(eq(shopWhatsappAccounts.shopId, shopId))
    .limit(1);
  return row ?? null;
}

/** The PIN a stored row was registered with, or null; for re-registering a parked number. */
export function openRegistrationPin(
  account: Pick<ShopWhatsappAccount, "registrationPinSealed">,
  options: WhatsAppSenderOptions = {},
): string | null {
  const key = resolveKey(options);
  if (typeof key === "string" || !account.registrationPinSealed) return null;
  return openSecret(account.registrationPinSealed, key);
}

/** The shop holding a phone number id, with its recorded WABA, or null. */
export async function whatsAppAccountForPhoneNumber(
  db: DbExecutor,
  phoneNumberId: string,
): Promise<{ shopId: string; wabaId: string | null } | null> {
  const [row] = await db
    .select({ shopId: shopWhatsappAccounts.shopId, wabaId: shopWhatsappAccounts.wabaId })
    .from(shopWhatsappAccounts)
    .where(eq(shopWhatsappAccounts.phoneNumberId, phoneNumberId))
    .limit(1);
  return row ?? null;
}

/**
 * The tenant for every inbound WhatsApp event (H-20260916-may-dive-chain-share). Only the number decides, with no
 * WABA fallback, and a WABA the event names must match the row's. Null means drop.
 */
export async function shopIdForWhatsAppEvent(
  db: DbExecutor,
  event: { phoneNumberId: string | null; wabaId: string | null },
): Promise<string | null> {
  if (!event.phoneNumberId) return null;
  const account = await whatsAppAccountForPhoneNumber(db, event.phoneNumberId);
  if (!account) return null;
  if (event.wabaId && account.wabaId !== event.wabaId) {
    // Ids only, never the WABA or the number — the same posture as the route.
    log("whatsapp_account.number_waba_mismatch", "error", {
      shopId: account.shopId,
      rowHasWaba: account.wabaId !== null,
    });
    return null;
  }
  return account.shopId;
}

/**
 * Connect or re-connect a shop's sender (upsert). A number another shop holds arrives as a raw 23505, caught by
 * the index name so no other failure reads as "already connected". A shared WABA is fine.
 */
export async function connectShopWhatsAppAccount(
  db: DbExecutor,
  input: ConnectWhatsAppInput,
  options: WhatsAppSenderOptions = {},
): Promise<ConnectWhatsAppResult> {
  const key = resolveKey(options);
  if (typeof key === "string") return { status: "refused", reason: key };

  const now = input.now ?? nowDate();
  const values = {
    shopId: input.shopId,
    phoneNumberId: input.phoneNumberId.trim(),
    displayPhoneNumber: input.displayPhoneNumber?.trim() || null,
    wabaId: input.wabaId?.trim() || null,
    accessTokenSealed: sealSecret(input.accessToken.trim(), key),
    templateName: input.templateName.trim(),
    templateLanguage: input.templateLanguage.trim(),
    updatedAt: now,
  };
  // Only when there is a PIN: a reconnect passes none, and overwriting would destroy the number's only PIN.
  const pin = input.registrationPin?.trim()
    ? { registrationPinSealed: sealSecret(input.registrationPin.trim(), key) }
    : {};
  try {
    // Own savepoint: under `claimWhatsAppNumber` a bare 23505 would abort the caller's transaction.
    const account = await db.transaction(async (savepoint) => {
      const [row] = await savepoint
        .insert(shopWhatsappAccounts)
        .values({ ...values, ...pin, connectedAt: now, numberAssignedAt: now })
        .onConflictDoUpdate({
          target: shopWhatsappAccounts.shopId,
          // `connectedAt` survives a reconnect; `verifiedAt` does not, since new credentials are unproven.
          set: {
            ...values,
            ...pin,
            verifiedAt: null,
            numberAssignedAt: sql`case when ${shopWhatsappAccounts.phoneNumberId} is distinct from excluded.phone_number_id or ${shopWhatsappAccounts.wabaId} is distinct from excluded.waba_id then ${now.toISOString()}::timestamptz else ${shopWhatsappAccounts.numberAssignedAt} end`,
          },
        })
        .returning();
      return mustExist(row, "the saved WhatsApp account");
    });
    return { status: "connected", account };
  } catch (error) {
    if (violatesUniqueIndex(error, PHONE_NUMBER_UNIQUE_INDEX)) {
      return { status: "refused", reason: "phone_number_already_connected" };
    }
    throw error;
  }
}

export type WhatsAppNumberClaim<T> =
  | { status: "held_elsewhere" }
  | { status: "busy" }
  | { status: "claimed"; value: T };

/** `set local` bounds for the claim transaction: the idle timeout covers the Graph calls (3 x 10 s) between statements. */
const CLAIM_BOUNDS = [
  sql`set local lock_timeout = '5s'`,
  sql`set local statement_timeout = '15s'`,
  sql`set local idle_in_transaction_session_timeout = '45s'`,
];

/** Rows out of a `tx.execute` result, whichever shape the driver returned. */
function executedRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  const rows = (result as { rows?: unknown })?.rows;
  return Array.isArray(rows) ? (rows as T[]) : [];
}

async function tryTransactionLock(tx: DbExecutor, key: string): Promise<boolean> {
  const result = await tx.execute(
    sql`select pg_try_advisory_xact_lock(hashtext(${key})) as locked`,
  );
  return executedRows<{ locked: boolean }>(result)[0]?.locked === true;
}

/** Age past which another shop's claim deletes a parked row holding the number (measured from `updated_at`). */
export const PARKED_REGISTRATION_STALE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Run one shop's WhatsApp Connect with the number to itself (H-20260916-may-dive-chain-share): registering at Meta
 * mints a PIN, so two racing Connects would bind one number and lose a PIN.
 *
 * The holder check, `work` and the insert run in one transaction under advisory locks taken shop, then WABA, then
 * number (fixed order, no deadlock); a Connect that cannot take them is refused `busy` rather than queued, so
 * waiters never drain the pool. Transaction locks: a crash leaves nothing reserved.
 *
 * `work` must write through the transaction and must not redirect; do the code exchange before calling this.
 */
export async function claimWhatsAppNumber<T>(
  db: AppDb,
  input: { shopId: string; wabaId: string; phoneNumberId: string },
  work: (tx: DbExecutor) => Promise<T>,
): Promise<WhatsAppNumberClaim<T>> {
  return db.transaction(async (tx): Promise<WhatsAppNumberClaim<T>> => {
    for (const bound of CLAIM_BOUNDS) await tx.execute(bound);
    if (!(await tryTransactionLock(tx, `whatsapp-shop:${input.shopId}`))) return { status: "busy" };
    if (!(await tryTransactionLock(tx, `whatsapp-waba:${input.wabaId}`))) return { status: "busy" };
    if (!(await tryTransactionLock(tx, `whatsapp-number:${input.phoneNumberId}`))) {
      return { status: "busy" };
    }
    // Under the number lock, so no other Connect can be finishing that row now.
    const released = await tx
      .delete(shopWhatsappAccounts)
      .where(
        and(
          eq(shopWhatsappAccounts.phoneNumberId, input.phoneNumberId),
          ne(shopWhatsappAccounts.shopId, input.shopId),
          eq(shopWhatsappAccounts.templateName, SETUP_INCOMPLETE_TEMPLATE),
          isNull(shopWhatsappAccounts.verifiedAt),
          lt(
            shopWhatsappAccounts.updatedAt,
            new Date(nowDate().getTime() - PARKED_REGISTRATION_STALE_MS),
          ),
        ),
      )
      .returning({ shopId: shopWhatsappAccounts.shopId });
    for (const row of released) {
      // Ids only, never the number — the same posture as the webhook route.
      log("whatsapp_account.stale_parked_released", "warn", {
        shopId: row.shopId,
        claimingShopId: input.shopId,
      });
    }
    const holder = await whatsAppAccountForPhoneNumber(tx, input.phoneNumberId);
    if (holder && holder.shopId !== input.shopId) return { status: "held_elsewhere" };
    return { status: "claimed", value: await work(tx) };
  });
}

/** Disconnect by deleting the row — holding a live credential a shop revoked serves nobody. */
export async function disconnectShopWhatsAppAccount(
  db: DbExecutor,
  shopId: string,
): Promise<boolean> {
  const deleted = await db
    .delete(shopWhatsappAccounts)
    .where(eq(shopWhatsappAccounts.shopId, shopId))
    .returning({ shopId: shopWhatsappAccounts.shopId });
  return deleted.length > 0;
}

/** Record that a test send actually reached Meta, so staff see proven rather than merely saved. */
export async function markShopWhatsAppVerified(
  db: DbExecutor,
  shopId: string,
  now: Date = nowDate(),
): Promise<void> {
  await db
    .update(shopWhatsappAccounts)
    .set({ verifiedAt: now, updatedAt: now })
    .where(eq(shopWhatsappAccounts.shopId, shopId));
}

/** A sender for one row, or null (no key, a rotated key, or parked): every caller then falls back to SMS. */
export function whatsAppProviderForAccount(
  account: ShopWhatsappAccount,
  options: WhatsAppSenderOptions = {},
): CourtesyProvider | null {
  if (!isWhatsAppSetupComplete(account)) return null;
  const key = resolveKey(options);
  if (typeof key === "string") return null;
  const accessToken = openSecret(account.accessTokenSealed, key);
  if (!accessToken) return null;
  const credentials: WhatsAppCredentials = {
    phoneNumberId: account.phoneNumberId,
    accessToken,
    templateName: account.templateName,
    templateLanguage: account.templateLanguage,
  };
  return whatsAppProvider(credentials, options.fetchImpl ?? fetch, options.providerOptions);
}

/** The free-text sender for typed replies (ADR 20260907-two-way-inbox); same null rule. */
export function whatsAppTextSenderForAccount(
  account: ShopWhatsappAccount,
  options: WhatsAppSenderOptions = {},
): WhatsAppTextSender | null {
  if (!isWhatsAppSetupComplete(account)) return null;
  const key = resolveKey(options);
  if (typeof key === "string") return null;
  const accessToken = openSecret(account.accessTokenSealed, key);
  if (!accessToken) return null;
  return whatsAppTextSender(
    { phoneNumberId: account.phoneNumberId, accessToken },
    options.fetchImpl ?? fetch,
    options.providerOptions,
  );
}

/** Senders keyed by shop id for the crons' single pass; a shop with no usable row is absent. */
export async function whatsAppProvidersForShops(
  db: DbExecutor,
  shopIds: readonly string[],
  options: WhatsAppSenderOptions = {},
): Promise<Map<string, CourtesyProvider>> {
  const senders = new Map<string, CourtesyProvider>();
  const unique = [...new Set(shopIds)];
  if (unique.length === 0) return senders;
  const rows = await db
    .select()
    .from(shopWhatsappAccounts)
    .where(inArray(shopWhatsappAccounts.shopId, unique));
  for (const row of rows) {
    const provider = whatsAppProviderForAccount(row, options);
    if (provider) senders.set(row.shopId, provider);
  }
  return senders;
}
