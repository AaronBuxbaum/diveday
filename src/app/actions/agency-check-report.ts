"use server";

import { z } from "zod";
import { formValue } from "@/features/platform/form-parse";
import { defineAnswer } from "@/features/platform/server-action";
import { AGENCY_CHECKS } from "@/lib/certifications/agency-check";
import { agencyCheckReportContext, PAGE_SHAPE_LOG_EVENT } from "@/lib/certifications/page-shape";
import { log } from "@/lib/platform/log";
import { checkRateLimit, RATE_LIMITS, rateLimitKey } from "@/lib/platform/rate-limit";

/**
 * Why a check the extension could not finish ended, for DiveDay's log: the
 * agency, a fixed reason, the extension's version, and the page's shape in
 * form words only (`src/lib/certifications/page-shape.ts`). One line per failed check
 * (`agency_check.page_shape`), so the runbook can count an agency's failures
 * and read what its page looked like. A signed-out PADI check sends nothing:
 * that is the staffer's sign-in, not the page.
 *
 * Nothing is written to the database and nothing comes back. The shop comes
 * off the session; the post is refused by its contents, not answered, and
 * past a staffer's or a shop's hour's allowance it is dropped unread
 * (`RATE_LIMITS.agencyCheckReportByPerson`, `agencyCheckReportByShop`).
 */
const agencyCheckReportForm = z.object({
  agency: formValue(),
  reason: formValue(),
  version: formValue(),
  pageShape: formValue(),
});

export const reportAgencyCheckPageAction = defineAnswer({
  gate: "staff",
  input: agencyCheckReportForm,
  run: async ({ session }, form): Promise<void> => {
    const byPerson = await checkRateLimit(
      rateLimitKey("agency-check-report", "person", session.user.personId),
      RATE_LIMITS.agencyCheckReportByPerson,
    );
    if (!byPerson.allowed) return;
    const byShop = await checkRateLimit(
      rateLimitKey("agency-check-report", "shop", session.user.shopId),
      RATE_LIMITS.agencyCheckReportByShop,
    );
    if (!byShop.allowed) return;
    const context = agencyCheckReportContext(
      { ...form, pageShape: form.pageShape ?? "" },
      {
        agencies: Object.keys(AGENCY_CHECKS),
        reasons: ["fill_failed", "timeout", "tab_failed", "captcha", "page_changed", "unsupported"],
      },
    );
    if (!context) return;
    log(PAGE_SHAPE_LOG_EVENT, "warn", { shopId: session.user.shopId, ...context });
  },
});

const SAMPLE_RESULTS = ["passed", "failed", "not_listed", "no_answer"] as const;
const tryReportSchema = z.object({
  extension: z
    .string()
    .regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}$/)
    .nullable(),
  samples: z
    .record(
      z.string().regex(/^[a-z]{2,10}$/),
      z.object({
        result: z.enum(SAMPLE_RESULTS),
        hostAccess: z.boolean().optional(),
        missing: z
          .array(z.string().regex(/^[a-zA-Z]{1,20}$/))
          .max(10)
          .optional(),
        reason: z
          .string()
          .regex(/^[a-z_]{1,30}$/)
          .optional(),
      }),
    )
    .refine((samples) => Object.keys(samples).length <= 20),
  padi: z.enum(["signed_in", "signed_out", "no_tab", "no_access", "no_answer"]),
  browser: z.string().max(400),
});

/**
 * **"Send to DiveDay"** from Settings' card-check details: what the
 * extension's own steps came to in this browser (versions, each sample
 * lookup's result, PADI's sign-in state, the browser), logged as one
 * `cert_check.try_report` line with the shop off the session. The sample
 * diver is made up and no agency was searched, so nothing about a person is
 * in it. Dropped unread past a staffer's hour's allowance.
 */
export const sendCertCheckTryReportAction = defineAnswer({
  gate: "staff",
  takes: "args",
  input: z.tuple([z.string()]),
  invalid: () => ({ ok: false }),
  run: async ({ session }, [report]): Promise<{ ok: boolean }> => {
    const allowed = await checkRateLimit(
      rateLimitKey("cert-check-try", "person", session.user.personId),
      RATE_LIMITS.agencyCheckReportByPerson,
    );
    if (!allowed.allowed) return { ok: false };
    if (report.length > 20_000) return { ok: false };
    let parsed: z.infer<typeof tryReportSchema>;
    try {
      const result = tryReportSchema.safeParse(JSON.parse(report));
      if (!result.success) return { ok: false };
      parsed = result.data;
    } catch {
      return { ok: false };
    }
    // A log line holds flat values: each sample as `agency:result`, with what kept it from passing.
    const samples = Object.entries(parsed.samples)
      .map(([agency, sample]) =>
        [
          `${agency}:${sample.result}`,
          sample.hostAccess === false ? "blocked" : null,
          sample.missing?.length ? `missing=${sample.missing.join("+")}` : null,
          sample.reason ?? null,
        ]
          .filter(Boolean)
          .join(":"),
      )
      .join(" ");
    log("cert_check.try_report", "info", {
      shopId: session.user.shopId,
      extension: parsed.extension,
      padi: parsed.padi,
      browser: parsed.browser,
      samples,
    });
    return { ok: true };
  },
});
