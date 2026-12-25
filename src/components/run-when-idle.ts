/** Run once the browser has a quiet moment, or soon in a browser that cannot say when that is. */
export function runWhenIdle(run: () => void) {
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(run, { timeout: 4000 });
  } else {
    setTimeout(run, 1);
  }
}
