import { readFileSync } from "node:fs";
import { importsHarness } from "./projects";

export function testFileImportsHarness(testPath: string | undefined): boolean {
  if (!testPath) return false;
  try {
    return importsHarness(readFileSync(testPath, "utf8"));
  } catch {
    return false;
  }
}
