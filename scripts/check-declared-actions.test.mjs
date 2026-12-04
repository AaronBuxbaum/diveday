import { describe, expect, it } from "vitest";

import { countHandWrittenActions, isServerActionFile } from "./check-declared-actions.mjs";

describe("countHandWrittenActions", () => {
  it("counts each hand-written exported action in a server-action file", () => {
    const source = `"use server";\n\nexport async function a(formData: FormData) {}\nexport const b = async () => {};\nasync function helper() {}\n`;
    expect(countHandWrittenActions(source)).toBe(2);
  });

  it("counts no declared action", () => {
    const source = `"use server";\n\nexport const save = defineAction({ gate: "staff", run });\n`;
    expect(countHandWrittenActions(source)).toBe(0);
  });

  it("leaves a module that is not a server-action file alone", () => {
    expect(countHandWrittenActions("export async function load() {}\n")).toBe(0);
  });
});

describe("isServerActionFile", () => {
  it("reads the directive past leading comments", () => {
    expect(isServerActionFile(`// why\n/* more */\n'use server';\n`)).toBe(true);
    expect(isServerActionFile(`import x from "y";\n"use server";\n`)).toBe(false);
  });
});
