// The device's encrypted offline manifests: storage seals and opens each copy, the queue holds
// taps until sync replays them, review settles a roll call the crew must confirm, and shell
// talks to the service worker that serves the offline page.
export {
  type OfflineManifestChangeListener,
  type OfflineManifestChangeReason,
  type OfflineManifestChangeSource,
  subscribeOfflineManifestChanges,
} from "./changes";
export {
  appendOfflineArrival,
  appendOfflineChecklistCheck,
  appendOfflineRollCall,
  SYNC_TIMEOUT_MS,
  syncOfflineManifest,
} from "./queue";
export {
  completeOfflineRollCallConfirmation,
  discardOfflineRollCallReview,
  prepareOfflineRollCallConfirmation,
  releaseOfflineRollCallConfirmation,
  selectOfflineRollCallDay,
} from "./review";
export { getActiveOfflineShellVersion, primeOfflineManifestShell } from "./shell";
export {
  acknowledgeDiscardedOfflineRecords,
  beginOfflineTenantVerificationRound,
  type DiscardedOfflineRecord,
  listOfflineManifests,
  loadOfflineManifest,
  OFFLINE_ERASED_NAME,
  OFFLINE_MANIFEST_PENDING_GRACE_MS,
  OfflineManifestError,
  type OfflineManifestErrorCode,
  type OfflineSyncResult,
  purgeOfflineManifestsExceptShop,
  readDiscardedOfflineRecords,
  saveOfflineManifest,
  saveOfflineMedicalAlerts,
  wipeOfflineMedicalAlerts,
} from "./storage";
export { type OfflineStoragePersistence, offlineStoragePersistence } from "./storage-persistence";
