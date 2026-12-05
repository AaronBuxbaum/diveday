"use server";

import { after } from "next/server";
import { z } from "zod";
import { issueAccountToken } from "@/db/accounts/account-tokens";
import {
  changeStaffCredential,
  createStaffCredential,
  deleteStaffCredential,
  reviewStaffCredential,
  STAFF_CREDENTIAL_KINDS,
} from "@/db/accounts/staff-credentials";
import { getDb } from "@/db/client";
import { sendNotification } from "@/db/messages/notifications";
import { getShopById } from "@/db/shop-setup/shops";
import {
  cancelStaffInvite,
  getStaffRoles,
  inviteStaffMember,
  listShopStaff,
  removeStaffMember,
  restoreStaffMember,
  setStaffAccountStatus,
  setStaffEmergencyContact,
  setStaffLanguages,
  setStaffRoles,
} from "@/features/accounts/staff-accounts";
import { formValue, text } from "@/features/platform/form-parse";
import { defineAction, land, reasonNotice } from "@/features/platform/server-action";
import { toDiverLocale } from "@/i18n/settings";
import { staffTranslator } from "@/i18n/staff-messages";
import { staffRoleLabels } from "@/i18n/staff-role-labels";
import { inviteLinkPath } from "@/lib/accounts/account-tokens";
import { type Role, STAFF_ROLES } from "@/lib/accounts/authz";
import { RENEWAL_DATE_REQUIRED_KINDS } from "@/lib/crew-and-boats/crew-roles";
import { publicAppUrl } from "@/lib/messages/notifications";
import { COMMON_SPOKEN_LANGUAGES } from "@/lib/people/spoken-languages";
import { log } from "@/lib/platform/log";
import { checkRateLimit, RATE_LIMITS, rateLimitKey } from "@/lib/platform/rate-limit";
import { isValidCalendarDate } from "@/lib/time/calendar-date";
import { TEAM_GATE } from "../action-gates";

/**
 * An invite is an email to an address the staffer typed, so each kind of send
 * is bounded per staff member (`RATE_LIMITS.staffSendByActor`). Checked after
 * the gate and before anything is written or sent.
 */
async function withinInviteSendLimit(kind: "invite" | "invite-resend", personId: string) {
  const result = await checkRateLimit(
    rateLimitKey("staff-send", kind, personId),
    RATE_LIMITS.staffSendByActor,
  );
  return result.allowed;
}

/**
 * Every field the team forms post, each read as `FormData.get` read it, with
 * a `role_<role>` and `language_<code>` tick per option on the catch-all; each
 * action narrows what it reads itself.
 */
const teamForm = z
  .object({
    baseline: formValue(),
    credentialId: formValue(),
    emergencyContactName: text(),
    emergencyContactPhone: text(),
    fullName: text(),
    personId: text(),
    reviewNote: text(),
    roles: text(),
    status: formValue(),
    undo: formValue(),
    userAccountId: text(),
  })
  .catchall(formValue());

const UUID = z.string().uuid();

/**
 * A row id that is not a UUID cannot be on the roster, so it gets the answer a
 * missing row gets (`not-found`) rather than reaching a uuid column and
 * raising. A blank id keeps each action's own landing.
 */
function malformedId(...ids: string[]): boolean {
  return ids.some((id) => id !== "" && !UUID.safeParse(id).success);
}

function rolesFrom(fields: Record<string, unknown>): Role[] {
  return STAFF_ROLES.filter((role) => fields[`role_${role}`] === "on");
}

/** One set of roles as a value two requests can compare — order-free. */
function rolesKey(roles: readonly string[]): string {
  return [...roles].sort().join(",");
}

// No message arguments. A Zod message is a sentence in the language whoever
// typed the schema happened to speak, and `pnpm check:copy` cannot see a string
// literal passed as a validator argument — so one lands in the UI untranslated
// the first time a caller renders `error.issues[].message`. This schema fails
// with issue codes; the page turns a refusal into a `?notice=invite-invalid`
// and the staff bundle picks the words.
const inviteSchema = z.object({
  fullName: z.string().trim().min(1).max(120),
  email: z.string().trim().toLowerCase().pipe(z.email().max(150)),
});

/** Sends a staff invite email deferred past the response, matching onboardAction's pattern. */
async function sendInviteEmail(input: {
  userAccountId: string;
  shopId: string;
  shopName: string;
  to: string;
  locale: string;
  inviteeName: string;
  inviterName: string;
  roles: Role[];
  timezone: string;
}) {
  const origin = publicAppUrl();
  if (!origin) return;
  const issued = await issueAccountToken(await getDb(), {
    userAccountId: input.userAccountId,
    purpose: "invite",
  }).catch((error: unknown) => {
    // Without this line the invite silently never sends and the inviter has
    // no way to know — the page already told them it did.
    log("staff_invite.token_failed", "error", {
      userAccountId: input.userAccountId,
      errorCode: error instanceof Error ? error.name : "unknown_error",
    });
    return null;
  });
  if (!issued) return;
  after(async () => {
    await sendNotification(await getDb(), {
      kind: "staff_invite",
      userAccountId: input.userAccountId,
      tokenId: issued.tokenId,
      shopId: input.shopId,
      to: input.to,
      locale: toDiverLocale(input.locale),
      inviteeName: input.inviteeName,
      shopName: input.shopName,
      inviterName: input.inviterName,
      // In the invitee's language, the one the rest of the email is written in.
      roleLabels: staffRoleLabels(staffTranslator(input.locale), input.roles),
      inviteUrl: new URL(inviteLinkPath(issued.token), `${origin}/`).toString(),
      expiresAt: issued.expiresAt,
      timezone: input.timezone,
    }).catch(() => ({ status: "failed" as const }));
  });
}

export const inviteStaffAction = defineAction({
  gate: [TEAM_GATE],
  input: teamForm,
  async run({ db, shopId, personId, path, session }, fields) {
    const page = path("settings", "team");
    const parsed = inviteSchema.safeParse({ fullName: fields.fullName, email: fields.email });
    const roles = rolesFrom(fields);
    if (!parsed.success || roles.length === 0) return land(page, "invite-invalid");
    if (!(await withinInviteSendLimit("invite", personId))) return land(page, "send-limit");

    const shop = await getShopById(db, shopId);
    if (!shop) return land(page);
    const result = await inviteStaffMember(db, {
      shopId,
      fullName: parsed.data.fullName,
      email: parsed.data.email,
      roles,
    });

    if (!result.ok) {
      // Exhaustive by construction: a new refusal code cannot reach the page
      // wordless (the same discipline `SEAT_SURFACES.refusalNotice` uses).
      return land(
        page,
        {
          already_on_team: "invite-already-on-team",
          email_registered_elsewhere: "invite-email-taken",
          // The reserved demo namespace (ADR 20260803-demo-bypass-containment).
          email_reserved: "invite-email-reserved",
        }[result.reason] as
          | "invite-already-on-team"
          | "invite-email-taken"
          | "invite-email-reserved",
      );
    }

    await sendInviteEmail({
      userAccountId: result.userAccountId,
      shopId,
      shopName: shop.name,
      locale: shop.defaultLocale,
      to: parsed.data.email,
      inviteeName: parsed.data.fullName,
      inviterName:
        session.user.name ?? staffTranslator(shop.defaultLocale)("settings.team.unnamedInviter"),
      roles,
      timezone: shop.timezone,
    });

    return land(page, "invited");
  },
});

async function findTeamMember(shopId: string, userAccountId: string) {
  const staff = await listShopStaff(await getDb(), shopId);
  return staff.find((member) => member.userAccountId === userAccountId) ?? null;
}

export const resendInviteAction = defineAction({
  gate: [TEAM_GATE],
  input: teamForm,
  async run({ db, shopId, personId, path, session }, fields) {
    const page = path("settings", "team");
    if (malformedId(fields.userAccountId)) return land(page, "not-found");

    const member = await findTeamMember(shopId, fields.userAccountId);
    if (member?.accountStatus !== "invited") return land(page);
    if (!(await withinInviteSendLimit("invite-resend", personId))) return land(page, "send-limit");

    const shop = await getShopById(db, shopId);
    if (!shop) return land(page);

    await sendInviteEmail({
      userAccountId: member.userAccountId,
      shopId,
      shopName: shop.name,
      locale: shop.defaultLocale,
      to: member.email,
      inviteeName: member.fullName,
      inviterName:
        session.user.name ?? staffTranslator(shop.defaultLocale)("settings.team.unnamedInviter"),
      roles: member.roles,
      timezone: shop.timezone,
    });

    return land(page, "invite-resent");
  },
});

/**
 * **One teammate's roles, saved when their row's disclosure closes** — ADR
 * 20260827-the-shops-shelves, slice 9h. It replaced `saveAllStaffRolesAction`,
 * a page-level "Save changes" that walked the whole roster in one submit: an
 * all-or-nothing write nobody asked for (one row left blank refused every
 * other row's edit), and a second mental model beside the immediate
 * Enable/Disable/Delete already on each row.
 *
 * Every answer names the row it is about — `rolesFor`, plus the `#staff-<id>`
 * fragment — so a refusal lands beside the checkboxes that caused it and never
 * as a banner above a roster of eleven people. `priorRoles` carries the
 * pre-save roles back for the row's one-tap Undo; an undo's own save posts
 * `undo=1` and hands nothing back, because Undo is a single re-save and not a
 * chain to walk up.
 *
 * The write is guarded by the `baseline` the row was rendered with, so a close
 * — or an Undo left on screen while somebody else edited the same person —
 * refuses rather than reverts. See the comment at that check.
 *
 * Enable/Disable/Delete stay separate immediate actions below, exactly as they
 * were — they never waited for the retired button and do not wait for this.
 */
export const saveStaffRolesAction = defineAction({
  gate: [TEAM_GATE],
  input: teamForm,
  async run({ db, shopId, path }, fields) {
    const page = path("settings", "team");
    if (malformedId(fields.personId)) return land(page, "not-found");

    const personId = fields.personId;
    if (!personId) return land(page);
    const rowPath = `${page}#staff-${personId}`;

    const roles = rolesFrom(fields);
    if (roles.length === 0)
      return land(rowPath, "roles-invalid", { extra: { rolesFor: personId } });

    // Snapshotted before the write, and only the `STAFF_ROLES` subset — exactly
    // what `setStaffRoles` replaces, so an Undo hands back the same shape.
    const before = await getStaffRoles(db, shopId, personId);

    // The roles the row was rendered with, posted back by the disclosure (and by
    // its Undo). `setStaffRoles` is a delete-then-insert of the whole staff
    // subset, so without this a second writer's close silently reverts whatever
    // the first one added — the lost update the course editor already refuses
    // rather than performs (`ConflictGuardedForm`). The comparison
    // runs inside `setStaffRoles`, under the shop lock, so two closes from the
    // same baseline cannot both pass it.
    //
    // Absent means unchecked, and deliberately so: this is a concurrency guard,
    // not an authorization one — `TEAM_GATE` above is what a hand-made
    // post has to get past, and a caller who omits the field only forfeits being
    // told that somebody moved first.
    const baseline = fields.baseline;
    const base = { shopId, personId, roles };
    const result =
      typeof baseline === "string"
        ? await setStaffRoles(db, { ...base, baseline: baseline.split(",").filter(Boolean) })
        : await setStaffRoles(db, base);
    if (!result.ok) {
      return land(
        rowPath,
        result.reason === "roles_conflict" ? "roles-conflict" : reasonNotice(result.reason),
        { extra: { rolesFor: personId }, also: [page] },
      );
    }

    const isUndo = fields.undo === "1";
    const changed = rolesKey(before) !== rolesKey(roles);
    return land(rowPath, "changes-saved", {
      extra: {
        rolesFor: personId,
        priorRoles: isUndo || !changed ? undefined : before.join(","),
      },
    });
  },
});

/**
 * One staff member's emergency contact, from the team page.
 *
 * Behind the same `teamManagementBlock` gate as every other mutation here: an
 * emergency contact is personal data about a colleague, so it sits with role
 * and account management rather than being readable-and-writable by anyone who
 * can open the settings page.
 */
export const saveStaffEmergencyContactAction = defineAction({
  gate: [TEAM_GATE],
  input: teamForm,
  async run({ db, shopId, path }, fields) {
    const page = path("settings", "team");
    if (malformedId(fields.personId)) return land(page, "not-found");

    const personId = fields.personId;
    if (!personId) return land(page);

    const result = await setStaffEmergencyContact(db, {
      shopId,
      personId,
      name: fields.emergencyContactName,
      phone: fields.emergencyContactPhone,
    });
    // `contactFor` names the row that produced this, so the outcome renders in
    // that card's own action row rather than as a banner at the top of a page of
    // staff — the same routing the invite form's refusals already get, and what
    // docs/design/forms-and-controls.md asks of a form-level result.
    return land(
      `${page}#staff-${personId}`,
      result.ok ? "contact-saved" : reasonNotice(result.reason),
      { extra: { contactFor: personId } },
    );
  },
});

/**
 * One staff member's spoken languages, from the team page.
 * Behind `teamManagementBlock`, the same gate every other mutation here uses.
 */
export const saveStaffLanguagesAction = defineAction({
  gate: [TEAM_GATE],
  input: teamForm,
  async run({ db, shopId, path }, fields) {
    const page = path("settings", "team");
    if (malformedId(fields.personId)) return land(page, "not-found");

    const personId = fields.personId;
    if (!personId) return land(page);

    const languages = COMMON_SPOKEN_LANGUAGES.filter((code) => fields[`language_${code}`]);
    const saved = await setStaffLanguages(db, { shopId, personId, languages: [...languages] });
    return land(`${page}#staff-${personId}`, saved ? "languages-saved" : "not-found", {
      extra: { languagesFor: personId },
    });
  },
});

export const setStaffStatusAction = defineAction({
  gate: [TEAM_GATE],
  input: teamForm,
  async run({ db, shopId, path }, fields) {
    const page = path("settings", "team");
    if (malformedId(fields.personId, fields.userAccountId)) return land(page, "not-found");

    const { personId, userAccountId } = fields;
    const status = fields.status === "active" ? "active" : "disabled";
    if (!personId || !userAccountId) return land(page);

    const result = await setStaffAccountStatus(db, { shopId, personId, userAccountId, status });
    return land(
      page,
      result.ok ? (status === "active" ? "reactivated" : "disabled") : reasonNotice(result.reason),
    );
  },
});

export const removeStaffAction = defineAction({
  gate: [TEAM_GATE],
  input: teamForm,
  async run({ db, shopId, path }, fields) {
    const page = path("settings", "team");
    if (malformedId(fields.personId, fields.userAccountId)) return land(page, "not-found");

    const { personId, userAccountId, fullName } = fields;
    if (!personId || !userAccountId) return land(page);

    // Snapshotted before the strip below — a land-then-undo toast needs it to
    // hand back to `setStaffRoles` on restore (principle 7: stripping roles is
    // a purely reversible edit, not a send or a money-mover, so it gets an
    // Undo banner rather than a blocking confirm).
    const roles = await getStaffRoles(db, shopId, personId);
    const result = await removeStaffMember(db, { shopId, personId, userAccountId });
    if (!result.ok) return land(page, reasonNotice(result.reason));
    return land(page, "removed", {
      extra: {
        undoPersonId: personId,
        undoUserAccountId: userAccountId,
        undoRoles: roles.join(","),
        undoName: fullName,
      },
    });
  },
});

/**
 * Withdraws an invite nobody has accepted: the invitee leaves the team list, the
 * emailed link stops working, and the toast carries the Undo `removeStaffAction` carries.
 */
export const cancelInviteAction = defineAction({
  gate: [TEAM_GATE],
  input: teamForm,
  async run({ db, shopId, path }, fields) {
    const page = path("settings", "team");
    if (malformedId(fields.personId, fields.userAccountId)) return land(page, "not-found");

    const { personId, userAccountId } = fields;
    if (!personId || !userAccountId) return land(page);

    const roles = await getStaffRoles(db, shopId, personId);
    const result = await cancelStaffInvite(db, { shopId, personId, userAccountId });
    if (!result.ok) return land(page, reasonNotice(result.reason));
    return land(page, "invite-canceled", {
      extra: {
        undoPersonId: personId,
        undoUserAccountId: userAccountId,
        undoRoles: roles.join(","),
        undoName: fields.fullName,
      },
    });
  },
});

export const restoreStaffAction = defineAction({
  gate: [TEAM_GATE],
  input: teamForm,
  async run({ db, shopId, path }, fields) {
    const page = path("settings", "team");
    if (malformedId(fields.personId, fields.userAccountId)) return land(page, "not-found");

    const { personId, userAccountId } = fields;
    const roles = fields.roles
      .split(",")
      .filter((value): value is Role => (STAFF_ROLES as readonly string[]).includes(value));
    if (!personId || !userAccountId || roles.length === 0) return land(page);

    const result = await restoreStaffMember(db, { shopId, personId, userAccountId, roles });
    return land(
      page,
      !result.ok ? "restore-failed" : result.resendInvite ? "restored-resend-invite" : "restored",
    );
  },
});

/**
 * **Staff credentials** — ratings, insurance and first-aid cards with the date
 * each one renews. They lived on the Crew view of Schedule, which a shop can
 * now switch off (ADR 20261005-crew-schedule-is-a-setting); a rating's renewal
 * is a fact about the person whether or not the shop plans shifts, so they
 * live with the people, here. Owner/manager work, as before.
 */
const credentialSchema = z.object({
  personId: z.string().uuid(),
  kind: z.enum(STAFF_CREDENTIAL_KINDS),
  name: z.string().trim().min(1).max(160),
  issuingBody: z.string().trim().max(160),
  identifier: z.string().trim().max(120),
  issuedAt: z.string().refine((value) => value === "" || isValidCalendarDate(value)),
  renewsAt: z.string().refine((value) => value === "" || isValidCalendarDate(value)),
});

export const saveStaffCredentialAction = defineAction({
  gate: [TEAM_GATE],
  input: teamForm,
  async run({ db, shopId, path }, fields) {
    const page = path("settings", "team");
    const parsed = credentialSchema.safeParse(fields);
    if (!parsed.success) return land(page, "credential-invalid");
    if (RENEWAL_DATE_REQUIRED_KINDS.includes(parsed.data.kind) && !parsed.data.renewsAt) {
      return land(page, "credential-renewal-required");
    }
    const renewalOf = fields.renewalOf;
    const correctionOf = fields.correctionOf;
    if (renewalOf && correctionOf) return land(page, "credential-invalid");
    const credentialId = renewalOf || correctionOf;
    if (credentialId && !UUID.safeParse(credentialId).success) {
      return land(page, "credential-invalid");
    }
    const revision = z.string().regex(/^\d+$/).transform(Number).safeParse(fields.revision);
    if (credentialId && (!revision.success || !Number.isSafeInteger(revision.data))) {
      return land(page, "credential-invalid");
    }
    const input = {
      shopId,
      personId: parsed.data.personId,
      kind: parsed.data.kind,
      name: parsed.data.name,
      issuingBody: parsed.data.issuingBody || null,
      identifier: parsed.data.identifier || null,
      issuedAt: parsed.data.issuedAt || null,
      renewsAt: parsed.data.renewsAt || null,
    };
    const row =
      typeof credentialId === "string"
        ? await changeStaffCredential(db, {
            ...input,
            credentialId,
            expectedRevision: revision.success ? revision.data : -1,
            change: renewalOf ? "renewed" : "corrected",
          })
        : await createStaffCredential(db, input);
    return land(
      page,
      !row
        ? "credential-invalid"
        : renewalOf
          ? "credential-renewed"
          : correctionOf
            ? "credential-corrected"
            : "credential-saved",
      { extra: credentialId ? { credentialChangeFor: input.personId } : undefined },
    );
  },
});

export const reviewStaffCredentialAction = defineAction({
  gate: [TEAM_GATE],
  input: teamForm,
  async run({ db, shopId, personId, path }, fields) {
    const page = path("settings", "team");
    const id = UUID.safeParse(fields.credentialId);
    const status = z.enum(["pending", "verified"]).safeParse(fields.status);
    const revision = z.string().regex(/^\d+$/).transform(Number).safeParse(fields.revision);
    if (!id.success || !status.success || !revision.success || !Number.isSafeInteger(revision.data))
      return land(page, "credential-invalid");
    const row = await reviewStaffCredential(db, {
      shopId,
      credentialId: id.data,
      expectedRevision: revision.data,
      status: status.data,
      reviewNote: fields.reviewNote.trim().slice(0, 300) || null,
      reviewedByPersonId: personId,
    });
    return land(page, row ? "credential-reviewed" : "credential-invalid");
  },
});

export const deleteStaffCredentialAction = defineAction({
  gate: [TEAM_GATE],
  input: teamForm,
  async run({ db, shopId, personId, path }, fields) {
    const page = path("settings", "team");
    const id = UUID.safeParse(fields.credentialId);
    const revision = z.string().regex(/^\d+$/).transform(Number).safeParse(fields.revision);
    if (!id.success || !revision.success || !Number.isSafeInteger(revision.data))
      return land(page, "credential-invalid");
    const deleted = await deleteStaffCredential(db, shopId, id.data, personId, revision.data);
    return land(page, deleted ? "credential-deleted" : "credential-invalid");
  },
});
