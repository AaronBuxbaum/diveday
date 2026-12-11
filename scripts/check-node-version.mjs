import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

/**
 * Every place this repository names a Node version says the same one.
 *
 * There were six declarations and they disagreed: `engines` said `>=24.0.0`,
 * the README said 24, CI installed 24, `@types/node` was `^26` (so the tree
 * type-checked against a major nothing runs), four Lambdas deployed on
 * `nodejs22.x`, and the containers this project is developed in ship Node
 * 22.22.2. Only CI's pin was enforced by anything (issue #1326).
 *
 * That is not a tidiness problem. `engines` is warn-only by default, and pnpm
 * writes the warning to **stdout** as the first line of every `pnpm <script>`
 * and every `pnpm install` — which is how two MCP servers launched through
 * `pnpm` had their JSON-RPC handshake corrupted and cost every session a
 * 30-second connect timeout for each (fixed in #1324, guarded by check 8 of
 * `scripts/check-agents.mjs`). A version nobody reconciles is a version that
 * eventually ends up on a channel that cannot carry it.
 *
 * So the numbers live here, once, and this refuses any file that drifts from
 * them. Changing the supported major means changing `NODE_MAJOR` and then
 * doing what this guard tells you.
 *
 * One rule here is not about Node at all. The README's Quickstart sentence
 * claims the repository pins *both* the runtime and the package manager, and
 * for a day only the runtime half was checked — so a merge that bumped
 * `packageManager` to pnpm 11.25.0 left that sentence saying 11.24.0, which is
 * the same defect one column over. `packageManager` is the source of truth
 * there (Renovate bumps it); the README has to follow.
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The Node major this project runs on and supports (ADR 20261112-node-26-is-the-floor, which supersedes 20260903-node-24-is-the-floor). */
export const NODE_MAJOR = 26;

/**
 * The floor inside that major, taken from the strictest installed dependency
 * rather than rounded down.
 *
 * `jsdom@30`, the DOM environment the whole unit suite runs in, declares
 * `engines.node: "^22.22.2 || ^24.15.0 || >=26.0.0"`, so on Node 26 the floor
 * is `26.0.0`. It was `24.15.0` on the previous major, where `>=24.0.0` would
 * have admitted releases the tree cannot install on. A floor that admits
 * versions the tree cannot actually install on is a false declaration, which
 * is what this guard exists to stop.
 *
 * `engines.node` is `^{NODE_FLOOR}` — a **closed** range — and the caret is
 * load bearing rather than stylistic. `>={NODE_FLOOR}` would also advertise
 * Node 27 and every later major before anyone has run on it.
 *
 * `check-node-version.test.mjs` derives this number from every installed
 * package's `engines.node` rather than trusting it, so a dependency bump that
 * raises the bar goes red here instead of silently.
 */
export const NODE_FLOOR = "26.0.0";

/**
 * Artifact producers and consumers need one exact runtime. A major-only
 * setup-node selector can reuse different cached patches on different runners
 * (24.22.0 build vs 24.21.0 capture in run 39791953247), invalidating evidence.
 * This CI pin is separate from the supported local runtime range above.
 */
export const CI_NODE_VERSION = "26.13.1";

/**
 * The major AWS Lambda runs the handlers in `infra/` on, stated separately
 * because it is a different question with a different clock: AWS publishes and
 * retires runtimes on its own schedule. It equals `NODE_MAJOR` today, on
 * Lambda's public-preview Node 26 runtime (the owner's call, 2026-11-12).
 * `aws-cdk-lib` 2.276 has no `NODEJS_26_X` constant, so the stack declares
 * `NODEJS_RUNTIME = new lambda.Runtime("nodejs26.x", ...)` once and every
 * function uses it; swap in the library constant when it exists.
 */
export const LAMBDA_NODE_MAJOR = 26;

/**
 * The ES library floor the compiler describes, in both TypeScript projects.
 *
 * `lib` is a runtime-floor claim exactly the way `@types/node` is, and it was
 * the hole left open when the Node declarations were reconciled: `esnext` hands
 * the compiler ES2025-and-later library types regardless of what Node 26 or any
 * browser baseline actually has, so an API nothing runs still compiles green
 * (issue #1329). It sits here rather than in a comment because the default in
 * every scaffold is `esnext`, so it drifts back the moment a config is
 * regenerated and nothing would say so.
 *
 * Narrowing it constrains client code too, which is the accepted cost: a
 * browser has more than ES2024, and being slightly under-described there is
 * cheaper than compiling against a surface Node does not have.
 */
export const ES_LIB = "es2024";

/** Each file, what it must say, and the sentence that explains the drift. */
/**
 * The AWS stack's source is `infra/lib/infra-stack.ts` plus every file in `infra/lib/stack/`; a
 * Lambda runtime or bundling target set in any of them counts, so they are read as one text.
 */
export const STACK_SOURCE = "infra/lib/stack/*";

export const WORKFLOW_SOURCE = ".github/workflows/*";

const DECLARATIONS = [
  {
    file: "package.json",
    find: (text) => JSON.parse(text).engines?.node,
    want: `^${NODE_FLOOR}`,
    where: "engines.node",
  },
  {
    file: ".nvmrc",
    find: (text) => text.trim(),
    want: String(NODE_MAJOR),
    where: "the whole file",
  },
  {
    file: ".github/actions/setup/action.yml",
    find: (text) => text.match(/^\s*node-version:\s*(\S+)\s*$/m)?.[1],
    want: CI_NODE_VERSION,
    where: "node-version:",
  },
  {
    file: WORKFLOW_SOURCE,
    find: (text) =>
      [...new Set([...text.matchAll(/^\s*node-version:\s*(\S+)\s*$/gm)].map((m) => m[1]))].join(
        ", ",
      ),
    want: CI_NODE_VERSION,
    where: "every workflow's node-version:",
  },
  {
    file: ".github/actions/setup/action.yml",
    find: (text) => text.match(/Sets up pnpm, Node (\d+)/)?.[1],
    want: String(NODE_MAJOR),
    where: "the description prose",
  },
  {
    file: "README.md",
    find: (text) => text.match(/Requires Node (\d+)/)?.[1],
    want: String(NODE_MAJOR),
    where: "the Quickstart line",
  },
  {
    file: "package.json",
    find: (text) => JSON.parse(text).devDependencies?.["@types/node"]?.match(/(\d+)\./)?.[1],
    want: String(NODE_MAJOR),
    where: "the @types/node major",
  },
  {
    file: STACK_SOURCE,
    find: (text) =>
      [
        ...new Set(
          text.match(/lambda\.Runtime\.NODEJS_\d+_X|new lambda\.Runtime\("nodejs\d+\.x"/g) ?? [],
        ),
      ].join(", "),
    want: `new lambda.Runtime("nodejs${LAMBDA_NODE_MAJOR}.x"`,
    where: "every Lambda runtime",
  },
  {
    file: STACK_SOURCE,
    find: (text) => [...new Set(text.match(/target: "node\d+"/g) ?? [])].join(", "),
    want: `target: "node${LAMBDA_NODE_MAJOR}"`,
    where: "the esbuild bundling target",
  },
  {
    file: "infra/lib/visual-bucket-pruner.test.ts",
    find: (text) => text.match(/Runtime: "(nodejs[\d.x]+)"/)?.[1],
    want: `nodejs${LAMBDA_NODE_MAJOR}.x`,
    where: "the synthesized-runtime assertion",
  },
  // Both of these read by regex rather than `JSON.parse`: src/worker/tsconfig.json
  // carries `//` comments explaining why it exists at all, so it is not
  // parseable JSON, and the root one is read the same way to keep the pair
  // symmetrical.
  {
    file: "tsconfig.json",
    find: (text) => text.match(/"lib"\s*:\s*\[([^\]]*)\]/)?.[1]?.replace(/["\s]/g, ""),
    want: `dom,dom.iterable,${ES_LIB}`,
    where: "compilerOptions.lib",
  },
  {
    file: "src/worker/tsconfig.json",
    find: (text) => text.match(/"lib"\s*:\s*\[([^\]]*)\]/)?.[1]?.replace(/["\s]/g, ""),
    want: `${ES_LIB},webworker,dom.iterable`,
    where: "compilerOptions.lib",
  },
];

/** Every declaration that disagrees, as a sentence naming the file and both values. */
export function findNodeVersionDrift(read) {
  const drift = [];
  for (const { file, find, want, where } of DECLARATIONS) {
    const text = read(file);
    if (text === undefined) {
      drift.push(`${file} is missing — it is one of this repo's Node-version declarations.`);
      continue;
    }
    let said;
    try {
      said = find(text);
    } catch (error) {
      drift.push(`${file} could not be read for ${where}: ${error?.message ?? error}`);
      continue;
    }
    if (said !== want) {
      drift.push(
        `${file} (${where}) says ${said ?? "nothing"}, and every other declaration says ${want}.`,
      );
    }
  }
  // The one rule whose truth is another file rather than a constant: the
  // README's Quickstart names the pnpm pin as well as the Node one, and
  // `packageManager` is what decides it.
  const manifest = read("package.json");
  const readme = read("README.md");
  if (manifest !== undefined && readme !== undefined) {
    let pinned;
    try {
      pinned = JSON.parse(manifest).packageManager?.match(/^pnpm@(\S+)$/)?.[1];
    } catch {
      // Already reported above by the engines rule; nothing to add here.
    }
    const said = readme.match(/and pnpm ([\d.]+)/)?.[1];
    if (pinned !== undefined && said !== pinned) {
      drift.push(
        `README.md (the pnpm version in the Quickstart line) says ${said ?? "nothing"}, and package.json's packageManager says ${pinned}.`,
      );
    }
  }

  return drift;
}

// Imported by the test, which must not read the tree or exit the process.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = [...new Set(DECLARATIONS.map((d) => d.file))];
  const contents = new Map(
    await Promise.all(
      files.map(async (file) => {
        try {
          if (file === WORKFLOW_SOURCE) {
            const folder = path.join(ROOT, ".github/workflows");
            const names = (await readdir(folder)).filter((name) => /\.ya?ml$/.test(name)).sort();
            const parts = await Promise.all(
              names.map((name) => readFile(path.join(folder, name), "utf8")),
            );
            return [file, parts.join("\n")];
          }
          if (file === STACK_SOURCE) {
            const folder = path.join(ROOT, "infra/lib/stack");
            const names = (await readdir(folder)).filter((name) => name.endsWith(".ts")).sort();
            const parts = await Promise.all(
              ["infra/lib/infra-stack.ts", ...names.map((name) => `infra/lib/stack/${name}`)].map(
                (name) => readFile(path.join(ROOT, name), "utf8"),
              ),
            );
            return [file, parts.join("\n")];
          }
          return [file, await readFile(path.join(ROOT, file), "utf8")];
        } catch {
          return [file, undefined];
        }
      }),
    ),
  );
  const drift = findNodeVersionDrift((file) => contents.get(file));

  if (drift.length > 0) {
    console.error("The repository disagrees with itself about which Node it runs on:");
    console.error(drift.map((line) => `- ${line}`).join("\n"));
    console.error(
      "\nThe numbers live in scripts/check-node-version.mjs (NODE_MAJOR, NODE_FLOOR, CI_NODE_VERSION, LAMBDA_NODE_MAJOR, ES_LIB). Change them there first, then bring every file above into line — never the other way round.",
    );
    console.error(
      "This is a guard rather than a convention because `engines` is warn-only and pnpm writes that warning to stdout, which is how a mismatch took both MCP servers down (issue #1326, ADR 20261112-node-26-is-the-floor).",
    );
    process.exit(1);
  }

  console.log(
    `node-version: ${DECLARATIONS.length + 1} declarations agree on Node ${NODE_MAJOR} (floor ${NODE_FLOOR}, Lambda nodejs${LAMBDA_NODE_MAJOR}.x, ES lib ${ES_LIB}), and the README's pnpm pin matches packageManager`,
  );
}
