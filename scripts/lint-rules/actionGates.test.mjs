import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/app/shop/[shopSlug]/trips/[id]/details-actions.ts";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "actionGates");

const OPEN = (run) =>
  `export const cancelTripAction = defineAction({\n  gate: "staff",\n  bound: tripBound,\n  run: async (ctx, _input, tripId) => {\n    const back = tripPage(ctx, tripId);\n${run}\n    return land(back, "trip-cancelled");\n  },\n});`;

describe("actionGates", () => {
  it.each([
    [
      "a role predicate imported into an action file",
      'import { canPerson } from "@/db/accounts/authz";',
    ],
    [
      "the gate runner imported into an action file",
      'import { passesGate } from "@/features/accounts/person-gate";',
    ],
    ["the roles module imported", 'import { can } from "@/lib/accounts/authz";'],
    ["a role module read at run time", 'const authz = await import("@/db/accounts/authz");'],
    [
      "a role predicate asked in an open action's body",
      OPEN(
        '    if (!(await canPerson(ctx.db, ctx.shopId, ctx.personId, "refund"))) return land(back);',
      ),
    ],
    ["a role predicate read off a namespace", OPEN("    await roles.canPerson(ctx.db);")],
    [
      "a permission asked through the gate runner in an open action's body",
      OPEN(
        '    if (!(await passesGate(ctx.db, ctx.shopId, ctx.personId, "refund"))) return land(back);',
      ),
    ],
    [
      "a not-authorized landing written in an open action's body",
      OPEN('    if (ctx.form.has("x")) return land(back, "not-authorized");'),
    ],
    [
      "a gate list spelled in a body",
      OPEN("    await actionContext({ gate: [{ allow, refusal }] }.gate);"),
    ],
    ["a second action context", OPEN("    const other = await actionContext(tripConfigGate);")],
    [
      "a gate asked by hand in an open action's body",
      OPEN("    if (!(await refundGate(tripId).allow(ctx))) return land(back);"),
    ],
    [
      "a gate asked by hand without a call",
      OPEN("    if (!(await tripConfigGate.allow(ctx))) return land(back);"),
    ],
    [
      "a gate list spelled at the top of a declaration",
      'export const a = defineAction({ gate: [{ allow, refusal }], run: async () => land("/") });',
    ],
    [
      "a gate spelled in a constant beside the actions",
      "const SETTINGS_ONLY = { allow: async () => true, refusal: null };",
    ],
    [
      "a gate spelled inside a named weighing",
      'export const a = defineAction({ gate: "staff", weighsEach: { refund: { allow, refusal } }, run: async () => land("/") });',
    ],
  ])("refuses %s", (_name, body) => {
    expect(lint(body).length).toBeGreaterThan(0);
  });

  it("refuses each spelling once in a planted refusal", () => {
    const body = `import { canPerson } from "@/db/accounts/authz";\n${OPEN(
      '    if (!(await canPerson(ctx.db, ctx.shopId, ctx.personId, "refund"))) return land(back, "not-authorized");',
    )}`;
    expect(lint(body).length).toBe(3);
  });

  it("names the declaration's asks in its message", () => {
    const { diagnostics } = lintFixtures({
      [FILE]: 'import { canPerson } from "@/db/accounts/authz";\n',
    });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "actionGates");
    expect(refusal?.message).toContain("asks:");
  });

  it.each([
    ["an open action", OPEN('    if (ctx.form.has("x")) return land(back, "invalid");')],
    [
      "a declared ask, refused through the declaration",
      'export const m = defineAction({\n  gate: "staff",\n  asks: refundGate,\n  run: async (ctx) => ((await ctx.allowed()) ? land("/") : ctx.refuse()),\n});',
    ],
    [
      "the trip gate",
      'export const s = defineAction({ gate: tripConfigGate, run: async () => land("/") });',
    ],
    [
      "a list of gates named from their module",
      'export const s = defineAction({ gate: [SETTINGS_GATE, FEATURE_GATE], run: async () => land("/") });',
    ],
    [
      "named weighings read in the body",
      'export const s = defineAction({ gate: "staff", weighsEach: HELD_SEND_GATES, run: async (ctx) => ((await ctx.allows("discount")) ? land("/") : land("/", "invalid")) });',
    ],
    [
      "a domain reason mapped to its notice outside any declaration",
      'const NOTICE = { not_authorized: "not-authorized" } as const;',
    ],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it.each([
    "trips/[id]/blowout-actions.ts",
    "trips/[id]/_arrivals/actions.ts",
    "trips/[id]/manifest/medical-alert-action.ts",
    "trips/[id]/party/[leadId]/waivers/actions.ts",
    "orders/actions.ts",
    "orders/create-order-actions.ts",
    "orders/[id]/counter-actions.ts",
    "divers/[personId]/record-actions.ts",
    "settings/billing/actions.ts",
    "_components/today/actions.ts",
  ])("reads %s, named by no list", (file) => {
    const body = 'import { canPerson } from "@/db/accounts/authz";\nexport const g = canPerson;';
    expect(lint(body, `src/app/shop/[shopSlug]/${file}`).length).toBeGreaterThan(0);
  });

  it("reads the actions shared between pages", () => {
    const body = 'import { canPerson } from "@/db/accounts/authz";\nexport const g = canPerson;';
    expect(lint(body, "src/app/actions/held-sends.ts").length).toBeGreaterThan(0);
  });

  it("leaves the gate modules alone", () => {
    const body = 'import { canPerson } from "@/db/accounts/authz";\nexport const g = canPerson;';
    expect(lint(body, "src/app/shop/[shopSlug]/trips/[id]/trip-config.ts")).toEqual([]);
    expect(lint(body, "src/app/shop/[shopSlug]/orders/_lib/order-gates.ts")).toEqual([]);
  });
});
