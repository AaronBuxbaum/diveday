import { beforeEach, expect, vi } from "vitest";
import { __resetForTests as forgetAllFormDrafts } from "@/components/form-draft-memory";
import type { Environment } from "../lib/platform/env";
import { DB_TEST_TIMEOUT_MS, needsDatabaseTimeout } from "./db-timeout";
import {
  testFileImportsClientNavigation,
  testFileImportsFakeAnalytics,
  testFileImportsFakeI18nRequest,
  testFileImportsFakeNextServer,
  testFileImportsFakeRateLimit,
  testFileImportsFakeRequestIp,
  testFileImportsFakeSentry,
  testFileImportsFakeSession,
  testFileImportsFakeSignIn,
  testFileImportsHarness,
} from "./harness-opt-in";

if (typeof window !== "undefined") {
  await import("@testing-library/jest-dom/vitest");
  // jsdom has no layout, so it ships no `scrollIntoView` at all — calling it
  // is a TypeError, not a no-op. Any component that moves the cursor to a
  // refusal (`FieldErrorFocus`, `SiteFormShell`) would therefore throw inside
  // an effect and unmount itself, and the test would report the *absence of
  // the whole form* rather than the missing DOM API. A no-op stub keeps that
  // failure mode from ever being diagnosed twice.
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = function scrollIntoView() {};
  }
  const acceptPointerJsdomNeverSawGoDown = () => {};
  Element.prototype.setPointerCapture = acceptPointerJsdomNeverSawGoDown;
  Element.prototype.releasePointerCapture = acceptPointerJsdomNeverSawGoDown;
  // The `ui` project runs in `vmForks` (vitest.config.ts): each file gets a
  // fresh VM context holding jsdom, and a VM context starts without the
  // globals Node adds to its own — the WHATWG streams, `CryptoKey`,
  // `BroadcastChannel`, a `crypto` with `subtle`. Under plain forks jsdom was laid over Node's global,
  // so they were simply there, and react-dom/server (a streamed render), msw
  // and the offline store's encryption all reach for them. Copy each one in
  // from Node's own global (`runInThisContext` evaluates in the main context,
  // not this one), only where the context has none, so the two pools see the
  // same world and jsdom's own classes win wherever it has them.
  const { runInThisContext } = await import("node:vm");
  const outer: object = runInThisContext("globalThis");
  if (outer !== globalThis) {
    for (const name of Object.getOwnPropertyNames(outer)) {
      if (/^[A-Z]/.test(name) && !(name in globalThis)) {
        Reflect.set(globalThis, name, Reflect.get(outer, name));
      }
    }
    // jsdom's `crypto` has `getRandomValues` and no `subtle`; under forks the
    // test saw Node's, which has both.
    if (!globalThis.crypto?.subtle) {
      Object.defineProperty(globalThis, "crypto", {
        value: Reflect.get(outer, "crypto"),
        configurable: true,
      });
    }
  }
}

// Pin TZ=UTC so PGlite and date operations resolve consistently regardless of host machine timezone.
Object.assign(process.env, { TZ: "UTC" } satisfies Environment);

// A db-backed file gets a ceiling sized for a PGlite hydration rather than
// for pure logic; the reasoning is in `./db-timeout.ts`. This file runs once
// per test file, which is what makes a per-file answer possible at all.
if (needsDatabaseTimeout(expect.getState().testPath)) {
  vi.setConfig({ testTimeout: DB_TEST_TIMEOUT_MS, hookTimeout: DB_TEST_TIMEOUT_MS });
}

if (testFileImportsHarness(expect.getState().testPath)) await import("./harness");
if (testFileImportsFakeSession(expect.getState().testPath)) await import("./fake-session");
if (testFileImportsFakeSignIn(expect.getState().testPath)) await import("./fake-sign-in");
if (testFileImportsFakeRateLimit(expect.getState().testPath)) await import("./fake-rate-limit");
if (testFileImportsFakeRequestIp(expect.getState().testPath)) await import("./fake-request-ip");
if (testFileImportsFakeAnalytics(expect.getState().testPath)) await import("./fake-analytics");
if (testFileImportsFakeI18nRequest(expect.getState().testPath)) await import("./fake-i18n-request");
if (testFileImportsFakeNextServer(expect.getState().testPath)) await import("./fake-next-server");
if (testFileImportsFakeSentry(expect.getState().testPath)) await import("./fake-sentry");

// FormDraft remembers typed input for the life of a document; a test is a new document.
beforeEach(() => {
  forgetAllFormDrafts();
});

if (testFileImportsClientNavigation(expect.getState().testPath))
  await import("./client-navigation");
