#!/usr/bin/env node
// @guard-off needs a completed `pnpm e2e:build` to have anything to inspect
import { requireFreshBuild } from "./e2e-build-evidence.mjs";

try {
  const evidence = requireFreshBuild();
  console.log(`e2e: fresh build ${evidence.buildId} (${evidence.fingerprint.slice(0, 12)}).`);
} catch (error) {
  console.error(`e2e: ${error.message}`);
  process.exitCode = 1;
}
