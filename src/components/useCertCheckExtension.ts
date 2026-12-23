"use client";

import { useMemo, useSyncExternalStore } from "react";
import type { AgencyCheckQuery } from "@/lib/certifications/agency-check";
import {
  CHECK_REQUEST_TYPE,
  CHECK_RESULT_TYPE,
  CHECK_TIMEOUT_MS,
  DRY_RUN_REQUEST_TYPE,
  ELEARNING_REQUEST_TYPE,
  EXTENSION_MARKER_ATTRIBUTE,
  EXTENSION_MESSAGE_SOURCE,
  EXTENSION_READY_EVENT,
  type ExtensionCheckReply,
  type ExtensionDryRun,
  type ExtensionFailureReason,
  type ExtensionHello,
  type ExtensionPresence,
  extensionFailure,
  extensionPresence,
  extensionVersion,
  HELLO_REQUEST_TYPE,
  MANUAL_RETURNED_TYPE,
  MIN_EXTENSION_VERSION,
  PADI_SESSION_REQUEST_TYPE,
  PAGE_MESSAGE_SOURCE,
  type PadiSession,
  PROCESSING_REQUEST_TYPE,
  type ProcessingQuery,
  parseExtensionDryRun,
  parseExtensionHello,
  parsePadiSession,
  SSI_MANUAL_REQUEST_TYPE,
  versionAtLeast,
} from "@/lib/certifications/cert-check-extension";
import { isRecord } from "@/lib/platform/unknown-value";
import type { ElearningQuery } from "@/lib/training/elearning-check";

function subscribe(onChange: () => void): () => void {
  window.addEventListener(EXTENSION_READY_EVENT, onChange);
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributeFilter: [EXTENSION_MARKER_ATTRIBUTE] });
  return () => {
    window.removeEventListener(EXTENSION_READY_EVENT, onChange);
    observer.disconnect();
  };
}

/**
 * Whether this browser has the DiveDay extension, and which copy: absent, or
 * a version older than `MIN_EXTENSION_VERSION`, or current. Absent on the
 * server and on the first client render, so the agency's plain link is what
 * paints first.
 */
export function useCertCheckExtensionPresence(): ExtensionPresence {
  const version = useSyncExternalStore(subscribe, extensionVersion, () => null);
  return useMemo(() => extensionPresence(version), [version]);
}

/**
 * Whether a check can be handed to the extension here: it is in this browser
 * and current. An older copy is treated as absent, so the agency's plain link
 * is what the staffer gets until it is updated.
 */
export function useCertCheckExtension(): boolean {
  return useCertCheckExtensionPresence().state === "current";
}

let nextRequest = 0;

/**
 * Ask the extension to look one diver's card up, and wait for the page it read.
 * SSI is opened for the staffer instead (`manual_opened`); `onReturn` runs
 * when they close SSI's tab and the extension brings this page back.
 */
export function requestAgencyPage(
  query: AgencyCheckQuery,
  onReturn?: () => void,
): Promise<ExtensionCheckReply> {
  if (query.agency === "ssi") {
    return requestPage(SSI_MANUAL_REQUEST_TYPE, { ...query, cardNumber: null }, onReturn);
  }
  return requestPage(CHECK_REQUEST_TYPE, query);
}

/** What to do when the staffer comes back from each agency tab this page opened, by request. */
const manualReturns = new Map<string, () => void>();
let listeningForReturns = false;

function listenForReturns() {
  if (listeningForReturns) return;
  listeningForReturns = true;
  window.addEventListener("message", (event: MessageEvent) => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const data: unknown = event.data;
    if (!isRecord(data)) return;
    if (data.source !== EXTENSION_MESSAGE_SOURCE || data.type !== MANUAL_RETURNED_TYPE) return;
    if (typeof data.requestId !== "string") return;
    const onReturn = manualReturns.get(data.requestId);
    manualReturns.delete(data.requestId);
    onReturn?.();
  });
}

/**
 * Bring a card's next step into view once the staffer is back from SSI: its
 * Mark certified where this page draws one, else the check's own row.
 */
export function focusCardAfterSsi(certificationId: string) {
  const id = CSS.escape(certificationId);
  const place =
    document.querySelector<HTMLElement>(`[data-mark-certified="${id}"]`) ??
    document.querySelector<HTMLElement>(`[data-agency-check="${id}"]`);
  if (!place) return;
  place.scrollIntoView({ block: "center" });
  (place.querySelector<HTMLElement>("button, a[href]") ?? place).focus({ preventScroll: true });
}

export async function requestProcessing(
  query: ProcessingQuery,
  onReturn: () => void,
): Promise<ExtensionFailureReason> {
  const reply = await requestPage(PROCESSING_REQUEST_TYPE, query, onReturn);
  return reply.ok ? "fill_failed" : reply.reason;
}

/** Ask the extension to look one course student's eLearning up (H-20261008-padi-elearning-check). */
export function requestElearningPage(query: ElearningQuery): Promise<ExtensionCheckReply> {
  return requestPage(ELEARNING_REQUEST_TYPE, query);
}

async function requestPage(
  type: string,
  query: object,
  onReturn?: () => void,
): Promise<ExtensionCheckReply> {
  // A page outlives the copy it was loaded with: Chrome may have updated or
  // removed it since. Asking first turns a silent 45-second wait into the
  // reload advice at once.
  const hello = await requestExtensionHello();
  if (!hello || !versionAtLeast(hello.version, MIN_EXTENSION_VERSION)) {
    return { ok: false, reason: "extension_reloaded" };
  }
  const data = await requestExtension(type, query, CHECK_TIMEOUT_MS, (requestId) => {
    if (!onReturn) return;
    listenForReturns();
    manualReturns.set(requestId, onReturn);
  });
  if (!data) return { ok: false, reason: "timeout" };
  if (data.ok === true && typeof data.pageText === "string") {
    return { ok: true, pageText: data.pageText };
  }
  // A fixed code, never the page's words: "signed_out" is how a page behind
  // the shop's own sign-in says to sign in first. A page's shape comes only
  // if it parses as form words (`page-shape.ts`).
  return extensionFailure(data);
}

/** Ask which copy of the extension is here, or null when none answers in a moment. */
export async function requestExtensionHello(): Promise<ExtensionHello | null> {
  const data = await requestExtension(HELLO_REQUEST_TYPE, {}, 3_000);
  return data ? parseExtensionHello(data) : null;
}

/** the Card checks Details: fill one agency's sample page in the extension, sending nothing anywhere. */
export async function requestDryRun(agency: string): Promise<ExtensionDryRun> {
  const data = await requestExtension(DRY_RUN_REQUEST_TYPE, { agency }, 15_000);
  return data ? parseExtensionDryRun(data) : { ok: false, reason: "timeout" };
}

/** the Card checks Details: whether a PADI Pros' Site tab in this browser is signed in. */
export async function requestPadiSession(): Promise<PadiSession | null> {
  const data = await requestExtension(PADI_SESSION_REQUEST_TYPE, {}, 10_000);
  return data ? parsePadiSession(data) : null;
}

/**
 * One request to the extension and its answer, as the extension's own words
 * still to be read (each caller parses what it expects), or null when nothing
 * answered in time.
 */
function requestExtension(
  type: string,
  query: object,
  timeoutMs: number,
  onRequestId?: (requestId: string) => void,
): Promise<Record<string, unknown> | null> {
  nextRequest += 1;
  const requestId = `check-${nextRequest}-${Math.random().toString(36).slice(2)}`;
  onRequestId?.(requestId);
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => finish(null), timeoutMs);
    function finish(reply: Record<string, unknown> | null) {
      window.clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      resolve(reply);
    }
    function onMessage(event: MessageEvent) {
      if (event.source !== window || event.origin !== window.location.origin) return;
      const data: unknown = event.data;
      if (
        !isRecord(data) ||
        data.source !== EXTENSION_MESSAGE_SOURCE ||
        data.type !== CHECK_RESULT_TYPE ||
        data.requestId !== requestId
      ) {
        return;
      }
      finish(data);
    }
    window.addEventListener("message", onMessage);
    window.postMessage(
      { source: PAGE_MESSAGE_SOURCE, type, requestId, query },
      window.location.origin,
    );
  });
}
