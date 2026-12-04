#!/usr/bin/env node
/**
 * Builds DiveDay Deck for the iOS Simulator with signing off, which needs no
 * Apple account. The app lands at build/Build/Products/Debug-iphonesimulator/App.app.
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DECK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

execFileSync(
  "xcodebuild",
  [
    "-project",
    "ios/App/App.xcodeproj",
    "-scheme",
    "App",
    "-configuration",
    "Debug",
    "-sdk",
    "iphonesimulator",
    "-destination",
    "generic/platform=iOS Simulator",
    "-derivedDataPath",
    "build",
    "CODE_SIGNING_ALLOWED=NO",
    "build",
  ],
  { cwd: DECK, stdio: "inherit", timeout: 30 * 60_000 },
);
console.log(
  `build-simulator: ${path.join(DECK, "build/Build/Products/Debug-iphonesimulator/App.app")}`,
);
