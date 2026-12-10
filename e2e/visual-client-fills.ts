export function clientFillsSettled(): boolean {
  const fillPending = document.querySelector(
    '[data-section-preview]:not([data-preview-ready]), [data-offline-copy="pending"]',
  );
  const rosterCheckStillRunningOnline =
    navigator.onLine && document.querySelector('[data-roster-freshness="unconfirmed"]');
  return !fillPending && !rosterCheckStillRunningOnline;
}
