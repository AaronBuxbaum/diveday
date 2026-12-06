import {
  beginOfflineTenantVerificationRound,
  purgeOfflineManifestsExceptShop,
} from "@/features/boarding/offline";

export async function purgeAsVerifiedShop(shopSlug: string) {
  return purgeOfflineManifestsExceptShop(shopSlug, await beginOfflineTenantVerificationRound());
}
