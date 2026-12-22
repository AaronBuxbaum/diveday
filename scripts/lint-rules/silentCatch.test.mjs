import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const FILE = "src/app/shop/[shopSlug]/x-actions.ts";
const lint = (body, file = FILE, head = '"use server";\n\n') =>
  refusals({ [file]: `${head}${body}\n` }, "silentCatch");

describe("silentCatch", () => {
  it.each([
    ["a bare catch", "async function a() { try { await b(); } catch { return null; } }"],
    [
      "a bound error nobody reads",
      "async function a() { try { await b(); } catch (e) { c = 1; } }",
    ],
    [
      "an empty catch before finally",
      "async function a() { try { b(); } catch {} finally { c(); } }",
    ],
    ["console alone", "async function a() { try { b(); } catch (e) { console.error(e); } }"],
    ["an arrow handler", "const a = () => b().catch(() => null);"],
    ["a function handler", "const a = () => b().catch(function () { return null; });"],
    ["a named handler", "const a = () => b().catch(noop);"],
    ["a second then handler", "const a = () => b().then(c, () => null);"],
  ])("refuses %s", (_name, body) => {
    expect(lint(body)).toEqual([`${FILE}:3`]);
  });

  it.each([
    [
      "a catch that records",
      'async function a() { try { b(); } catch (e) { await recordActionFailure("a", e); } }',
    ],
    ["a catch that logs", 'async function a() { try { b(); } catch (e) { log("a.b", "error"); } }'],
    [
      "a catch that throws the rest",
      "function a() { try { b(); } catch (e) { if (c) d(); throw e; } }",
    ],
    [
      "a handler that throws the rest",
      "const a = () => b().catch((e) => { if (c) return 1; throw e; });",
    ],
    ["the lock-wait answer", "const a = () => b().catch(busyOnLockWait);"],
    ["a zod fallback", 'const a = z.string().catch("");'],
    ["a try with only a finally", "function a() { try { b(); } finally { c(); } }"],
    ["recovered", 'const a = () => recovered("a", null, () => b());'],
    ["a one-handler then", "const a = () => b().then(() => null);"],
  ])("passes %s", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("reads past a header comment, and leaves tests and other modules alone", () => {
    const body = "const a = () => b().catch(() => null);";
    expect(lint(body, FILE, '// Why.\n"use server";\n')).toEqual([`${FILE}:3`]);
    expect(lint(body, FILE.replace(".ts", ".test.ts"))).toEqual([]);
    expect(lint(body, "src/lib/x/y.ts", "")).toEqual([]);
  });
});
