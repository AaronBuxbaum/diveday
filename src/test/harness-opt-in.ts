import { readFileSync } from "node:fs";
import {
  importsClientNavigation,
  importsFakeAnalytics,
  importsFakeI18nRequest,
  importsFakeNextServer,
  importsFakeRateLimit,
  importsFakeRequestIp,
  importsFakeSentry,
  importsFakeSession,
  importsFakeSignIn,
  importsHarness,
} from "./projects";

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

export function testFileImportsClientNavigation(testPath: string | undefined): boolean {
  return importsClientNavigation(testFileSource(testPath));
}

export function testFileImportsFakeSignIn(testPath: string | undefined): boolean {
  return importsFakeSignIn(testFileSource(testPath));
}

export function testFileImportsFakeRateLimit(testPath: string | undefined): boolean {
  return importsFakeRateLimit(testFileSource(testPath));
}

export function testFileImportsFakeRequestIp(testPath: string | undefined): boolean {
  return importsFakeRequestIp(testFileSource(testPath));
}

export function testFileImportsFakeAnalytics(testPath: string | undefined): boolean {
  return importsFakeAnalytics(testFileSource(testPath));
}

export function testFileImportsFakeI18nRequest(testPath: string | undefined): boolean {
  return importsFakeI18nRequest(testFileSource(testPath));
}

export function testFileImportsFakeNextServer(testPath: string | undefined): boolean {
  return importsFakeNextServer(testFileSource(testPath));
}

export function testFileImportsFakeSentry(testPath: string | undefined): boolean {
  return importsFakeSentry(testFileSource(testPath));
}
