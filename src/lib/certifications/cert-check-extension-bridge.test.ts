// source-read-ok: runs `extension/bridge.js` itself: a classic script with no exports, so it is read and evaluated in a stand-in page, as Chrome loads it.
import { describe, expect, it } from "vitest";
import {
  CHECK_REQUEST_TYPE,
  CHECK_RESULT_TYPE,
  EXTENSION_MARKER_ATTRIBUTE,
  EXTENSION_MESSAGE_SOURCE,
  MANUAL_RETURNED_TYPE,
  PAGE_MESSAGE_SOURCE,
  SSI_MANUAL_REQUEST_TYPE,
} from "./cert-check-extension";

const manifest = (await import("../../../extension/manifest.json")).default;

/** The content script on DiveDay's own pages (`extension/bridge.js`). */
describe("the extension's bridge", () => {
  /** extension-certs-04: a page left open across an extension update hears so at once. */
  it("answers at once, and takes its marker off, when Chrome has updated or removed the extension", async () => {
    const { readFileSync } = await import("node:fs");
    const vm = await import("node:vm");
    const source = (file: string) =>
      readFileSync(new URL(`../../../extension/${file}`, import.meta.url), "utf8");
    const attributes = new Map<string, string>();
    const posted: Record<string, unknown>[] = [];
    let onMessage: ((event: unknown) => void) | undefined;
    const window: Record<string, unknown> = {
      location: { origin: "https://www.dive.day" },
      addEventListener: (type: string, listener: (event: unknown) => void) => {
        if (type === "message") onMessage = listener;
      },
      dispatchEvent: () => true,
      postMessage: (message: Record<string, unknown>) => posted.push(message),
    };
    // An orphaned content script: its runtime has no id, and sending throws.
    const runtime = {
      id: undefined,
      sendMessage: () => {
        throw new Error("Extension context invalidated.");
      },
    };
    const bridge: Record<string, unknown> = {
      window,
      chrome: { runtime },
      Event: class {},
      document: {
        documentElement: {
          setAttribute: (name: string, value: string) => attributes.set(name, value),
          removeAttribute: (name: string) => attributes.delete(name),
        },
      },
    };
    vm.createContext(bridge);
    vm.runInContext(source("protocol.js"), bridge, { filename: "protocol.js" });
    vm.runInContext(source("bridge.js"), bridge, { filename: "bridge.js" });
    expect(attributes.get(EXTENSION_MARKER_ATTRIBUTE)).toBe(manifest.version);
    onMessage?.({
      source: window,
      origin: "https://www.dive.day",
      data: { source: PAGE_MESSAGE_SOURCE, type: CHECK_REQUEST_TYPE, requestId: "r1", query: {} },
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(posted).toEqual([
      {
        source: EXTENSION_MESSAGE_SOURCE,
        type: CHECK_RESULT_TYPE,
        requestId: "r1",
        ok: false,
        reason: "extension_reloaded",
      },
    ]);
    expect(attributes.has(EXTENSION_MARKER_ATTRIBUTE)).toBe(false);
  });

  /** The SSI tab's request goes with it, and its closing comes back to the page. */
  it("sends an SSI request's id with it, and tells the page when the staffer is back from SSI", async () => {
    const { readFileSync } = await import("node:fs");
    const vm = await import("node:vm");
    const source = (file: string) =>
      readFileSync(new URL(`../../../extension/${file}`, import.meta.url), "utf8");
    const posted: Record<string, unknown>[] = [];
    const sent: unknown[] = [];
    let onPageMessage: ((event: unknown) => void) | undefined;
    let onRuntimeMessage: ((message: unknown, sender: unknown) => void) | undefined;
    const window: Record<string, unknown> = {
      location: { origin: "https://www.dive.day" },
      addEventListener: (type: string, listener: (event: unknown) => void) => {
        if (type === "message") onPageMessage = listener;
      },
      dispatchEvent: () => true,
      postMessage: (message: Record<string, unknown>) => posted.push(message),
    };
    const runtime = {
      id: "ext",
      sendMessage: async (message: unknown) => {
        sent.push(message);
        return { ok: false, reason: "manual_opened" };
      },
      onMessage: {
        addListener: (listener: typeof onRuntimeMessage) => {
          onRuntimeMessage = listener;
        },
      },
    };
    const bridge: Record<string, unknown> = {
      window,
      chrome: { runtime },
      Event: class {},
      document: { documentElement: { setAttribute: () => {}, removeAttribute: () => {} } },
    };
    vm.createContext(bridge);
    vm.runInContext(source("protocol.js"), bridge, { filename: "protocol.js" });
    vm.runInContext(source("bridge.js"), bridge, { filename: "bridge.js" });
    onPageMessage?.({
      source: window,
      origin: "https://www.dive.day",
      data: {
        source: PAGE_MESSAGE_SOURCE,
        type: SSI_MANUAL_REQUEST_TYPE,
        requestId: "r7",
        query: { agency: "ssi" },
      },
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(sent).toEqual([
      { type: SSI_MANUAL_REQUEST_TYPE, query: { agency: "ssi" }, requestId: "r7" },
    ]);
    posted.length = 0;
    // Another extension cannot speak for this one.
    onRuntimeMessage?.({ type: MANUAL_RETURNED_TYPE, requestId: "r7" }, { id: "someone-else" });
    expect(posted).toEqual([]);
    onRuntimeMessage?.({ type: MANUAL_RETURNED_TYPE, requestId: "r7" }, { id: "ext" });
    expect(posted).toEqual([
      { source: EXTENSION_MESSAGE_SOURCE, type: MANUAL_RETURNED_TYPE, requestId: "r7" },
    ]);
  });
});
