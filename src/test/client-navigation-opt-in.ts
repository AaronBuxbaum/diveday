import { readFileSync } from "node:fs";

const CLIENT_NAVIGATION_IMPORT = /\b(?:from|import)\s+["']@\/test\/client-navigation["']/;

export function importsClientNavigation(source: string): boolean {
  return CLIENT_NAVIGATION_IMPORT.test(source);
}

export function testFileImportsClientNavigation(testPath: string | undefined): boolean {
  if (!testPath) return false;
  try {
    return importsClientNavigation(readFileSync(testPath, "utf8"));
  } catch {
    return false;
  }
}
