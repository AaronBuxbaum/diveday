#!/usr/bin/env node
/**
 * Points `.next/node_modules/<package>-<hash>` back at the installed package.
 *
 * Turbopack copies each server-side external under a hashed name, as a symlink into the
 * install it was built from. An uploaded artifact keeps a plain copy instead, and a copy
 * cannot find its own dependencies (`@aws-sdk/core` sits beside the real package in the
 * pnpm store, not beside the copy). The Mac that serves a build made on Linux relinks them.
 */
import { existsSync, lstatSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const root = process.cwd();
const externals = path.join(root, ".next/node_modules");
const require = createRequire(path.join(root, "package.json"));
const HASHED = /^(.+)-[0-9a-f]{16}$/;

function packageDir(name) {
  try {
    return path.dirname(require.resolve(`${name}/package.json`));
  } catch {
    // A package that hides its manifest from `exports`: find it by path.
    const guess = path.join(root, "node_modules", name);
    return existsSync(path.join(guess, "package.json")) ? guess : null;
  }
}

function relink(dir, scope) {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (entry.startsWith("@") && lstatSync(full).isDirectory() && !scope) {
      relink(full, entry);
      continue;
    }
    const hashed = HASHED.exec(entry);
    if (!hashed) continue;
    const name = scope ? `${scope}/${hashed[1]}` : hashed[1];
    const target = packageDir(name);
    if (!target) {
      console.log(`relink-externals: ${name} is not installed here; keeping the copy`);
      continue;
    }
    rmSync(full, { recursive: true, force: true });
    symlinkSync(target, full, "dir");
    console.log(`relink-externals: ${entry} -> ${path.relative(root, target)}`);
  }
}

if (!existsSync(externals)) {
  console.log("relink-externals: no .next/node_modules; nothing to do");
} else {
  relink(externals, "");
}
