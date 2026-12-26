import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const lint = (body, file = "src/features/x/store.ts") =>
  refusals({ [file]: `${body}\n` }, "roleRules");

describe("roleRules", () => {
  it.each([
    ["a comparison", 'export const a = (role: string) => role === "owner";'],
    ["a reversed comparison", 'export const a = (role: string) => "captain" !== role;'],
    ["a row's role compared", 'export const a = (r: { role: string }) => r.role !== "manager";'],
    ["a roles list asked", 'export const a = (roles: string[]) => roles.includes("manager");'],
    [
      "an optional one",
      'export const a = (v: { roles?: string[] }) => v.roles?.includes("owner") === true;',
    ],
    [
      "the asker's roles asked for a job",
      'export const a = (s: { user: { roles: string[] } }) => s.user.roles.includes("instructor");',
    ],
    ["a literal list", 'export const a = (role: string) => ["owner", "manager"].includes(role);'],
    [
      "a literal list typed as const",
      'export const a = (role: string) => (["owner", "desk"] as const).includes(role);',
    ],
    [
      "a list of jobs asked of the role",
      'export const a = (role: string) => ["instructor", "captain"].includes(role);',
    ],
    [
      "a comparison through some",
      'export const a = (roles: string[]) => roles.some((r) => r === "captain");',
    ],
    [
      "a literal list through some",
      'export const a = (roles: string[]) => ["owner", "manager"].some((r) => roles.includes(r));',
    ],
    ["a set asked", 'export const a = (held: Set<string>) => held.has("desk");'],
  ])("refuses %s", (_name, body) => {
    expect(lint(body).length).toBeGreaterThan(0);
  });

  it.each([
    ["the job on a departure", 'export const a = (tripRole: string) => tripRole === "captain";'],
    ["a kind of booking", 'export const a = (kind: string) => kind === "diver";'],
    ["a word in a title", 'export const a = (title: string) => title.includes("instructor");'],
    [
      "certification levels",
      'export const a = (level: string) => ["divemaster", "instructor"].includes(level);',
    ],
    [
      "a listed person's rating",
      'export const a = (m: { roles: string[] }) => m.roles.includes("captain");',
    ],
    ["a table's row", 'export const t = { subscribe: ["owner", "manager"] };'],
    [
      "the table asked",
      'import { can } from "@/lib/accounts/authz";\nexport const a = (roles: []) => can(roles, "refund");',
    ],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it.each(["src/app/a.tsx", "src/db/a.ts", "src/lib/a.ts", "src/components/a.tsx"])(
    "covers %s",
    (file) => {
      expect(lint('export const a = (role: string) => role === "owner";', file)).toEqual([
        `${file}:1`,
      ]);
    },
  );

  it.each(["src/lib/a.test.ts", "src/test/a.ts"])("leaves %s to its tests", (file) => {
    expect(lint('export const a = (role: string) => role === "owner";', file)).toEqual([]);
  });
});
