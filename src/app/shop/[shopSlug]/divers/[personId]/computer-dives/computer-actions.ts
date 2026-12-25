"use server";

import { notFound } from "next/navigation";
import { z } from "zod";
import {
  annotateComputerDive,
  commitComputerFiles,
  deleteComputerDive,
  exportComputerDiveSummaryCsv,
  exportComputerDives,
  previewComputerFiles,
  restoreComputerDive,
} from "@/features/after-the-dive/computer-dives";
import { recovered } from "@/features/platform/action-failure";
import { type ActionContext, defineAnswer } from "@/features/platform/server-action";
import { uuidParam } from "@/lib/platform/uuid";
import { exportComputerDivesGate } from "../../diver-gates";
import { diverBound } from "../action-helpers";

async function context(ctx: ActionContext, personId: string) {
  if (!uuidParam(personId)) notFound();
  // Switched off on the Features page: a hand-built post changes nothing.
  if (!(await ctx.shop()).computerDivesEnabled) notFound();
  return {
    db: ctx.db,
    scope: { shopId: ctx.shopId, actorPersonId: ctx.personId, personId },
  };
}

function refusable<Done>(action: string, shopId: string, work: () => Promise<Done>) {
  return recovered({ action, severity: "warn", shopId }, { ok: false as const }, work);
}

async function readFiles(data: FormData) {
  const entries = data.getAll("files");
  const files = entries.filter((entry) => entry instanceof File);
  if (
    !entries.length ||
    entries.length > 5 ||
    files.length !== entries.length ||
    files.some((file) => file.size > 2 * 1024 * 1024 || !file.size)
  )
    throw new Error("invalid_file");
  return Promise.all(
    files.map(async (file) => ({
      name: file.name,
      bytes: new Uint8Array(await file.arrayBuffer()),
    })),
  );
}

function readOptions(data: FormData) {
  const raw = data.get("importOptions");
  if (raw === null) return undefined;
  if (typeof raw !== "string" || raw.length > 8192) throw new Error("invalid_options");
  return JSON.parse(raw);
}

export const previewAction = defineAnswer({
  gate: "staff",
  bound: diverBound,
  run: async (ctx, _input, personId) => {
    const data = ctx.form;
    const { db, scope } = await context(ctx, personId);
    return refusable("computer_dives_preview", ctx.shopId, async () => {
      return {
        ok: true as const,
        value: await previewComputerFiles(db, scope, await readFiles(data), readOptions(data)),
      };
    });
  },
});

export const commitAction = defineAnswer({
  gate: "staff",
  bound: diverBound,
  run: async (ctx, _input, personId) => {
    const data = ctx.form;
    const { db, scope } = await context(ctx, personId);
    return refusable("computer_dives_commit", ctx.shopId, async () => {
      const selectedKeys = data
        .getAll("selected")
        .filter((key): key is string => typeof key === "string");
      const requestKey = data.get("requestKey");
      const confirmedPersonId = data.get("confirmedPersonId");
      const offsets = data.get("timeOffsets");
      if (
        typeof requestKey !== "string" ||
        typeof confirmedPersonId !== "string" ||
        typeof offsets !== "string" ||
        offsets.length > 20000
      )
        throw new Error("invalid_selection");
      const timeOffsets: Record<string, number | null> = JSON.parse(offsets);
      const value = await commitComputerFiles(db, scope, {
        files: await readFiles(data),
        selectedKeys,
        requestKey,
        confirmedPersonId,
        timeOffsets,
        options: readOptions(data),
      });
      ctx.revalidate(ctx.path("divers", personId, "computer-dives"));
      return { ok: true as const, value };
    });
  },
});

export const changeAction = defineAnswer({
  gate: "staff",
  bound: z.object({
    personId: z.string(),
    id: z.string(),
    intent: z.enum(["note", "delete", "restore"]),
    note: z.string(),
  }),
  run: async (ctx, _input, { personId, id, intent, note }) => {
    const { db, scope } = await context(ctx, personId);
    return refusable("computer_dives_change", ctx.shopId, async () => {
      if (!uuidParam(id)) throw new Error("not_found");
      if (intent === "note") await annotateComputerDive(db, scope, id, note);
      else if (intent === "delete") await deleteComputerDive(db, scope, id);
      else if (intent === "restore") await restoreComputerDive(db, scope, id);
      else throw new Error("invalid_selection");
      ctx.revalidate(ctx.path("divers", personId, "computer-dives"));
      return { ok: true as const };
    });
  },
});

export const exportAction = defineAnswer({
  gate: "staff",
  weighs: exportComputerDivesGate,
  bound: diverBound,
  run: async (ctx, _input, personId) => {
    const { db, scope } = await context(ctx, personId);
    if (!(await ctx.allowed())) return { ok: false as const };
    return refusable("computer_dives_export", ctx.shopId, async () => {
      return { ok: true as const, value: await exportComputerDives(db, scope) };
    });
  },
});

export const exportCsvAction = defineAnswer({
  gate: "staff",
  weighs: exportComputerDivesGate,
  bound: diverBound,
  run: async (ctx, _input, personId) => {
    const { db, scope } = await context(ctx, personId);
    if (!(await ctx.allowed())) return { ok: false as const };
    return refusable("computer_dives_export_csv", ctx.shopId, async () => {
      return { ok: true as const, value: await exportComputerDiveSummaryCsv(db, scope) };
    });
  },
});
