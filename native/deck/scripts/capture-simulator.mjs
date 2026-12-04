#!/usr/bin/env node
/**
 * Photographs DiveDay Deck in an iPhone and an iPad simulator, with signal and
 * without. It answers the question ADR 20260804-ios-native-shell leaves open:
 * does the offline Deck survive inside WKWebView?
 *
 * It serves the repository's app with `pnpm dev`, opens the live demo in the
 * shell (one tap, found through idb's accessibility tree), lets Today save the
 * day's boats to the phone, then stops the server and reopens the Deck.
 * macOS only; needs the built App.app (build-simulator.mjs) and `idb`.
 *
 * Screens land in native/deck/screenshots/ with a summary.md beside them.
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const DECK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO = path.resolve(DECK, "../..");
const APP = path.join(DECK, "build/Build/Products/Debug-iphonesimulator/App.app");
const BUNDLE = JSON.parse(readFileSync(path.join(DECK, "deck.config.json"), "utf8")).appId;
const PORT = 3000;
const ORIGIN = `http://localhost:${PORT}`;
const OUT = path.join(DECK, "screenshots");
const notes = [];

function note(line) {
  console.log(line);
  notes.push(line);
}

function sh(command, args, timeout = 120_000) {
  return execFileSync(command, args, {
    encoding: "utf8",
    timeout,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

const simctl = (...args) => sh("xcrun", ["simctl", ...args], 300_000);

/** The newest iOS runtime's iPhone and iPad. */
function pickDevices() {
  const { devices } = JSON.parse(simctl("list", "devices", "available", "--json"));
  const runtimes = Object.keys(devices)
    .filter((runtime) => runtime.includes("iOS") && devices[runtime].length > 0)
    .sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  for (const runtime of runtimes) {
    const list = devices[runtime];
    const phone =
      list.find((d) => /^iPhone \d+ Pro$/.test(d.name)) ?? list.find((d) => /^iPhone/.test(d.name));
    const tablet =
      list.find((d) => /^iPad Pro/.test(d.name)) ?? list.find((d) => /^iPad/.test(d.name));
    if (phone && tablet) {
      note(`Devices: ${phone.name} and ${tablet.name} on ${runtime.split(".").pop()}`);
      return [
        { kind: "iphone", ...phone },
        { kind: "ipad", ...tablet },
      ];
    }
  }
  throw new Error("No iOS runtime has both an iPhone and an iPad simulator");
}

function startServer() {
  const server = spawn("pnpm", ["dev", "--port", String(PORT)], {
    cwd: REPO,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("pnpm dev did not warm in 40 minutes")),
      40 * 60_000,
    );
    const watch = (chunk) => {
      process.stdout.write(chunk);
      if (/warmed in/.test(String(chunk))) {
        clearTimeout(timer);
        resolve();
      }
    };
    server.stdout.on("data", watch);
    server.stderr.on("data", watch);
    server.on("exit", (code) => reject(new Error(`pnpm dev exited with ${code}`)));
  });
  return { server, ready };
}

async function stopServer(server) {
  if (server.exitCode !== null) return;
  const exited = new Promise((resolve) => server.once("exit", resolve));
  // A group already gone (ESRCH) is stopped; never let it hide the error that ended the run.
  const signal = (name) => {
    try {
      process.kill(-server.pid, name);
    } catch {}
  };
  signal("SIGTERM");
  await Promise.race([exited, sleep(30_000)]);
  if (server.exitCode === null) signal("SIGKILL");
}

/** Compile a route before a simulator waits on it. */
async function warm(pathname) {
  try {
    await fetch(`${ORIGIN}${pathname}`, { signal: AbortSignal.timeout(300_000) });
  } catch (error) {
    note(`Warming ${pathname} failed: ${error.message}`);
  }
}

/** Point the installed shell at a path and relaunch it. The installed bundle is writable on a simulator. */
async function open(device, pathname, settleMs) {
  const container = simctl("get_app_container", device.udid, BUNDLE, "app").trim();
  const file = path.join(container, "capacitor.config.json");
  const config = JSON.parse(readFileSync(file, "utf8"));
  config.server = { ...config.server, url: `${ORIGIN}${pathname}` };
  writeFileSync(file, JSON.stringify(config));
  try {
    simctl("terminate", device.udid, BUNDLE);
  } catch {
    // Not running yet.
  }
  simctl("launch", device.udid, BUNDLE);
  await sleep(settleMs);
}

function elements(device) {
  const raw = sh("idb", ["ui", "describe-all", "--udid", device.udid, "--json"]).trim();
  if (raw.startsWith("[")) return JSON.parse(raw);
  return raw
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

async function find(device, label, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const match = elements(device).find((el) => label.test(el.AXLabel ?? ""));
      if (match) return match;
    } catch (error) {
      note(`idb on ${device.name}: ${error.message.split("\n")[0]}`);
    }
    await sleep(3_000);
  }
  return null;
}

function tap(device, element) {
  const { x, y, width, height } = element.frame;
  sh("idb", [
    "ui",
    "tap",
    "--udid",
    device.udid,
    String(Math.round(x + width / 2)),
    String(Math.round(y + height / 2)),
  ]);
}

function shot(device, name) {
  const file = path.join(OUT, `${device.kind}-${name}.png`);
  simctl("io", device.udid, "screenshot", file);
  note(`Saved ${path.basename(file)}`);
}

function statusBar(device, online) {
  simctl(
    "status_bar",
    device.udid,
    "override",
    "--time",
    "9:41",
    "--batteryState",
    "charged",
    "--batteryLevel",
    "100",
    "--wifiBars",
    online ? "3" : "0",
    "--cellularBars",
    online ? "4" : "0",
  );
}

mkdirSync(OUT, { recursive: true });
const devices = pickDevices();
// The app warms before the simulators boot: a hosted Mac has too little memory
// to compile it beside two booting simulators.
const { server, ready } = startServer();
try {
  await ready;
  // A fresh runner's first boot migrates data for minutes, so both boot at once
  // and each wait gets the time that first boot takes.
  for (const device of devices) {
    if (device.state !== "Booted") simctl("boot", device.udid);
  }
  for (const device of devices) {
    sh("xcrun", ["simctl", "bootstatus", device.udid, "-b"], 15 * 60_000);
    sh("idb", ["connect", device.udid], 120_000);
    simctl("install", device.udid, APP);
    statusBar(device, true);
  }
  for (const pathname of ["/", "/offline-manifest"]) await warm(pathname);

  for (const device of devices) {
    await open(device, "/", 10_000);
    const demo = await find(device, /try the live demo/i, 5 * 60_000);
    if (!demo) {
      note(
        `${device.name}: no "Try the live demo" button found; the rest shows a signed-out shell.`,
      );
      shot(device, "0-home");
      continue;
    }
    tap(device, demo);
    // Minting the demo shop and opening Today; Today then saves the day's boats to the device.
    for (let i = 0; i < 60 && (await find(device, /try the live demo/i, 1)); i += 1)
      await sleep(3_000);
    await sleep(45_000);
    shot(device, "1-today-online");
    await open(device, "/offline-manifest", 30_000);
    shot(device, "2-deck-online");
  }
} finally {
  await stopServer(server);
}

note("Server stopped: everything below is the shell with no app to reach.");
for (const device of devices) {
  statusBar(device, false);
  await open(device, "/offline-manifest", 20_000);
  shot(device, "3-deck-offline");
  await open(device, "/shop", 20_000);
  shot(device, "4-today-offline");
}

writeFileSync(
  path.join(OUT, "summary.md"),
  `# DiveDay Deck in the simulator\n\n${notes.map((line) => `- ${line}`).join("\n")}\n`,
);
