export function clientFillsSettled(): boolean {
  const fillPending = document.querySelector(
    '[data-section-preview]:not([data-preview-ready]), [data-offline-copy="pending"]',
  );
  const rosterCheckStillRunningOnline =
    navigator.onLine &&
    document.querySelector(
      '[data-roster-freshness="unconfirmed"], [data-roster-freshness="checking"]',
    );
  const tapStillWaiting = [
    ...document.querySelectorAll("[data-tap-waiting], [data-deck-held]"),
  ].some((button) => button.checkVisibility());
  return !fillPending && !rosterCheckStillRunningOnline && !tapStillWaiting;
}
