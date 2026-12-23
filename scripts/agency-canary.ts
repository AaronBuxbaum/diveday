// Do the agencies' public lookups still answer the extension? Loads the real extension in Chromium,
// checks one made-up diver against NAUI, SDI, GUE and CMAS, once each, and fails when an agency
// answers anything but "no record" (a page asking whether we are a person is left alone and said
// so, never got around) or its form is not the one in `agency-canary-forms.json`.
// Weekly, from `.github/workflows/agency-canary.yml`, whose last step files one `ci-red` issue.
//
//   pnpm exec tsx scripts/agency-canary.ts [--agency naui]

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, type Worker } from "@playwright/test";
import { judgeAgencyPage } from "@/lib/certifications/agency-check";
import { nowDate } from "@/lib/time/clock";
import recorded from "./agency-canary-forms.json" with { type: "json" };

export const CANARY_AGENCIES = ["naui", "sdi", "gue", "cmas"] as const;
export type CanaryAgency = (typeof CANARY_AGENCIES)[number];

const MADE_UP_DIVER = {
  firstName: "Zzcanary",
  lastName: "Divedaytest",
  birthDate: "1971-02-03",
};
const MADE_UP_CARD = "9999999999";

function madeUpDiver(agency: CanaryAgency) {
  return { ...MADE_UP_DIVER, cardNumber: agency === "gue" ? MADE_UP_CARD : null };
}

type Box = { tag: string; type: string; words: string };
export type PageForm = { path: string; boxes: Box[]; password: boolean; captcha: boolean };
export type CanaryReply = { ok: true; pageText: string } | { ok: false; reason: string };

export function formOf(shape: PageForm): PageForm {
  const { path, boxes, password, captcha } = shape;
  return { path, boxes, password, captcha };
}

const BOT_CHECK = /performing security verification|verifies you are not a bot/i;

export function asksIfHuman(reply: CanaryReply): boolean {
  return reply.ok ? BOT_CHECK.test(reply.pageText) : reply.reason === "captcha";
}

export function judgeCanary(input: {
  agency: CanaryAgency;
  reply: CanaryReply;
  form: PageForm | null;
  expected: PageForm | null;
  today: string;
}): string[] {
  const { agency, reply, form, expected, today } = input;
  const problems: string[] = [];
  if (!reply.ok && !asksIfHuman(reply))
    problems.push(`the extension could not check it: ${reply.reason}`);
  if (reply.ok && !asksIfHuman(reply)) {
    const { verdict } = judgeAgencyPage({
      agency,
      level: "open_water",
      ...madeUpDiver(agency),
      today,
      pageText: reply.pageText,
    });
    if (verdict !== "no_record") problems.push(`it answered ${verdict}, not no_record`);
  }
  if (!expected) problems.push("no form is recorded for it");
  else if (JSON.stringify(form) !== JSON.stringify(expected))
    problems.push("its form is not the recorded one");
  return problems;
}

type ExtensionWorker = typeof globalThis & {
  DiveDayCertCheck?: { AGENCIES: Record<string, unknown> };
  check?: (query: unknown, pages: unknown) => Promise<CanaryReply>;
  run?: (tabId: number, func: { name: string }, args?: unknown[]) => Promise<unknown>;
  shapeOf?: (tabId: number, spec: unknown, query: unknown) => Promise<PageForm | null>;
};

async function checkOnce(worker: Worker, agency: CanaryAgency) {
  return worker.evaluate(
    async ({ agency, diver }) => {
      const extension: ExtensionWorker = globalThis;
      const { check, run: original, shapeOf, DiveDayCertCheck } = extension;
      if (!check || !original || !shapeOf || !DiveDayCertCheck)
        throw new Error("the extension's worker did not load");
      const pages = DiveDayCertCheck.AGENCIES;
      const query = { agency, ...diver };
      const seen: { shape: PageForm | null } = { shape: null };
      extension.run = async (tabId, func, args) => {
        if (func.name === "fillAgencyForm") seen.shape = await shapeOf(tabId, pages[agency], query);
        return original(tabId, func, args);
      };
      try {
        const reply = await check(query, pages);
        return { reply, shape: seen.shape };
      } finally {
        extension.run = original;
      }
    },
    { agency, diver: madeUpDiver(agency) },
  );
}

async function main() {
  const asked = process.argv.indexOf("--agency");
  const only = asked >= 0 ? process.argv[asked + 1] : undefined;
  const agencies = CANARY_AGENCIES.filter((agency) => !only || agency === only);
  if (agencies.length === 0) throw new Error(`agency-canary: no public lookup for ${only}`);
  const extension = path.resolve("extension");
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "agency-canary-"));
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  const forms: Partial<Record<CanaryAgency, PageForm>> = {};
  const onRecord: Partial<Record<CanaryAgency, PageForm>> = recorded;
  let failed = false;
  try {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
    const today = nowDate().toISOString().slice(0, 10);
    for (const agency of agencies) {
      const { reply, shape } = await checkOnce(worker, agency);
      const form = shape && formOf(shape);
      if (form) forms[agency] = form;
      const expected = onRecord[agency] ?? null;
      const problems = judgeCanary({ agency, reply, form, expected, today });
      const answer = asksIfHuman(reply)
        ? "same form; its answer asked whether we are a person, so it was not read"
        : "no record, same form";
      failed ||= problems.length > 0;
      console.log(`${agency}: ${problems.length > 0 ? problems.join("; ") : answer}`);
    }
  } finally {
    await context.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
  if (!failed) return;
  console.log(`The forms as they are now:\n${JSON.stringify(forms, null, 2)}`);
  process.exitCode = 1;
}

if (process.argv[1]?.endsWith("agency-canary.ts")) {
  void main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
