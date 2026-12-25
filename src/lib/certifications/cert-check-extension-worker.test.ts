// source-read-ok: runs the extension's service worker itself: classic scripts with no exports, so they are read and evaluated in one global scope, as `importScripts` does.
import { describe, expect, it } from "vitest";
import { ELEARNING_AGENCIES } from "@/lib/training/elearning-check";
import { callable } from "@/test/callable";
import { record } from "@/test/narrow";
import { AGENCY_CHECKS } from "./agency-check";
import {
  dryRunPassed,
  HELLO_REQUEST_TYPE,
  parseExtensionDryRun,
  parseExtensionHello,
} from "./cert-check-extension";

const manifest = (await import("../../../extension/manifest.json")).default;

/**
 * The service worker's answers that open no agency page: which copy it is
 * and where Chrome lets it go, whether a PADI tab is signed in, and the
 * sample-page dry runs, each on a stand-in Chrome.
 */
describe("the extension's service worker, asked about itself", () => {
  it("answers hello with its version and the agencies it checks", async () => {
    const { readFileSync } = await import("node:fs");
    const vm = await import("node:vm");
    const source = (file: string) =>
      readFileSync(new URL(`../../../extension/${file}`, import.meta.url), "utf8");
    let listener:
      | ((message: unknown, sender: unknown, reply: (r: unknown) => void) => unknown)
      | null = null;
    const worker: Record<string, unknown> = {
      chrome: {
        runtime: {
          id: "test",
          onMessage: { addListener: (fn: typeof listener) => (listener = fn) },
          getURL: (path: string) => `chrome-extension://test/${path}`,
        },
        tabs: { onRemoved: { addListener: () => {} } },
        // A browser that keeps the extension off NAUI's site.
        permissions: {
          contains: async ({ origins }: { origins: string[] }) =>
            !origins.includes("https://www.naui.org/*"),
        },
      },
      URL,
      importScripts: (...files: string[]) => {
        for (const file of files) vm.runInContext(source(file), worker, { filename: file });
      },
    };
    vm.createContext(worker);
    vm.runInContext(source("background.js"), worker, { filename: "background.js" });
    const answers: unknown[] = [];
    const ask = (url: string) =>
      listener?.(
        { type: HELLO_REQUEST_TYPE },
        { id: "test", tab: { id: 1 }, frameId: 0, url },
        (answer) => answers.push(answer),
      );
    ask("https://www.dive.day/shop/blue-mantis/settings");
    // Not from a page outside DiveDay's staff pages.
    ask("https://example.com/shop/x");
    // Nor from the apex, a lookalike host, or a public path on the real one.
    ask("https://dive.day/shop/x");
    ask("https://www.dive.day.evil.example/shop/x");
    ask("https://www.dive.day/s/blue-mantis");
    await new Promise((resolve) => setImmediate(resolve));
    expect(answers).toEqual([
      {
        ok: true,
        version: manifest.version,
        agencies: Object.keys(AGENCY_CHECKS),
        elearning: [...ELEARNING_AGENCIES],
        blocked: ["naui"],
      },
    ]);
    expect(parseExtensionHello(record(answers[0]))?.blocked).toEqual(["naui"]);
  });

  it("refuses a hello that leaves out any of the three lists, but a missing blocked list is empty", () => {
    const ok = { ok: true, version: "1.0.0", agencies: ["padi"], elearning: ["padi"] };
    expect(parseExtensionHello(ok)?.blocked).toEqual([]);
    expect(parseExtensionHello({ ...ok, agencies: "padi" })).toBeNull();
    expect(parseExtensionHello({ ...ok, elearning: undefined })).toBeNull();
    expect(parseExtensionHello({ ...ok, blocked: ["NOT AN AGENCY"] })).toBeNull();
  });

  it("says whether a PADI Pros' Site tab is signed in, opening nothing and typing nothing", async () => {
    const { readFileSync } = await import("node:fs");
    const vm = await import("node:vm");
    const source = (file: string) =>
      readFileSync(new URL(`../../../extension/${file}`, import.meta.url), "utf8");
    let tabs: { id: number; url?: string }[] = [];
    let asks = true;
    let allowed = true;
    const ran: string[] = [];
    const worker: Record<string, unknown> = {
      chrome: {
        runtime: { id: "test", onMessage: { addListener: () => {} } },
        permissions: {
          contains: async ({ origins }: { origins: string[] }) => {
            expect(origins).toEqual(["https://pro.padi.com/*", "https://pros.padi.com/*"]);
            return allowed;
          },
        },
        tabs: {
          query: async ({ url }: { url: string[] }) => {
            expect(url).toEqual(["https://pro.padi.com/*", "https://pros.padi.com/*"]);
            return tabs;
          },
          create: async () => {
            throw new Error("opened a tab");
          },
          onRemoved: { addListener: () => {} },
        },
        scripting: {
          executeScript: async ({ func }: { func: { name: string } }) => {
            ran.push(func.name);
            return [{ result: asks }];
          },
        },
      },
      URL,
      importScripts: (...files: string[]) => {
        for (const file of files) vm.runInContext(source(file), worker, { filename: file });
      },
    };
    vm.createContext(worker);
    vm.runInContext(source("background.js"), worker, { filename: "background.js" });
    const padiSession = callable(worker.padiSession);
    expect(await padiSession()).toEqual({ ok: true, padi: "no_tab" });
    tabs = [{ id: 1, url: "https://pros.padi.com/sign-in?return=%2F" }];
    expect(await padiSession()).toEqual({ ok: true, padi: "signed_out" });
    expect(ran).toEqual([]);
    tabs = [{ id: 2, url: "https://pro.padi.com/me/dashboard" }];
    expect(await padiSession()).toEqual({ ok: true, padi: "signed_out" });
    asks = false;
    expect(await padiSession()).toEqual({ ok: true, padi: "signed_in" });
    expect(new Set(ran)).toEqual(new Set(["pageAsksToSignIn"]));
    // Domain review R7 (adversarial) 5: a browser that withheld PADI's hosts says so.
    allowed = false;
    expect(await padiSession()).toEqual({ ok: true, padi: "no_access" });
  });

  /** Domain review R7 (adversarial) 5: a dry run fails where the agency's own site is withheld. */
  it("says with each dry run whether this browser lets the extension on that agency's site", async () => {
    const { readFileSync } = await import("node:fs");
    const vm = await import("node:vm");
    const source = (file: string) =>
      readFileSync(new URL(`../../../extension/${file}`, import.meta.url), "utf8");
    const withheld = new Set(["https://www.naui.org/*"]);
    const asked: string[][] = [];
    const worker: Record<string, unknown> = {
      chrome: {
        runtime: {
          id: "test",
          onMessage: { addListener: () => {} },
          getURL: (path: string) => `chrome-extension://test/${path}`,
        },
        permissions: {
          contains: async ({ origins }: { origins: string[] }) => {
            asked.push(origins);
            return origins.every((origin) => !withheld.has(origin));
          },
        },
        tabs: {
          create: async () => {
            // The sample page answers at once, as a filled form would.
            callable(worker.answerDryRun)(
              7,
              callable(worker.dryRunResult)({
                filled: true,
                typed: true,
                submitted: true,
                missing: [],
              }),
            );
            return { id: 7 };
          },
          remove: async () => {},
          onRemoved: { addListener: () => {} },
        },
      },
      URL,
      setTimeout: () => 0,
      clearTimeout: () => {},
      importScripts: (...files: string[]) => {
        for (const file of files) vm.runInContext(source(file), worker, { filename: file });
      },
    };
    vm.createContext(worker);
    vm.runInContext(source("background.js"), worker, { filename: "background.js" });
    const dryRun = async (agency: string) => record(await callable(worker.dryRun)(agency));
    expect(await dryRun("ssi")).toMatchObject({ ok: true, filled: true, hostAccess: true });
    expect(await dryRun("naui")).toMatchObject({ ok: true, filled: true, hostAccess: false });
    expect(asked).toEqual([["https://my.divessi.com/*"], ["https://www.naui.org/*"]]);
    expect(dryRunPassed(await parseExtensionDryRun(await dryRun("naui")))).toBe(false);
    expect(dryRunPassed(await parseExtensionDryRun(await dryRun("ssi")))).toBe(true);
  });
});
