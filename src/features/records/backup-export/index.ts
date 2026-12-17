/**
 * Weekly backup bundle to storage the shop owns (ADR 20260804-shop-owned-backup-export); contract in
 * ./README.md. `openBackupCredentials` and the signer are deliberately absent.
 */

export {
  listBackupDeliveries,
  listShopsDueForBackup,
} from "./delivery-store";
export {
  disconnectShopBackupDestination,
  getShopBackupDestination,
  recordShopBackupDestination,
  type SaveBackupDestinationRefusal,
} from "./destination-store";
export {
  backupPeriodKey,
  backupRunDate,
  parsePlatformBackupCensusKey,
  platformBackupCensusKey,
  platformBackupObjectKey,
} from "./period";
export {
  claimPlatformBackupShop,
  finishPlatformBackupShop,
  listShopsForPlatformBackup,
  platformBackupConfigFromEnvironment,
  runPlatformBackup,
  storePlatformBackupCensus,
} from "./platform-backup";
export { runShopBackup } from "./run-backup";

export { BACKUP_SETTINGS_GATE, getBackupSettingsPage } from "./settings-page.store";
