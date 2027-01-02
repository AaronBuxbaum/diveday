#!/usr/bin/env node
/**
 * Photographs DiveDay Deck in an iPhone and an iPad simulator, with signal and
 * without. It answers the question ADR 20260804-ios-native-shell leaves open:
 * does the offline Deck survive inside WKWebView?
 *
 * It serves the repository's production build, opens the live demo in the
 * shell (one tap, made with Maestro), lets Today save the
 * day's boats to the phone, then stops the server and reopens the Deck.
 * macOS only; needs the built App.app (build-simulator.mjs) and `maestro`.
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

const simctl = (...args) => sh("xcrun", ["simctl", ...args], 15 * 60_000);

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

/**
 * The app as the e2e fleet serves it: a production build (`pnpm e2e:build`, made on Linux
 * by the workflow) answered by `next start`. `next dev` compiles every page on first visit,
 * which a hosted Mac spent most of two hours on while a simulator waited.
 */
function startServer() {
  const server = spawn(
    process.execPath,
    ["scripts/e2e-server.mjs", "--hostname", "0.0.0.0", "--port", String(PORT)],
    {
      cwd: REPO,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        APP_HOST: "https://e2e.diveday.example",
        DATABASE_URL: "",
        DATABASE_URL_UNPOOLED: "",
        PGLITE_DATA_DIR: "memory",
        DIVEDAY_E2E: "1",
        PRICING_MONTHLY_CENTS: "0",
        PRICING_BASIS_POINTS: "100",
        DIVEDAY_DISABLE_EXTERNAL_HTTP: "1",
        DIVEDAY_RATE_LIMIT_DISABLED: "1",
        AUTH_TRUST_HOST: "true",
        AUTH_SECRET: process.env.AUTH_SECRET ?? "deck-simulator-capture-secret-not-real",
        BOOKING_LINK_SECRET: "v2:diveday-e2e-booking-link-secret-not-for-production",
        SECRET_ENCRYPTION_KEY: "ZGl2ZWRheS1lMmUtZW5jcnlwdGlvbi1rZXktMzJieXQ=",
      },
    },
  );
  const ready = new Promise((resolve, reject) => {
    server.stdout.on("data", (chunk) => process.stdout.write(chunk));
    server.stderr.on("data", (chunk) => process.stdout.write(chunk));
    server.on("exit", (code) => reject(new Error(`the app server exited with ${code}`)));
    const deadline = Date.now() + 10 * 60_000;
    const poll = async () => {
      while (Date.now() < deadline) {
        try {
          const response = await fetch(`${ORIGIN}/`, { signal: AbortSignal.timeout(60_000) });
          if (response.ok) return resolve();
        } catch {
          // Not listening yet.
        }
        await sleep(2_000);
      }
      reject(new Error("the app server did not answer in 10 minutes"));
    };
    poll();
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

/** Maestro drives the simulator through XCTest, which tracks each iOS release. */
function maestro(device, steps, timeout) {
  const flow = path.join(OUT, `flow-${device.kind}.yaml`);
  writeFileSync(flow, `appId: ${BUNDLE}\n---\n${steps.join("\n")}\n`);
  // The iOS driver waits two minutes to start by default, which a hosted Mac
  // still compiling the app does not meet.
  return execFileSync("maestro", ["--device", device.udid, "test", flow], {
    encoding: "utf8",
    timeout,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, MAESTRO_DRIVER_STARTUP_TIMEOUT: "600000" },
  });
}

/** Wait for a booted simulator; a fresh runner's first boot migrates data for minutes. */
function waitUntilBooted(device) {
  sh("xcrun", ["simctl", "bootstatus", device.udid, "-b"], 15 * 60_000);
}

/** Maestro can fail to start on a simulator for a whole ten-minute wait, so the next try gets a fresh boot. */
async function restart(device) {
  simctl("shutdown", device.udid);
  simctl("boot", device.udid);
  waitUntilBooted(device);
  statusBar(device, true);
  await open(device, "/", 10_000);
}

/** Wait for the demo button, then tap it. Two tries, the second on a restarted simulator; false when it never shows. */
async function tapDemo(device) {
  for (const attempt of [1, 2]) {
    try {
      if (attempt > 1) await restart(device);
      maestro(
        device,
        [
          "- extendedWaitUntil:",
          '    visible: "(?i).*(try the live demo|retry).*"',
          "    timeout: 300000",
          "- runFlow:",
          "    when:",
          '      visible: "(?i)retry"',
          "    commands:",
          '      - tapOn: "(?i)retry"',
          "- extendedWaitUntil:",
          '    visible: "(?i).*try the live demo.*"',
          "    timeout: 300000",
          '- tapOn: "(?i).*try the live demo.*"',
        ],
        15 * 60_000,
      );
      return true;
    } catch (error) {
      const said = `${error.stdout ?? ""}\n${error.stderr ?? ""}`.trim().slice(0, 1500);
      note(`maestro on ${device.name}, try ${attempt}: ${String(error.message).split("\n")[0]}`);
      if (said) note(said.replaceAll("\n", " | "));
    }
  }
  return false;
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
    waitUntilBooted(device);
    simctl("install", device.udid, APP);
    statusBar(device, true);
  }
  for (const pathname of ["/", "/offline-manifest"]) await warm(pathname);

  for (const device of devices) {
    await open(device, "/", 10_000);
    if (!(await tapDemo(device))) {
      note(
        `${device.name}: no "Try the live demo" button found; the rest shows a signed-out shell.`,
      );
      shot(device, "0-home");
      process.exitCode = 1;
      continue;
    }
    // Minting the demo shop and opening Today; Today then saves the day's boats to the device.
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
