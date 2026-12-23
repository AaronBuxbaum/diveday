import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { floatingPromises } from "./check-floating-promises.mjs";

const PRELUDE = `import { pgTable, text } from "drizzle-orm/pg-core";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
const trips = pgTable("trips", { title: text("title") });
declare const db: NodePgDatabase;
declare const ready: boolean;
declare const ids: string[];
async function save(): Promise<void> {}
`;

const REFUSED = {
  update: ["query", `db.update(trips).set({ title: "x" });`],
  insert: ["query", `db.insert(trips).values({});`],
  delete: ["query", `db.delete(trips);`],
  returning: ["query", `db.update(trips).set({ title: "x" }).returning();`],
  select: ["query", `db.select().from(trips);`],
  voidedQuery: ["query", `void db.delete(trips);`],
  queryInList: ["query", `[db.delete(trips)];`],
  awaitedList: ["query", `await [db.delete(trips)];`],
  queryInForEach: ["query", `ids.forEach(() => db.delete(trips));`],
  shortCircuit: ["query", `ready && db.delete(trips);`],
  transaction: ["promise", `db.transaction(async () => {});`],
  call: ["promise", `save();`],
  chained: ["promise", `save().then(() => {});`],
  comma: ["promise", `(save(), 1);`],
  ternary: ["promise", `ready ? save() : undefined;`],
  mapped: ["promise", `ids.map(async () => save());`],
  awaitedMap: ["promise", `await ids.map(async () => save());`],
  forEachAsync: ["promise", `ids.forEach(async () => await save());`],
};

const ALLOWED = [
  `await db.delete(trips);`,
  `return db.delete(trips);`,
  `const pending = db.delete(trips);`,
  `let held; held = save();`,
  `void save();`,
  `void db.transaction(async () => {});`,
  `await Promise.all([db.delete(trips), save()]);`,
  `await Promise.all(ids.map(async () => save()));`,
  `ids.forEach((id) => id.trim());`,
  `ids.push("x");`,
];

const wrap = (statement, name) => `export async function ${name}() { ${statement} }`;

let root;
let found;

beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), "floating-promises-"));
  symlinkSync(path.join(process.cwd(), "node_modules"), path.join(root, "node_modules"));
  mkdirSync(path.join(root, "src"));
  writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        module: "esnext",
        moduleResolution: "bundler",
        target: "ES2022",
        lib: ["es2024", "dom"],
        types: [],
      },
      include: ["src/**/*.ts"],
    }),
  );
  const refused = Object.entries(REFUSED).map(([name, [, statement]]) => wrap(statement, name));
  writeFileSync(path.join(root, "src/refused.ts"), PRELUDE + refused.join("\n"));
  writeFileSync(
    path.join(root, "src/allowed.ts"),
    PRELUDE + ALLOWED.map((s, i) => wrap(s, `a${i}`)).join("\n"),
  );
  writeFileSync(
    path.join(root, "src/suite.test.ts"),
    `${PRELUDE}${wrap("save();", "promise")}\n${wrap("db.delete(trips);", "query")}`,
  );
  found = floatingPromises(root, ["tsconfig.json"]);
}, 60_000);

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("floatingPromises", () => {
  it.each(Object.entries(REFUSED))("refuses %s", (_, [kind, statement]) => {
    const hits = found.filter(({ text }) => text.includes(statement));
    expect(hits.map((hit) => [hit.file, hit.kind])).toContainEqual(["src/refused.ts", kind]);
  });

  it("leaves held, awaited, returned and voided promises alone", () => {
    expect(found.filter(({ file }) => file === "src/allowed.ts")).toEqual([]);
  });

  it("holds a test file to its queries only", () => {
    const hits = found.filter(({ file }) => file === "src/suite.test.ts");
    expect(hits.map(({ kind }) => kind)).toEqual(["query"]);
  });
});
