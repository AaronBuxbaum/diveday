import { and, asc, eq, isNull } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { unshownOrder } from "@/db/platform/query-helpers";
import {
  shopBackupDestinations,
  shopIntegrations,
  shops,
  shopWhatsappAccounts,
} from "@/db/schema/index";
import type { SealedSecretSample } from "@/lib/platform/secret-box";

/**
 * One stored value per sealed-secret kind for the deploy's key check (`scripts/check-sealing-keys.ts`), the oldest, most likely sealed under a previous key. Read-only.
 * Not demo shops (their seeded backup key is not really sealed) or disconnected connectors.
 */
export async function sealedSecretSamples(db: DbExecutor): Promise<SealedSecretSample[]> {
  const [whatsapp] = await db
    .select({ sealed: shopWhatsappAccounts.accessTokenSealed })
    .from(shopWhatsappAccounts)
    .innerJoin(shops, eq(shops.id, shopWhatsappAccounts.shopId))
    .where(eq(shops.isDemo, false))
    .orderBy(asc(shopWhatsappAccounts.connectedAt), asc(shopWhatsappAccounts.shopId))
    .limit(1);
  const [connector] = await db
    .select({ sealed: shopIntegrations.credentialsSealed })
    .from(shopIntegrations)
    .innerJoin(shops, eq(shops.id, shopIntegrations.shopId))
    .where(and(isNull(shopIntegrations.deletedAt), eq(shops.isDemo, false)))
    .orderBy(...unshownOrder(asc(shopIntegrations.connectedAt), asc(shopIntegrations.id)))
    .limit(1);
  const [backup] = await db
    .select({ sealed: shopBackupDestinations.secretAccessKeySealed })
    .from(shopBackupDestinations)
    .innerJoin(shops, eq(shops.id, shopBackupDestinations.shopId))
    .where(eq(shops.isDemo, false))
    .orderBy(asc(shopBackupDestinations.connectedAt), asc(shopBackupDestinations.shopId))
    .limit(1);
  return [
    whatsapp && { kind: "whatsapp" as const, sealed: whatsapp.sealed },
    connector && { kind: "connector" as const, sealed: connector.sealed },
    backup && { kind: "backup" as const, sealed: backup.sealed },
  ].filter((sample): sample is SealedSecretSample => Boolean(sample));
}
