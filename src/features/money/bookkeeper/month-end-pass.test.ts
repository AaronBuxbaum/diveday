import { and, eq, isNull, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { capabilities, personRoles, shops } from "@/db/schema";
import type { Notification, NotificationProvider } from "@/lib/messages/notifications";
import { messageFor } from "@/lib/messages/notifications/render";
import { toEmail } from "@/lib/people/email";
import { mustExist } from "@/lib/platform/must-exist";
import { fileScopedShopContext, seededShopContext } from "@/test/db";
import { insertPerson, insertShop, insertUserAccount } from "@/test/rows";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { sendDueMonthEndEmails } from "./month-end-pass";
import {
  consumeBookkeeperConfirmation,
  issueBookkeeperConfirmation,
  readBookkeeper,
  recordBookkeeperDeliveryOutcome,
  resolveBookkeeperStopToken,
  setBookkeeper,
} from "./store";

// The window between the claim and the send is the files being built, so a
// test reaches into it there: the real builder runs, then the hook does what an
// owner or the bookkeeper does in those seconds.
const afterFilesBuilt = vi.hoisted((): { run: null | (() => Promise<void>) } => ({ run: null }));
vi.mock("./month-end-files", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./month-end-files")>();
  return {
    ...actual,
    monthEndFiles: async (...args: Parameters<typeof actual.monthEndFiles>) => {
      const files = await actual.monthEndFiles(...args);
      await afterFilesBuilt.run?.();
      return files;
    },
  };
});
beforeEach(() => {
  afterFilesBuilt.run = null;
});

/**
 * The month-end pass: one email per shop per month, with the three files, only to an address its
 * inbox confirmed, only while whoever set it can still export the shop's data (F1), with a line to
 * every owner on each send; a failed send gives the month back.
 */

const ctx = fileScopedShopContext();
const SECOND = new Date("2026-11-02T15:00:00Z");
const BOOKS = "books@example.com";
const ORIGIN = "https://diveday.example";

async function shopWithBookkeeper({ confirm = true, own = ctx } = {}) {
  const { db, shop } = own;
  await db
    .update(shops)
    .set({ isDemo: false, name: "Blue Mantis Divers", timezone: "America/New_York" })
    .where(eq(shops.id, shop.id));
  const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  const at = new Date("2026-10-20T15:00:00Z");
  await setBookkeeper(db, {
    shopId: shop.id,
    timeZone: "America/New_York",
    email: toEmail(BOOKS),
    personId: owner,
    now: at,
  });
  if (confirm) {
    const issued = await issueBookkeeperConfirmation(db, {
      shopId: shop.id,
      email: BOOKS,
      now: at,
    });
    await consumeBookkeeperConfirmation(db, { token: issued?.token ?? "", now: at });
  }
  return { db, shopId: shop.id, owner };
}

function capturing(result: "sent" | "failed" = "sent") {
  const sent: Notification[] = [];
  const provider: NotificationProvider = {
    async send(notification) {
      sent.push(notification);
      const ok = result === "sent" || notification.kind !== "bookkeeper_month_end";
      return ok
        ? { status: "sent", providerMessageId: `m-${sent.length}` }
        : { status: "failed", retryable: true, errorCode: "boom" };
    },
  };
  return { sent, provider };
}

const ofKind = <K extends Notification["kind"]>(sent: Notification[], kind: K) =>
  sent.filter((n): n is Extract<Notification, { kind: K }> => n.kind === kind);

describe("sendDueMonthEndEmails", () => {
  it("sends last month's three files once, from the shop's own 2nd, and tells every owner", async () => {
    const { db } = await shopWithBookkeeper();
    const { sent, provider } = capturing();

    // The 1st is not yet due.
    const first = await sendDueMonthEndEmails(db, {
      now: new Date("2026-11-01T15:00:00Z"),
      provider,
      origin: ORIGIN,
    });
    expect(first.due).toBe(0);

    const summary = await sendDueMonthEndEmails(db, { now: SECOND, provider, origin: ORIGIN });
    expect(summary).toMatchObject({ due: 1, sent: 1, failed: 0, setterLapsed: 0 });
    const [email] = ofKind(sent, "bookkeeper_month_end");
    if (!email) throw new Error("no month-end email");
    expect(email.to).toBe(BOOKS);
    expect(email.month).toBe("2026-10");
    expect(email.attachments.map((file) => file.fileName)).toEqual([
      expect.stringMatching(/^diveday-report-.*2026-10.*\.csv$/),
      expect.stringMatching(/^diveday-orders-.*-2026-10\.csv$/),
      expect.stringMatching(/^crew-sheet-.*-2026-10\.csv$/),
    ]);
    expect(messageFor(email).subject).toBe("October 2026 at Blue Mantis Divers: month-end files");
    // Its own stop link, from this month's claim (second-pass N1).
    expect(email.stopUrl).toMatch(new RegExp(`^${ORIGIN}/unsubscribe/[A-Za-z0-9_-]{40,}$`));

    // Each owner hears where the files went, in one line.
    const notices = ofKind(sent, "bookkeeper_notice");
    expect(notices.length).toBeGreaterThan(0);
    expect(notices[0]).toMatchObject({ event: "sent", email: BOOKS, month: "2026-10" });
    expect(messageFor(mustExist(notices[0], "the bookkeeper's notice")).text).toContain(
      "Month-end files for October 2026 sent to books@example.com.",
    );

    // A second pass that day finds the month sent.
    expect(
      await sendDueMonthEndEmails(db, { now: SECOND, provider, origin: ORIGIN }),
    ).toMatchObject({ due: 0 });
    expect(ofKind(sent, "bookkeeper_month_end")).toHaveLength(1);
  });

  it("waits for the shop's morning on the 2nd", async () => {
    const { db } = await shopWithBookkeeper();
    const { sent, provider } = capturing();
    const night = new Date("2026-11-02T09:00:00Z");
    expect(await sendDueMonthEndEmails(db, { now: night, provider, origin: ORIGIN })).toMatchObject(
      { due: 0, sent: 0 },
    );
    expect(sent).toEqual([]);
  });

  it("sends once when two passes run at the same moment", async () => {
    const { db } = await shopWithBookkeeper();
    const { sent, provider } = capturing();
    const pass = () => sendDueMonthEndEmails(db, { now: SECOND, provider, origin: ORIGIN });
    const [one, two] = await Promise.all([pass(), pass()]);
    expect(one.sent + two.sent).toBe(1);
    expect(ofKind(sent, "bookkeeper_month_end")).toHaveLength(1);
  });

  it("leaves only the newest delivered email's stop link working (ADR 20261016, N1)", async () => {
    const { db } = await shopWithBookkeeper();
    const { sent, provider } = capturing();
    await sendDueMonthEndEmails(db, { now: SECOND, provider, origin: ORIGIN });
    await sendDueMonthEndEmails(db, {
      now: new Date("2026-12-02T15:00:00Z"),
      provider,
      origin: ORIGIN,
    });
    const [october, november] = ofKind(sent, "bookkeeper_month_end").map(
      (email) => email.stopUrl.split("/unsubscribe/")[1] ?? "",
    );
    if (!october || !november) throw new Error("expected two month-end emails");
    expect(await resolveBookkeeperStopToken(db, october)).toBeNull();
    expect(await resolveBookkeeperStopToken(db, november)).toMatchObject({ alreadyStopped: false });
  });

  it("sends to an address whose inbox has not confirmed, with the stop link", async () => {
    const { db } = await shopWithBookkeeper({ confirm: false });
    const { sent, provider } = capturing();
    expect(
      await sendDueMonthEndEmails(db, { now: SECOND, provider, origin: ORIGIN }),
    ).toMatchObject({ due: 1, sent: 1 });
    expect(sent.some((notification) => notification.to === BOOKS)).toBe(true);
  });

  it("holds the files when whoever set the address can no longer export the shop's data", async () => {
    const { db, owner } = await shopWithBookkeeper();
    await db.delete(personRoles).where(eq(personRoles.personId, owner));
    const { sent, provider } = capturing();
    expect(
      await sendDueMonthEndEmails(db, { now: SECOND, provider, origin: ORIGIN }),
    ).toMatchObject({
      due: 1,
      sent: 0,
      setterLapsed: 1,
    });
    expect(sent).toEqual([]);
  });

  it("keeps the month once its files have gone, even when a later step fails", async () => {
    const own = await seededShopContext();
    const { db, shopId } = await shopWithBookkeeper({ own });
    const { sent, provider } = capturing();
    const breaking: NotificationProvider = {
      async send(notification) {
        const delivery = await provider.send(notification);
        await db.execute(
          sql`create function refuse_links() returns trigger language plpgsql as $$ begin raise exception 'lost the database'; end $$`,
        );
        await db.execute(
          sql`create trigger refuse_links before update or delete on capabilities for each statement execute function refuse_links()`,
        );
        return delivery;
      },
    };
    expect(
      await sendDueMonthEndEmails(db, { now: SECOND, provider: breaking, origin: ORIGIN }),
    ).toMatchObject({ sent: 1, failed: 1 });
    await db.execute(sql`drop function refuse_links() cascade`);
    const [row] = await db.select().from(shops).where(eq(shops.id, shopId));
    expect(row?.bookkeeperSentMonth).toBe("2026-10");
    await sendDueMonthEndEmails(db, {
      now: new Date("2026-11-03T15:00:00Z"),
      provider,
      origin: ORIGIN,
    });
    expect(ofKind(sent, "bookkeeper_month_end")).toHaveLength(1);
  });

  it("gives the month back when the send fails, so the next pass tries again", async () => {
    const { db, shopId } = await shopWithBookkeeper();
    const failing = capturing("failed");
    expect(
      await sendDueMonthEndEmails(db, { now: SECOND, provider: failing.provider, origin: ORIGIN }),
    ).toMatchObject({ due: 1, sent: 0, failed: 1 });
    const [row] = await db.select().from(shops).where(eq(shops.id, shopId));
    expect(row?.bookkeeperSentMonth).toBe("2026-09");

    const working = capturing();
    const retry = await sendDueMonthEndEmails(db, {
      now: new Date("2026-11-03T15:00:00Z"),
      provider: working.provider,
      origin: ORIGIN,
    });
    expect(retry.sent).toBe(1);
  });

  /**
   * **A send that never went out leaves no link of its own**.
   * The claim mints a stop link; when nothing can have been delivered the
   * pass withdraws that one, and only that one: the earlier month's email is
   * still in the bookkeeper's inbox. **A send that may have arrived keeps
   * its link** (final attacker review S2): a provider can accept a message
   * and still answer with an error, and the stranger at a mistyped address
   * who got the shop's files must be able to stop them.
   */
  async function failedNovember(how: "files" | "refused" | "throw" | "server_error") {
    const { db } = await shopWithBookkeeper();
    const first = capturing();
    await sendDueMonthEndEmails(db, { now: SECOND, provider: first.provider, origin: ORIGIN });
    const linkOf = (email: Notification | undefined) => {
      if (email?.kind !== "bookkeeper_month_end") throw new Error("expected the month-end mail");
      return email.stopUrl.split("/unsubscribe/")[1] ?? "";
    };
    const october = linkOf(ofKind(first.sent, "bookkeeper_month_end")[0]);

    const attempted: Notification[] = [];
    let november = "";
    if (how === "files") {
      afterFilesBuilt.run = async () => {
        throw new Error("files could not be built");
      };
    }
    const provider: NotificationProvider = {
      async send(notification) {
        attempted.push(notification);
        if (how === "throw") throw new Error("provider down");
        if (how === "refused") {
          return { status: "failed", retryable: false, httpStatus: 400, errorCode: "invalid" };
        }
        return { status: "failed", retryable: true, httpStatus: 503, errorCode: "boom" };
      },
    };
    const summary = await sendDueMonthEndEmails(db, {
      now: new Date("2026-12-02T15:00:00Z"),
      provider,
      origin: ORIGIN,
    });
    expect(summary).toMatchObject({ sent: 0, failed: 1 });
    if (how !== "files") {
      november = linkOf(ofKind(attempted, "bookkeeper_month_end")[0]);
      expect(november).not.toBe("");
    }
    expect(await resolveBookkeeperStopToken(db, october)).toMatchObject({ alreadyStopped: false });
    // Live stop links for this shop: October's, and November's only if kept.
    const live = await db
      .select({ id: capabilities.id })
      .from(capabilities)
      .where(
        and(
          eq(capabilities.shopId, ctx.shop.id),
          eq(capabilities.purpose, "bookkeeper_stop"),
          isNull(capabilities.revokedAt),
          isNull(capabilities.usedAt),
        ),
      );
    return { db, november, live: live.length };
  }

  describe.each([
    ["files that could not be built", "files"],
    ["a delivery the provider refused outright", "refused"],
  ] as const)("%s", (_name, how) => {
    it("withdraws the claim's own stop link and keeps the earlier month's", async () => {
      const { db, november, live } = await failedNovember(how);
      expect(live).toBe(1);
      if (november) expect(await resolveBookkeeperStopToken(db, november)).toBeNull();
    });
  });

  describe.each([
    ["a send that throws", "throw"],
    ["a provider error after which the email may have arrived", "server_error"],
  ] as const)("%s", (_name, how) => {
    it("keeps the claim's own stop link working, and the earlier month's", async () => {
      const { db, november, live } = await failedNovember(how);
      expect(live).toBe(2);
      expect(await resolveBookkeeperStopToken(db, november)).toMatchObject({
        alreadyStopped: false,
      });
    });
  });

  it("sends nothing when the address is cleared between the claim and the send (issue #3952)", async () => {
    const { db, shopId, owner } = await shopWithBookkeeper();
    const { sent, provider } = capturing();
    afterFilesBuilt.run = async () => {
      await setBookkeeper(db, {
        shopId,
        timeZone: "America/New_York",
        email: null,
        personId: owner,
        now: SECOND,
      });
    };
    const summary = await sendDueMonthEndEmails(db, { now: SECOND, provider, origin: ORIGIN });
    expect(summary).toMatchObject({ due: 1, sent: 0, failed: 0, skipped: 1 });
    expect(sent).toEqual([]);
    const [row] = await db.select().from(shops).where(eq(shops.id, shopId));
    expect(row?.bookkeeperEmail).toBeNull();
  });

  it("sends nothing to the old address when it is changed between the claim and the send", async () => {
    const { db, shopId, owner } = await shopWithBookkeeper();
    const { sent, provider } = capturing();
    afterFilesBuilt.run = async () => {
      await setBookkeeper(db, {
        shopId,
        timeZone: "America/New_York",
        email: toEmail("new@example.com"),
        personId: owner,
        now: SECOND,
      });
    };
    expect(
      await sendDueMonthEndEmails(db, { now: SECOND, provider, origin: ORIGIN }),
    ).toMatchObject({ sent: 0, failed: 0, skipped: 1 });
    expect(sent).toEqual([]);
    // The new address keeps what it was given: unconfirmed, month counted.
    const [row] = await db.select().from(shops).where(eq(shops.id, shopId));
    expect(row?.bookkeeperEmail).toBe("new@example.com");
  });
});

describe("a month-end send that bounced (issue #2798)", () => {
  const BOUNCED_AT = new Date("2026-11-02T15:05:00Z");

  async function sentOnce() {
    const setup = await shopWithBookkeeper();
    const { provider } = capturing();
    await sendDueMonthEndEmails(setup.db, { now: SECOND, provider, origin: ORIGIN });
    return setup;
  }

  const outcome = (
    db: Parameters<typeof recordBookkeeperDeliveryOutcome>[0],
    shopId: string,
    input: { outcome: "bounced" | "delivered"; at?: Date; recipient?: string },
    provider: NotificationProvider,
  ) =>
    recordBookkeeperDeliveryOutcome(db, {
      shopId,
      recipient: input.recipient ?? "Books@Example.com",
      outcome: input.outcome,
      at: input.at ?? BOUNCED_AT,
      origin: ORIGIN,
      provider,
    });

  it("is held on the shop and told to every owner once, naming the address", async () => {
    const { db, shopId } = await sentOnce();
    const { sent, provider } = capturing();
    expect(await outcome(db, shopId, { outcome: "bounced" }, provider)).toBe("bounced");
    expect((await readBookkeeper(db, shopId))?.bouncedAt).toEqual(BOUNCED_AT);
    const notices = ofKind(sent, "bookkeeper_notice");
    expect(notices.length).toBeGreaterThan(0);
    for (const notice of notices) {
      expect(notice).toMatchObject({ event: "bounced", email: BOOKS });
      // SES does not say which month's send bounced, so the notice names none.
      expect(notice.month).toBeUndefined();
      expect(messageFor(notice).subject).toContain(BOOKS);
    }
    expect(sent.filter((n) => n.kind !== "bookkeeper_notice")).toEqual([]);

    // SES saying it again tells nobody again.
    const again = capturing();
    expect(await outcome(db, shopId, { outcome: "bounced", at: SECOND }, again.provider)).toBe(
      "unchanged",
    );
    expect(again.sent).toEqual([]);
  });

  it("does not stop the next month's send, and a delivery after it clears it", async () => {
    const { db, shopId } = await sentOnce();
    const { provider } = capturing();
    await outcome(db, shopId, { outcome: "bounced" }, provider);
    const december = new Date("2026-12-02T15:00:00Z");
    const next = capturing();
    expect(
      await sendDueMonthEndEmails(db, { now: december, provider: next.provider, origin: ORIGIN }),
    ).toMatchObject({ sent: 1 });
    // A delivery older than the bounce is not the later send.
    expect(
      await outcome(
        db,
        shopId,
        { outcome: "delivered", at: new Date("2026-11-02T15:00:00Z") },
        provider,
      ),
    ).toBe("unchanged");
    expect(await outcome(db, shopId, { outcome: "delivered", at: december }, provider)).toBe(
      "cleared",
    );
    expect((await readBookkeeper(db, shopId))?.bouncedAt).toBeNull();
  });

  it("is cleared by a change of address, and never set for an address no longer on file", async () => {
    const { db, shopId, owner } = await sentOnce();
    const { sent, provider } = capturing();
    await outcome(db, shopId, { outcome: "bounced" }, provider);
    await setBookkeeper(db, {
      shopId,
      timeZone: "America/New_York",
      email: toEmail("fixed@example.com"),
      personId: owner,
      now: new Date("2026-11-03T15:00:00Z"),
    });
    expect((await readBookkeeper(db, shopId))?.bouncedAt).toBeNull();
    sent.length = 0;
    // The old address bouncing late is about an address the shop no longer names.
    expect(await outcome(db, shopId, { outcome: "bounced" }, provider)).toBe("unchanged");
    expect((await readBookkeeper(db, shopId))?.bouncedAt).toBeNull();
    expect(sent).toEqual([]);
  });

  it("is cleared by the owner saving the same address again, as the notice asks", async () => {
    const { db, shopId, owner } = await sentOnce();
    const { provider } = capturing();
    await outcome(db, shopId, { outcome: "bounced" }, provider);
    const saved = await setBookkeeper(db, {
      shopId,
      timeZone: "America/New_York",
      email: toEmail(BOOKS),
      personId: owner,
      now: new Date("2026-11-03T15:00:00Z"),
    });
    expect(saved).toEqual({ change: "resaved", confirmed: true });
    expect((await readBookkeeper(db, shopId))?.bouncedAt).toBeNull();
  });

  it("leaves another real shop naming the same address untouched, and both keep sending", async () => {
    const { db, shopId } = await sentOnce();
    const other = await insertShop(db, {
      name: "Coral Ledge Divers",
      slug: "coral-ledge-bounce",
      timezone: "America/New_York",
      isDemo: false,
    });
    const otherOwner = await insertPerson(db, other.id, {
      fullName: "Coral Owner",
      roles: ["owner"],
    });
    await insertUserAccount(db, otherOwner.id, { email: "owner@coral-ledge.example" });
    const setAt = new Date("2026-10-20T15:00:00Z");
    await setBookkeeper(db, {
      shopId: other.id,
      timeZone: "America/New_York",
      email: toEmail(BOOKS),
      personId: otherOwner.id,
      now: setAt,
    });
    const issued = await issueBookkeeperConfirmation(db, {
      shopId: other.id,
      email: BOOKS,
      now: setAt,
    });
    await consumeBookkeeperConfirmation(db, {
      token: issued?.token ?? "",
      now: setAt,
    });

    const { sent, provider } = capturing();
    await outcome(db, shopId, { outcome: "bounced" }, provider);
    expect((await readBookkeeper(db, shopId))?.bouncedAt).toEqual(BOUNCED_AT);
    expect((await readBookkeeper(db, other.id))?.bouncedAt).toBeNull();
    const bouncedNotices = ofKind(sent, "bookkeeper_notice");
    expect(bouncedNotices.length).toBeGreaterThan(0);
    expect(bouncedNotices.every((notice) => notice.shopId === shopId)).toBe(true);

    const december = capturing();
    expect(
      await sendDueMonthEndEmails(db, {
        now: new Date("2026-12-02T15:00:00Z"),
        provider: december.provider,
        origin: ORIGIN,
      }),
    ).toMatchObject({ sent: 2, failed: 0 });
    expect(
      ofKind(december.sent, "bookkeeper_month_end")
        .map((email) => email.shopId)
        .sort(),
    ).toEqual([shopId, other.id].sort());
  });

  it("is never set on another shop that names the same address", async () => {
    const { db, shopId } = await sentOnce();
    const { provider } = capturing();
    const otherShop = "3f2504e0-4f89-41d3-9a0c-0305e82c3302";
    expect(await outcome(db, otherShop, { outcome: "bounced" }, provider)).toBe("unchanged");
    expect((await readBookkeeper(db, shopId))?.bouncedAt).toBeNull();
  });
});
