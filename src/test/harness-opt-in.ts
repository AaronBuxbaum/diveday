import { readFileSync } from "node:fs";
import { importsFakeSession, importsHarness } from "./projects";

function testFileSource(testPath: string | undefined): string {
  if (!testPath) return "";
  try {
    return readFileSync(testPath, "utf8");
  } catch {
    return "";
  }
}

export function testFileImportsHarness(testPath: string | undefined): boolean {
  return importsHarness(testFileSource(testPath));
}

export function testFileImportsFakeSession(testPath: string | undefined): boolean {
  return importsFakeSession(testFileSource(testPath));
}
