// The deck the live manifest and the offline viewer share: the roll-call flow, the tap that queues
// on this phone when there is no signal, and the panel that keeps a trip's copy on this device.
export {
  DeckFlow,
  type DeckPerson,
  DeckPersonChip,
  useDeckMutation,
} from "./DeckFlow";
export { deckCopy } from "./deck-copy";
export { freshnessInkClass, OfflineFreshnessPill } from "./OfflineFreshnessPill";
export { OfflineManifestManager, type OfflineManifestManagerCopy } from "./OfflineManifestManager";
export {
  type OfflineStatement,
  offlineRollCallInput,
  queueRollCallOnPhone,
} from "./queue-roll-call";
