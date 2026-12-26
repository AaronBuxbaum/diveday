"use server";

import { z } from "zod";
import {
  type CardSighting,
  type CertificationReviewRefusal,
  createCard,
  deleteCard,
  type LevelCardSighting,
  reviewCard,
  unreviewCard,
} from "@/db/boarding/readiness";
import { clearNoCertificationDeclaration } from "@/db/certifications/self-declared-cards";
import type { AppDb } from "@/db/client";
import { getShopPersonName } from "@/db/people/people";
import { certificationAgency, certificationLevel, diveSpecialty } from "@/db/schema";
import { recordJuniorCardStatus } from "@/features/certifications/certification-junior";
import { isDiverRemoved } from "@/features/people/divers";
import { formValue, readForm } from "@/features/platform/form-parse";
import { defineAction, defineAnswer, land } from "@/features/platform/server-action";
import { undoParams } from "@/features/platform/undo";
import {
  clearDrysuitExperienceSeen,
  type RecordDrysuitExperienceOutcome,
  recordDrysuitExperienceSeen,
} from "@/features/safety/drysuit-experience";
import { unreviewedCardState } from "@/lib/boarding/readiness";
import { CARD_KINDS } from "@/lib/certifications/card-kinds";
import { isPlausibleCardNumber } from "@/lib/certifications/card-number";
import { noticeUrl } from "@/lib/platform/staff-notices";
import { recordDrysuitGate } from "../diver-gates";
import { backTo, diverBound, requireDiverActionContext, successUrl } from "./action-helpers";
import { cardForm, cardIdFromForm } from "./card-form";

// Keep form values aligned with the database enum.
const agencySchema = z.enum(certificationAgency.enumValues);
// Sighting levels must use the same closed set as stored cards.
const levelSchema = z.enum(certificationLevel.enumValues);
/** Specialty cards exclude nitrox, which has its own table and gas gate. */
const specialtyOnlySchema = z.enum(diveSpecialty.enumValues);
// Capture and sighting share one plausibility bound because both can reach verified.
const cardNumberSchema = z.string().trim().max(120).refine(isPlausibleCardNumber);
/**
 * A staff-entered card sighting required before a diver's self-declared card can become verified.
 */
const sightingSchema = z.object({
  agency: agencySchema,
  identifier: cardNumberSchema,
});
/** A **level** card's sighting names the rung too. */
const levelSightingSchema = sightingSchema.extend({ level: levelSchema });

/**
 * Distinguish an implausible staff-entered number from a missing sighting so the form can name the
 * field.
 */
function sightedNumberRefused(formData: FormData): boolean {
  const fields = readForm(cardForm, formData);
  return (
    formData.has("sightedIdentifier") &&
    !cardNumberSchema.safeParse(fields.sightedIdentifier).success
  );
}

async function liveStaffName(db: AppDb, shopId: string, personId: string) {
  return (await getShopPersonName(db, shopId, personId)) ?? "staff";
}

export const addCardAction = defineAction({
  gate: "staff",
  bound: diverBound,
  input: cardForm,
  run: async (ctx, fields, rawPersonId) => {
    const context = await requireDiverActionContext(ctx, rawPersonId, "not-authorized-cards");
    const { base, db, staff, personId } = context;
    const card = fields.certification;
    const identifier = cardNumberSchema.safeParse(fields.identifier);
    const agency = agencySchema.safeParse(fields.agency);
    if (!identifier.success || !agency.success)
      return land(backTo(base, "card-not-added", "cards"));
    const common = {
      shopId: staff.user.shopId,
      personId,
      agency: agency.data,
      identifier: identifier.data,
    };
    // No card photo, anywhere in the model: a shop verifies a card by looking its
    // number up with the issuing agency, which is what "Mark certified" attests
    // to (ADR 20260804-card-evidence-is-the-number).
    let saved: unknown;
    if (card === "nitrox") {
      saved = await createCard(db, { ...common, kind: "nitrox" });
    } else if (card.startsWith("level:")) {
      const level = levelSchema.safeParse(card.slice("level:".length));
      if (!level.success) return land(backTo(base, "card-not-added", "cards"));
      saved = await createCard(db, { ...common, kind: "level", level: level.data });
    } else if (card.startsWith("specialty:")) {
      const specialty = specialtyOnlySchema.safeParse(card.slice("specialty:".length));
      if (!specialty.success) return land(backTo(base, "card-not-added", "cards"));
      saved = await createCard(db, {
        ...common,
        kind: "specialty",
        specialty: specialty.data,
      });
    } else {
      return land(backTo(base, "card-not-added", "cards"));
    }
    return land(backTo(base, saved ? "captured" : "card-not-added", "cards"));
  },
});

/** Record what this staff member saw on the card, not an agency-lookup inference. */
export const recordJuniorStatusAction = defineAction({
  gate: "staff",
  bound: diverBound,
  run: async (ctx, _input, personId) => {
    const context = await requireDiverActionContext(ctx, personId, "not-authorized-cards");
    const cardId = z.uuid().safeParse(ctx.form.get("certificationId"));
    const status = z.enum(["junior", "full"]).safeParse(ctx.form.get("juniorStatus"));
    if (!cardId.success || !status.success) return land(backTo(context.base, "invalid", "cards"));
    const result = await recordJuniorCardStatus(context.db, {
      shopId: context.staff.user.shopId,
      personId: context.personId,
      certificationId: cardId.data,
      byPersonId: context.staff.user.personId,
      juniorStatus: status.data,
    });
    return land(backTo(context.base, result.ok ? "captured" : "invalid", "cards"));
  },
});

/**
 * A self-declared card needs staff-entered agency and number, plus level for a
 * level card, before it can become verified.
 */
export const reviewAction = defineAction({
  gate: "staff",
  bound: diverBound,
  run: async (ctx, _input, rawPersonId) => {
    const context = await requireDiverActionContext(ctx, rawPersonId, "not-authorized-cards");
    const { base, db, staff } = context;
    // Give an implausible entered number a field-specific refusal before the
    // generic missing-sighting response; attach it to this card's form.
    if (sightedNumberRefused(ctx.form)) {
      return land(backTo(base, "card-number-implausible", "cards", cardIdFromForm(ctx.form)));
    }
    const certificationId = cardIdFromForm(ctx.form);
    // Only the sighting form posts these fields; absence is not a sighting.
    const sighting = levelSightingFromForm(ctx.form);
    const outcome = certificationId
      ? await reviewCard(db, {
          kind: "level",
          shopId: staff.user.shopId,
          certificationId,
          status: "verified",
          sighting,
          reviewedByPersonId: staff.user.personId,
        })
      : ({ ok: false, reason: "not_found" } as const);
    return land(await successUrl(context, reviewNotice(outcome), "cards", outcome.ok));
  },
});

/** Parse the staff-entered agency and number. */
function sightingFromForm(formData: FormData): CardSighting | undefined {
  const fields = readForm(cardForm, formData);
  if (!formData.has("sightedIdentifier")) return undefined;
  const parsed = sightingSchema.safeParse({
    agency: fields.sightedAgency,
    identifier: fields.sightedIdentifier,
  });
  return parsed.success ? parsed.data : undefined;
}

/** Parse the staff-entered level with the card sighting. */
function levelSightingFromForm(formData: FormData): LevelCardSighting | undefined {
  const fields = readForm(cardForm, formData);
  if (!formData.has("sightedIdentifier")) return undefined;
  const parsed = levelSightingSchema.safeParse({
    agency: fields.sightedAgency,
    identifier: fields.sightedIdentifier,
    level: fields.sightedLevel,
  });
  return parsed.success ? parsed.data : undefined;
}

function reviewNotice(
  outcome: { ok: true } | { ok: false; reason: CertificationReviewRefusal },
): string {
  if (outcome.ok) return "verified";
  if (outcome.reason === "card_sighting_required") return "card-sighting-required";
  if (outcome.reason === "duplicate_card") return "duplicate-card";
  return "invalid";
}

/** The one form a specialty and a nitrox card share says which it is. */
function listedCardKind(posted: unknown): "nitrox" | "specialty" {
  return posted === "nitrox" ? "nitrox" : "specialty";
}

export const reviewSpecialtyAction = defineAction({
  gate: "staff",
  bound: diverBound,
  input: cardForm,
  run: async (ctx, fields, rawPersonId) => {
    const context = await requireDiverActionContext(ctx, rawPersonId, "not-authorized-cards");
    const { base, db, staff } = context;
    // Give an implausible nitrox number a field-specific refusal; verification
    // opens the gas-fill gate.
    if (sightedNumberRefused(ctx.form)) {
      return land(backTo(base, "card-number-implausible", "cards", cardIdFromForm(ctx.form)));
    }
    const certificationId = cardIdFromForm(ctx.form);
    // Self-declared nitrox requires a physical-card sighting; specialty
    // verification controls depth, while nitrox verification controls gas fill.
    const outcome = certificationId
      ? await reviewCard(db, {
          kind: listedCardKind(fields.cardType),
          shopId: staff.user.shopId,
          certificationId,
          status: "verified",
          sighting: sightingFromForm(ctx.form),
          reviewedByPersonId: staff.user.personId,
        })
      : ({ ok: false, reason: "not_found" } as const);
    return land(await successUrl(context, reviewNotice(outcome), "cards", outcome.ok));
  },
});

/**
 * Clears only the assertion that no certification was declared; it never edits card rows or
 * verifies a card.
 */
export const clearNoCertificationAction = defineAction({
  gate: "staff",
  bound: diverBound,
  run: async (ctx, _input, rawPersonId) => {
    const context = await requireDiverActionContext(ctx, rawPersonId, "not-authorized-cards");
    const { base, db, staff, personId } = context;
    const cleared = await clearNoCertificationDeclaration(db, {
      shopId: staff.user.shopId,
      personId,
      byPersonId: staff.user.personId,
    });
    // The panel disappears after a clear, so report the outcome at page level.
    return land(
      backTo(base, cleared ? "no-certification-cleared" : "no-certification-nothing-to-clear"),
    );
  },
});

/** A staffer recording that they have seen this diver dive dry. */
const drysuitExperienceForm = z.object({ note: formValue() });

export const recordDrysuitExperienceAction = defineAction({
  gate: "staff",
  asks: recordDrysuitGate,
  bound: diverBound,
  input: drysuitExperienceForm,
  run: async (ctx, { note }, rawPersonId) => {
    const context = await requireDiverActionContext(ctx, rawPersonId, "not-authorized-cards");
    const { base, db, staff, personId } = context;
    if (await isDiverRemoved(db, staff.user.shopId, personId)) {
      return land(backTo(base, "drysuit-experience-not-recordable"));
    }
    if (!(await ctx.allowed())) return ctx.refuse(base);
    const outcome = await recordDrysuitExperienceSeen(db, {
      shopId: staff.user.shopId,
      personId,
      byPersonId: staff.user.personId,
      note: typeof note === "string" ? note : "",
    });
    return land(backTo(base, drysuitRecordNotice(outcome)));
  },
});

function drysuitRecordNotice(outcome: RecordDrysuitExperienceOutcome) {
  if (outcome.ok) return "drysuit-experience-recorded";
  switch (outcome.reason) {
    case "already_recorded":
      return "drysuit-experience-unchanged";
    case "not_authorized":
      return "drysuit-experience-not-authorized";
    case "note_required":
      return "drysuit-experience-note-required";
    case "not_found":
    case "self":
    case "not_recordable":
      return "drysuit-experience-not-recordable";
  }
}

/** Take a "seen diving dry" back; the advisory returns to the roster. */
export const clearDrysuitExperienceAction = defineAction({
  gate: "staff",
  bound: diverBound,
  run: async (ctx, _input, rawPersonId) => {
    const context = await requireDiverActionContext(ctx, rawPersonId, "not-authorized-cards");
    const { base, db, staff, personId } = context;
    const outcome = await clearDrysuitExperienceSeen(db, {
      shopId: staff.user.shopId,
      personId,
      byPersonId: staff.user.personId,
    });
    const notice = outcome.ok
      ? "drysuit-experience-cleared"
      : outcome.reason === "not_authorized"
        ? "drysuit-experience-not-authorized"
        : "drysuit-experience-unchanged";
    return land(backTo(base, notice));
  },
});

/**
 * Delete a level card. It is a soft-archive: the card leaves the diver's list and stops counting
 * toward readiness, but the row is kept for safety history (ADR 20260719-crud-archive-semantics).
 */
export const deleteCertificationAction = defineAction({
  gate: "staff",
  bound: diverBound,
  run: async (ctx, _input, rawPersonId) => {
    const context = await requireDiverActionContext(ctx, rawPersonId, "not-authorized-cards");
    const { base, db, staff, personId } = context;
    const certificationId = cardIdFromForm(ctx.form);
    const deleted = certificationId
      ? await deleteCard(db, {
          kind: "level",
          shopId: staff.user.shopId,
          certificationId,
          deletedByPersonId: staff.user.personId,
        })
      : false;
    const removedBy = deleted
      ? await liveStaffName(db, staff.user.shopId, staff.user.personId)
      : null;
    // Land-then-undo: the delete happens now, and the toast on the next render
    // carries the id + type so a single tap restores it (no confirm dialog).
    return land(
      deleted && certificationId
        ? noticeUrl(base, "card-deleted", {
            ...undoParams({
              undo: "diver-card",
              undoPerson: personId,
              undoCard: certificationId,
              cardType: "level",
            }),
            by: removedBy ?? undefined,
          })
        : backTo(base, "invalid", "cards"),
    );
  },
});

/** Delete a specialty or nitrox card (soft-archive; dispatched by the hidden `cardType`). */
export const deleteSpecialtyAction = defineAction({
  gate: "staff",
  bound: diverBound,
  input: cardForm,
  run: async (ctx, fields, rawPersonId) => {
    const context = await requireDiverActionContext(ctx, rawPersonId, "not-authorized-cards");
    const { base, db, staff, personId } = context;
    const certificationId = cardIdFromForm(ctx.form);
    const cardType = listedCardKind(fields.cardType);
    const deleted = certificationId
      ? await deleteCard(db, {
          kind: cardType,
          shopId: staff.user.shopId,
          certificationId,
          deletedByPersonId: staff.user.personId,
        })
      : false;
    const removedBy = deleted
      ? await liveStaffName(db, staff.user.shopId, staff.user.personId)
      : null;
    return land(
      deleted && certificationId
        ? noticeUrl(base, "card-deleted", {
            ...undoParams({
              undo: "diver-card",
              undoPerson: personId,
              undoCard: certificationId,
              cardType,
            }),
            by: removedBy ?? undefined,
          })
        : backTo(base, "invalid", "cards"),
    );
  },
});

const cardTypeSchema = z.enum(CARD_KINDS);
type CardType = z.infer<typeof cardTypeSchema>;

/** What the one-tap review did, for the control that posted it. */
export type MarkCertifiedResult =
  | null
  | {
      ok: true;
      /**
       * `certified` promoted a pending card; `confirmed` cleared an imported
       * card's gate; `undone` is the toast's own Undo landing.
       */
      effect: "certified" | "confirmed" | "undone";
      /**
       * The card to hand back to Undo — absent when this review cannot be taken back (see
       * `unreviewedCardState`), so a toast is never offered with an Undo the server would refuse.
       */
      undo?: {
        certificationId: string;
        cardType: CardType;
        /** The review this Undo reverses, as the ISO instant: a later review makes it stale. */
        reviewedAt: string;
      };
    }
  | { ok: false; reason: "invalid" | "sighting-required" | "duplicate-card" | "not-undoable" };

/** Row-local certification action. */
export const markCertifiedAction = defineAnswer({
  gate: "staff",
  bound: diverBound,
  input: cardForm,
  takes: "state",
  run: async (ctx, fields, rawPersonId): Promise<MarkCertifiedResult> => {
    const context = await requireDiverActionContext(ctx, rawPersonId, "not-authorized-cards");
    const { base, db, staff } = context;
    const certificationId = cardIdFromForm(ctx.form);
    const cardType = cardTypeSchema.safeParse(fields.cardType);
    if (!certificationId || !cardType.success) return { ok: false, reason: "invalid" };
    const input = { kind: cardType.data, shopId: staff.user.shopId, certificationId };

    if (fields.intent === "undo") {
      // Undo applies only to the review timestamp it was offered for.
      const offered = typeof fields.reviewedAt === "string" ? new Date(fields.reviewedAt) : null;
      if (!offered || Number.isNaN(offered.getTime())) {
        return { ok: false, reason: "not-undoable" };
      }
      const undone = await unreviewCard(db, { ...input, reviewedAt: offered });
      ctx.revalidate(base);
      return undone.ok ? { ok: true, effect: "undone" } : { ok: false, reason: "not-undoable" };
    }

    // No `sighting`: this action is the one-tap path only.
    const outcome = await reviewCard(db, {
      ...input,
      status: "verified",
      reviewedByPersonId: staff.user.personId,
    });
    ctx.revalidate(base);
    if (!outcome.ok) {
      return {
        ok: false,
        reason:
          outcome.reason === "card_sighting_required"
            ? "sighting-required"
            : outcome.reason === "duplicate_card"
              ? "duplicate-card"
              : "invalid",
      };
    }
    const card = outcome.certification;
    return {
      ok: true,
      // Imported cards were already verified; this action confirms them.
      effect: card.importedAt ? "confirmed" : "certified",
      // Offer Undo only when the server reports the review is reversible.
      undo:
        unreviewedCardState(card).ok && card.reviewedAt
          ? { certificationId, cardType: cardType.data, reviewedAt: card.reviewedAt.toISOString() }
          : undefined,
    };
  },
});
