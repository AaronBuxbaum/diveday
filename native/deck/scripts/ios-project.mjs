#!/usr/bin/env node
/**
 * Generates and syncs the Xcode project for DiveDay Deck. `ios/` is not
 * committed: Capacitor's template plus the few settings below is the whole
 * project, so this script is its source and CI and a Mac produce the same one.
 *
 *   DECK_SERVER_URL=http://localhost:3000/ node scripts/ios-project.mjs
 *
 * DECK_SERVER_URL overrides the start URL in capacitor.config.json (the
 * production Deck); CI points it at the app it serves on the runner.
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DECK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO = path.resolve(DECK, "../..");
const IOS_APP = path.join(DECK, "ios/App/App");
const PLIST = path.join(IOS_APP, "Info.plist");

/** Hosts the webview may treat as the app's own, which is what lets a service worker run in it. */
const APP_BOUND_DOMAINS = ["www.dive.day", "dive.day", "localhost"];

function run(command, args, options = {}) {
  console.log(`$ ${command} ${args.join(" ")}`);
  execFileSync(command, args, { stdio: "inherit", cwd: DECK, ...options });
}

function plist(command) {
  execFileSync("/usr/libexec/PlistBuddy", ["-c", command, PLIST], { stdio: "pipe" });
}

/** PlistBuddy has no upsert: delete what may be there, then add. */
function setPlist(key, type, value) {
  try {
    plist(`Delete :${key}`);
  } catch {
    // Absent on a fresh template.
  }
  plist(value === undefined ? `Add :${key} ${type}` : `Add :${key} ${type} ${value}`);
}

if (process.platform !== "darwin") {
  console.error("ios-project: Xcode projects build on macOS only.");
  process.exit(1);
}

const config = JSON.parse(readFileSync(path.join(DECK, "capacitor.config.json"), "utf8"));
const serverUrl = process.env.DECK_SERVER_URL || config.server.url;
if (process.env.DECK_SERVER_URL) {
  writeFileSync(
    path.join(DECK, "capacitor.config.json"),
    `${JSON.stringify({ ...config, server: { ...config.server, url: serverUrl } }, null, 2)}\n`,
  );
}

if (!existsSync(path.join(DECK, "ios"))) {
  run("pnpm", ["exec", "cap", "add", "ios", "--packagemanager", "SPM"]);
}

setPlist("WKAppBoundDomains", "array");
APP_BOUND_DOMAINS.forEach((domain, index) => {
  plist(`Add :WKAppBoundDomains:${index} string ${domain}`);
});
setPlist("NSAppTransportSecurity", "dict");
plist("Add :NSAppTransportSecurity:NSAllowsLocalNetworking bool true");
setPlist("CFBundleDisplayName", "string", "Deck");
setPlist("UIRequiresFullScreen", "bool", "false");
setPlist("ITSAppUsesNonExemptEncryption", "bool", "false");

// The App Store icon must be 1024 square with no alpha: flatten the PWA icon through JPEG.
const icon = path.join(IOS_APP, "Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png");
const scratch = mkdtempSync(path.join(tmpdir(), "deck-icon-"));
const flat = path.join(scratch, "icon.jpg");
run("sips", ["-s", "format", "jpeg", path.join(REPO, "public/icon-512.png"), "--out", flat]);
run("sips", [
  "-z",
  "1024",
  "1024",
  "-s",
  "format",
  "png",
  flat,
  "--out",
  path.join(scratch, "icon.png"),
]);
copyFileSync(path.join(scratch, "icon.png"), icon);

run("pnpm", ["exec", "cap", "sync", "ios"]);

const offline = path.join(IOS_APP, "public/offline.html");
writeFileSync(offline, readFileSync(offline, "utf8").replace("__DECK_SERVER_URL__", serverUrl));
console.log(`ios-project: ready, starting at ${serverUrl}`);
