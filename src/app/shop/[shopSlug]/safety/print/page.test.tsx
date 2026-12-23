import { eq } from "drizzle-orm";
import type { ComponentProps } from "react";
import { isValidElement } from "react";
import { describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/db/client";
import { getDb } from "@/db/client";
import { personRoles } from "@/db/schema";
import { getShopBySlug } from "@/db/shop-setup/shops";
import type { Role } from "@/lib/accounts/authz";
import { nowDate } from "@/lib/time/clock";
import { seededTestDb } from "@/test/db";
import { elementOf } from "@/test/element-of";
import { Redirected, signInAsPerson } from "@/test/harness";
import type { Element, Props } from "@/test/server-tree";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { MonthFigures } from "../../reports/_components/MonthFigures";
import SafetyReportPage from "../page";
import SafetyPrintPage from "./page";

type Figure = ComponentProps<typeof MonthFigures>["figures"][number];

function walk(node: unknown, visit: (el: Element) => void) {
  if (Array.isArray(node)) for (const child of node) walk(child, visit);
  else if (isValidElement<Props>(node)) {
    visit(node);
    walk(node.props.children, visit);
  }
}

function textIn(node: unknown, found: string[] = []): string[] {
  if (typeof node === "string") found.push(node);
  else if (Array.isArray(node)) for (const child of node) textIn(child, found);
  else if (isValidElement<{ children?: unknown }>(node)) textIn(node.props.children, found);
  return found;
}

function figuresIn(node: unknown): Figure[] {
  const found: Figure[] = [];
  walk(node, (el) => {
    if (el.type === MonthFigures) found.push(...elementOf(el, MonthFigures).props.figures);
  });
  return found;
}

async function signIn(roles: Role[]) {
  const db: AppDb = await seededTestDb();
  const shop = await getShopBySlug(db, "blue-mantis");
  if (!shop) throw new Error("demo shop missing");
  const viewer = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  await db.delete(personRoles).where(eq(personRoles.personId, viewer));
  await db.insert(personRoles).values(roles.map((role) => ({ personId: viewer, role })));
  vi.mocked(getDb).mockResolvedValue(db);
  await signInAsPerson(viewer, { db, shop, claims: { roles: roles } });
}

async function printTree(roles: Role[], searchParams: { month?: string; year?: string } = {}) {
  await signIn(roles);
  return SafetyPrintPage({
    params: Promise.resolve({ shopSlug: "blue-mantis" }),
    searchParams: Promise.resolve(searchParams),
  });
}

/**
 * **The Safety record as a sheet**. It is safety evidence a
 * broker or an inspector reads, so it must carry every figure the screen does.
 */
describe("the Safety sheet", () => {
  it("carries every figure the screen shows, in the same order, without a door", async () => {
    await signIn(["owner"]);
    const params = { params: Promise.resolve({ shopSlug: "blue-mantis" }) };
    const screen = figuresIn(
      await SafetyReportPage({ ...params, searchParams: Promise.resolve({}) }),
    );
    const sheet = figuresIn(await printTree(["owner"]));
    expect(sheet.length).toBeGreaterThan(0);
    expect(sheet.map(({ key, label, value, detail }) => [key, label, value, detail])).toEqual(
      screen.map(({ key, label, value, detail }) => [key, label, value, detail]),
    );
    for (const figure of sheet) {
      expect(figure.href, figure.key).toBeUndefined();
      expect(figure, figure.key).not.toHaveProperty("link");
    }
  });

  it("carries every figure of the year, saying whose record it is and when it was printed", async () => {
    const year = String(nowDate().getUTCFullYear());
    await signIn(["owner"]);
    const screen = figuresIn(
      await SafetyReportPage({
        params: Promise.resolve({ shopSlug: "blue-mantis" }),
        searchParams: Promise.resolve({ year }),
      }),
    );
    const tree = await printTree(["owner"], { year });
    expect(figuresIn(tree).map((figure) => figure.value)).toEqual(
      screen.map((figure) => figure.value),
    );
    const text = textIn(tree).join("\n").replace(/ /g, " ");
    expect(text).toMatch(/Blue Mantis[^\n]* · January 1 to [^\n]*, \d{4} · /);
    expect(text).toContain("Printed ");
    expect(text).toContain(year);
  });

  it("is the Reports gate: a diver-facing role goes back to Today", async () => {
    await expect(printTree(["crew"])).rejects.toBeInstanceOf(Redirected);
  });

  it("holds no link and no button", async () => {
    const tree = await printTree(["owner"]);
    const doors: string[] = [];
    walk(tree, (el) => {
      if (typeof el.type === "string" && ["a", "button"].includes(el.type)) doors.push(el.type);
    });
    expect(doors).toEqual([]);
  });
});
