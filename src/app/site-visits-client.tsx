"use client";

import { usePathname } from "next/navigation";
import { useRef } from "react";
import { usePathVisit } from "@/components/use-path-visit";
import { useWindowEvent } from "@/components/use-window-event";
import { looksAutomated } from "@/features/platform/automated-browser";
import { redactCapabilityUrl } from "@/lib/platform/capability-urls";
import { CALL_URL } from "@/lib/reports/funnel";

function hostOf(address: string): string | null {
  return URL.canParse(address) ? new URL(address).hostname : null;
}

function arrivalOf(page: Document) {
  const query = new URL(page.URL).searchParams;
  return {
    referrerHost: hostOf(page.referrer),
    utmSource: query.get("utm_source"),
    utmCampaign: query.get("utm_campaign"),
  };
}

function send(visit: { kind: "view" | "call" | "email"; path: string; arrival?: object }): void {
  if (looksAutomated(navigator) || typeof navigator.sendBeacon !== "function") return;
  const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
  const body = JSON.stringify({
    ...visit,
    path: redactCapabilityUrl(visit.path),
    timeZone,
  });
  navigator.sendBeacon("/api/visits", new Blob([body], { type: "application/json" }));
}

function contactDoor(event: Event): "call" | "email" | null {
  const link = event.target instanceof Element ? event.target.closest("a") : null;
  if (link?.href.startsWith(CALL_URL)) return "call";
  return link?.href.startsWith("mailto:") && link.href.includes("@dive.day") ? "email" : null;
}

/** Counts each page a person opens, and the two ways of reaching DiveDay that leave the site. */
export function SiteVisits() {
  const arrived = useRef(false);

  usePathVisit(usePathname(), (path) => {
    const arrival = arrived.current ? undefined : arrivalOf(document);
    arrived.current = true;
    send({ kind: "view", path, arrival });
  });

  useWindowEvent("click", (event) => {
    const kind = contactDoor(event);
    if (kind) send({ kind, path: window.location.pathname });
  });

  return null;
}
