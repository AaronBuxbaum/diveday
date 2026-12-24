import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { filesUnder } from "./files-under.mjs";

/** A module the server renders may hand a client module's value on, never read into it.
 *
 * @guard client-values
 * @rule surfaces
 */
const ROOT = process.cwd();
const ENTRY =
  /^src\/app\/(?:.*\/)?(?:page|page-body|layout|route|loading|error|not-found|default|template)\.tsx?$/;
const CLIENT = /^(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*\n)*["']use client["']/;
const FROM = /^(import|export)\s+(type\s+)?([^;"']*?)\s*from\s+["']([^"']+)["'];?/gm;
const COMPONENT = /^[A-Z][A-Za-z0-9]*[a-z][A-Za-z0-9]*$/;

function moduleFor(from, specifier, sources) {
  let base;
  if (specifier.startsWith("@/")) base = `src/${specifier.slice(2)}`;
  else if (specifier.startsWith(".")) base = path.posix.join(path.posix.dirname(from), specifier);
  else return undefined;
  return [".ts", ".tsx", "/index.ts", "/index.tsx", ""]
    .map((ending) => base + ending)
    .find((file) => Object.hasOwn(sources, file));
}

function importsOf(file, sources) {
  return [...sources[file].matchAll(FROM)].flatMap(([, keyword, typeOnly, clause, specifier]) => {
    const target = typeOnly ? undefined : moduleFor(file, specifier, sources);
    if (!target) return [];
    const whole = clause.match(/^\*\s+as\s+([\w$]+)/)?.[1];
    const fallback = clause.match(/^([\w$]+)\s*(?:,|$)/)?.[1];
    const names = (clause.match(/\{([\s\S]*)\}/)?.[1] ?? "")
      .split(",")
      .map((each) => each.trim())
      .filter((each) => each && !each.startsWith("type "))
      .map((each) => each.split(/\s+as\s+/).at(-1));
    return [{ keyword, target, names: [...names, whole, fallback].filter(Boolean), whole }];
  });
}

const QUOTED_OR_COMMENT =
  /("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g;

function reads(source, name, wholeModule) {
  const code = source.replace(FROM, "").replace(QUOTED_OR_COMMENT, (_, quoted) => quoted ?? "");
  const member = wholeModule
    ? "\\s*(?:\\[|\\??\\.(?![A-Z][A-Za-z0-9]*[a-z][A-Za-z0-9]*(?![\\w$])))"
    : "\\s*(?:\\[|\\.|\\?\\.)";
  return new RegExp(
    `(?<![\\w$.])${name}${member}|(?:\\.\\.\\.|Object\\.\\w+\\(\\s*|\\bof\\s+|\\bin\\s+|\\$\\{\\s*|\\}\\s*=\\s*)${name}(?![\\w$])`,
  ).test(code);
}

export function clientValueReads(sources) {
  const client = (file) => CLIENT.test(sources[file]);
  const server = new Set();
  const queue = Object.keys(sources).filter((file) => ENTRY.test(file) && !client(file));
  while (queue.length > 0) {
    const file = queue.pop();
    if (server.has(file)) continue;
    server.add(file);
    for (const { target } of importsOf(file, sources)) if (!client(target)) queue.push(target);
  }
  return [...server].sort().flatMap((file) =>
    importsOf(file, sources)
      .filter(({ keyword, target }) => keyword === "import" && client(target))
      .flatMap(({ target, names, whole }) =>
        names
          .filter((name) => !COMPONENT.test(name) && reads(sources[file], name, name === whole))
          .map((name) => ({ file, name, target })),
      ),
  );
}

async function main() {
  const files = await filesUnder(
    "src",
    (directory) => readdir(path.join(ROOT, directory), { withFileTypes: true }),
    (relative) => /\.tsx?$/.test(relative) && !/\.(?:test|spec|stories)\.tsx?$/.test(relative),
  );
  const sources = {};
  for (const found of files)
    sources[found.split(path.sep).join("/")] = await readFile(path.join(ROOT, found), "utf8");
  const found = clientValueReads(sources);
  if (found.length > 0) {
    console.error(
      `client-values:\n${found.map(({ file, name, target }) => `- ${file} reads ${name} from ${target}. On the server a "use client" export is a reference, so the read gives undefined. Move ${name} to a module without "use client" and import it from both.`).join("\n")}`,
    );
    process.exit(1);
  }
  console.log("client-values: no server-rendered module reads into a client module's value");
}

if (import.meta.main) await main();
