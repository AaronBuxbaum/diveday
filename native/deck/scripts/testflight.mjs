#!/usr/bin/env node
/**
 * Archives DiveDay Deck and uploads it to TestFlight, signed with the Apple
 * account Xcode is signed into. See README.md for the one-time setup.
 *
 *   APPLE_TEAM_ID=ABCDE12345 pnpm --dir native/deck testflight
 */
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DECK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const team = process.env.APPLE_TEAM_ID;
if (!team || !/^[A-Z0-9]{10}$/.test(team)) {
  console.error(
    "testflight: set APPLE_TEAM_ID to your 10-character Team ID (developer.apple.com/account, Membership details).",
  );
  process.exit(1);
}

function run(command, args) {
  console.log(`$ ${command} ${args.join(" ")}`);
  execFileSync(command, args, { cwd: DECK, stdio: "inherit", timeout: 45 * 60_000 });
}

// The build number only has to rise; minutes since 2026 fit and never repeat.
const build = String(Math.floor((Date.now() - Date.UTC(2026, 0, 1)) / 60_000));
const archive = path.join(DECK, "build/Deck.xcarchive");
const exportOptions = path.join(DECK, "build/ExportOptions.plist");

run("node", ["scripts/ios-project.mjs"]);
run("xcodebuild", [
  "-project",
  "ios/App/App.xcodeproj",
  "-scheme",
  "App",
  "-configuration",
  "Release",
  "-destination",
  "generic/platform=iOS",
  "-archivePath",
  archive,
  "-allowProvisioningUpdates",
  `DEVELOPMENT_TEAM=${team}`,
  "CODE_SIGN_STYLE=Automatic",
  `CURRENT_PROJECT_VERSION=${build}`,
  "archive",
]);
writeFileSync(
  exportOptions,
  `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>upload</string>
  <key>teamID</key><string>${team}</string>
  <key>signingStyle</key><string>automatic</string>
</dict>
</plist>
`,
);
run("xcodebuild", [
  "-exportArchive",
  "-archivePath",
  archive,
  "-exportOptionsPlist",
  exportOptions,
  "-exportPath",
  path.join(DECK, "build/export"),
  "-allowProvisioningUpdates",
]);
console.log(
  `testflight: build ${build} uploaded. It shows in App Store Connect > TestFlight in about 15 minutes.`,
);
