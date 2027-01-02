#!/usr/bin/env node
/** Copies the app's settings to AWS for the app that runs there (ADR 20270102-app-goes-live-after-a-check): `fill-app-settings.mjs [.env.vercel]`, after `pnpm infra:deploy` has written that file. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { parseDotenv } from "./dotenv.mjs";
import { readBounded, SUBPROCESS_TIMEOUTS } from "./subprocess.mjs";

const settings = parseDotenv(readFileSync(process.argv[2] ?? ".env.vercel", "utf8"));
for (const key of ["DATABASE_URL", "AUTH_SECRET", "SECRET_ENCRYPTION_KEY"]) {
  if (settings[key]) continue;
  console.error(
    `${key} is missing. Put the values Vercel holds in .env.manual, then run pnpm infra:deploy.`,
  );
  process.exit(1);
}

const folder = mkdtempSync(path.join(tmpdir(), "app-settings-"));
const file = path.join(folder, "settings.json");
try {
  writeFileSync(file, JSON.stringify(settings), { mode: 0o600 });
  readBounded(
    "aws",
    // A label of its own keeps the version an older release reads from being cleaned up.
    [
      ...["secretsmanager", "put-secret-value", "--region", "us-east-1"],
      ...["--secret-id", "diveday/app-settings", "--secret-string", `file://${file}`],
      ...["--version-stages", "AWSCURRENT", `filled-${Date.now()}`],
    ],
    { stdio: ["ignore", "ignore", "inherit"], timeoutMs: SUBPROCESS_TIMEOUTS.awsApi },
  );
} finally {
  rmSync(folder, { recursive: true, force: true });
}
console.log(
  `Saved ${Object.keys(settings).length} settings. The next deploy of the app reads them.`,
);
