import type { Page } from "@playwright/test";

/**
 * A stand-in for the DiveDay extension at the page's one seam
 * (`src/lib/certifications/cert-check-extension.ts`): the version marker on `<html>`, its
 * ready event, and the answer to hello, which the page asks before every
 * check. Each spec answers the check itself with the page text it needs.
 */
function standIn(version: string) {
  const announce = () => {
    document.documentElement.setAttribute("data-diveday-cert-check", version);
    window.dispatchEvent(new Event("diveday-cert-check-ready"));
  };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", announce);
  } else {
    announce();
  }
  window.addEventListener("message", (event) => {
    const data = event.data;
    if (data?.source !== "diveday-page" || data.type !== "hello") return;
    window.postMessage(
      {
        source: "diveday-cert-check",
        type: "agency-check-result",
        requestId: data.requestId,
        ok: true,
        version,
        agencies: ["padi", "ssi", "gue"],
        elearning: ["padi"],
        blocked: [],
      },
      window.location.origin,
    );
  });
}

/** The stand-in on every page this one loads from now on. */
export async function installExtensionStandIn(page: Page, version = "1.10.0") {
  await page.addInitScript(standIn, version);
}

/** The stand-in on the page already open. */
export async function installExtensionStandInNow(page: Page, version = "1.10.0") {
  await page.evaluate(standIn, version);
}
