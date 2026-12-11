import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { diveSites, mediaDeletionAttempts, peopleWithRemoved, shops } from "@/db/schema";
import { dbNowPlus, fileScopedShopContext } from "@/test/db";
import {
  queueAndAttemptMediaDeletion,
  queueMediaDeletion,
  resolveMediaDeletion,
  retryMediaDeletion,
  retryPendingMediaDeletions,
} from "./media-deletions";
import { listUnfinished } from "./unfinished";

const ok = async () => ({ ok: true as const });
const failing = async () => ({ ok: false as const, error: "blob delete failed: 500" });

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`); nothing here commits or races.
const ctx = fileScopedShopContext();

describe("queueMediaDeletion (managed-URL guard, CR-012 review finding)", () => {
  it("skips queuing a URL that was never actually stored by this seam", async () => {
    const { db, shop } = ctx;
    // A bundled template asset (src/content/course-templates.ts's bundledImage())
    // or a legacy pasted external URL — the provider has never heard of
    // either, so queuing a delete for one could never resolve, ever.
    const bundled = await queueMediaDeletion(db, {
      shopId: shop.id,
      kind: "course_photo",
      url: "/dive-sites/reef.jpg",
    });
    const external = await queueMediaDeletion(db, {
      shopId: shop.id,
      kind: "course_photo",
      url: "https://example.com/photo.jpg",
    });
    expect(bundled).toBeNull();
    expect(external).toBeNull();
    expect(
      await listUnfinished(db, shop.id, "media_deletion", { olderThan: await dbNowPlus(db, 1000) }),
    ).toEqual([]);
  });

  it("still queues a genuine Blob URL", async () => {
    const { db, shop } = ctx;
    const attempt = await queueMediaDeletion(db, {
      shopId: shop.id,
      kind: "course_photo",
      url: "https://diveday-media.s3.us-east-1.amazonaws.com/courses/real.jpg",
    });
    expect(attempt).not.toBeNull();
  });
});

describe("queueMediaDeletion / resolveMediaDeletion", () => {
  it("is durable before the delete call, then records how it resolved", async () => {
    const { db, shop } = ctx;
    const attempt = await queueMediaDeletion(db, {
      shopId: shop.id,
      kind: "recap_photo",
      url: "https://diveday-media.s3.us-east-1.amazonaws.com/recap/a.jpg",
    });
    if (!attempt) throw new Error("setup: expected a queued attempt");
    expect(attempt.status).toBe("pending");
    expect(attempt.resolvedAt).toBeNull();

    await resolveMediaDeletion(db, attempt.id, { status: "succeeded" });
    const [row] = await db
      .select()
      .from(mediaDeletionAttempts)
      .where(eq(mediaDeletionAttempts.id, attempt.id));
    expect(row?.status).toBe("succeeded");
    expect(row?.resolvedAt).not.toBeNull();
  });

  it("leaves a failed attempt unresolved (retryable), with the error recorded", async () => {
    const { db, shop } = ctx;
    const attempt = await queueMediaDeletion(db, {
      shopId: shop.id,
      kind: "course_photo",
      url: "https://diveday-media.s3.us-east-1.amazonaws.com/courses/a.jpg",
    });
    if (!attempt) throw new Error("setup: expected a queued attempt");
    await resolveMediaDeletion(db, attempt.id, { status: "failed", error: "network error" });
    const [row] = await db
      .select()
      .from(mediaDeletionAttempts)
      .where(eq(mediaDeletionAttempts.id, attempt.id));
    expect(row?.status).toBe("failed");
    expect(row?.lastError).toBe("network error");
    expect(row?.resolvedAt).toBeNull();
    expect(row?.attempts).toBe(1);
  });
});

describe("queueAndAttemptMediaDeletion", () => {
  it("resolves succeeded on the common path", async () => {
    const { db, shop } = ctx;
    await queueAndAttemptMediaDeletion(
      db,
      {
        shopId: shop.id,
        kind: "recap_photo",
        url: "https://diveday-media.s3.us-east-1.amazonaws.com/recap/b.jpg",
      },
      ok,
    );
    const pending = await listUnfinished(db, shop.id, "media_deletion", {
      olderThan: await dbNowPlus(db, 1000),
    });
    expect(pending).toEqual([]);
  });

  it("leaves a failed delete pending and owner-visible rather than swallowing it", async () => {
    const { db, shop } = ctx;
    await queueAndAttemptMediaDeletion(
      db,
      {
        shopId: shop.id,
        kind: "recap_photo",
        url: "https://diveday-media.s3.us-east-1.amazonaws.com/recap/c.jpg",
      },
      failing,
    );
    const pending = await listUnfinished(db, shop.id, "media_deletion", {
      olderThan: await dbNowPlus(db, 1000),
    });
    expect(pending).toHaveLength(1);
    expect(pending[0]?.status).toBe("failed");
    expect(pending[0]?.lastError).toContain("blob delete failed");
  });

  it("never calls the delete function for a URL that was never actually stored", async () => {
    const { db, shop } = ctx;
    let called = false;
    await queueAndAttemptMediaDeletion(
      db,
      { shopId: shop.id, kind: "course_photo", url: "/dive-sites/reef.jpg" },
      async () => {
        called = true;
        return { ok: true };
      },
    );
    expect(called).toBe(false);
    expect(
      await listUnfinished(db, shop.id, "media_deletion", { olderThan: await dbNowPlus(db, 1000) }),
    ).toEqual([]);
  });
});

describe("unfinished media deletions", () => {
  it("surfaces a pending row that has sat unresolved past the staleness window", async () => {
    const { db, shop } = ctx;
    await queueMediaDeletion(db, {
      shopId: shop.id,
      kind: "course_photo",
      url: "https://diveday-media.s3.us-east-1.amazonaws.com/courses/stuck.jpg",
    });
    // Not yet old enough to count as stuck — the process could still be mid-attempt.
    expect(await listUnfinished(db, shop.id, "media_deletion", { olderThan: new Date(0) })).toEqual(
      [],
    );
    // …and a bound just past the write does surface it. Measured on the
    // *database's* clock, which is what stamped `created_at` (a `defaultNow()`
    // column the app clock cannot freeze) — see `dbNow` in src/test/db.ts.
    const pending = await listUnfinished(db, shop.id, "media_deletion", {
      olderThan: await dbNowPlus(db, 1000),
    });
    expect(pending).toHaveLength(1);
    expect(pending[0]?.status).toBe("pending");
  });

  it("does not surface a succeeded deletion", async () => {
    const { db, shop } = ctx;
    await queueAndAttemptMediaDeletion(
      db,
      {
        shopId: shop.id,
        kind: "recap_photo",
        url: "https://diveday-media.s3.us-east-1.amazonaws.com/recap/d.jpg",
      },
      ok,
    );
    expect(
      await listUnfinished(db, shop.id, "media_deletion", { olderThan: await dbNowPlus(db, 1000) }),
    ).toEqual([]);
  });

  it("scopes to the requesting shop", async () => {
    const { db, shop } = ctx;
    const [otherShop] = await db
      .insert(shops)
      .values({ name: "Other Shop", slug: "other-shop-media-deletions-test", timezone: "UTC" })
      .returning();
    if (!otherShop) throw new Error("second shop insert failed");
    await queueMediaDeletion(db, {
      shopId: otherShop.id,
      kind: "recap_photo",
      url: "https://diveday-media.s3.us-east-1.amazonaws.com/recap/e.jpg",
    });
    expect(
      await listUnfinished(db, shop.id, "media_deletion", { olderThan: await dbNowPlus(db, 1000) }),
    ).toEqual([]);
  });
});

describe("retryMediaDeletion", () => {
  it("retries a failed attempt and resolves it on success", async () => {
    const { db, shop } = ctx;
    await queueAndAttemptMediaDeletion(
      db,
      {
        shopId: shop.id,
        kind: "recap_photo",
        url: "https://diveday-media.s3.us-east-1.amazonaws.com/recap/f.jpg",
      },
      failing,
    );
    const [stuck] = await listUnfinished(db, shop.id, "media_deletion", {
      olderThan: await dbNowPlus(db, 1000),
    });
    if (!stuck) throw new Error("setup: expected a stuck attempt");

    expect(await retryMediaDeletion(db, shop.id, stuck.id, ok)).toBe(true);
    expect(
      await listUnfinished(db, shop.id, "media_deletion", { olderThan: await dbNowPlus(db, 1000) }),
    ).toEqual([]);
  });

  it("does not retry another shop's attempt", async () => {
    const { db, shop } = ctx;
    const [otherShop] = await db
      .insert(shops)
      .values({ name: "Other Shop 2", slug: "other-shop-media-deletions-test-2", timezone: "UTC" })
      .returning();
    if (!otherShop) throw new Error("second shop insert failed");
    const attempt = await queueMediaDeletion(db, {
      shopId: otherShop.id,
      kind: "recap_photo",
      url: "https://diveday-media.s3.us-east-1.amazonaws.com/recap/g.jpg",
    });
    if (!attempt) throw new Error("setup: expected a queued attempt");
    expect(await retryMediaDeletion(db, shop.id, attempt.id, ok)).toBe(false);
  });

  it("returns false for an already-succeeded attempt rather than re-deleting", async () => {
    const { db, shop } = ctx;
    const attempt = await queueMediaDeletion(db, {
      shopId: shop.id,
      kind: "recap_photo",
      url: "https://diveday-media.s3.us-east-1.amazonaws.com/recap/h.jpg",
    });
    if (!attempt) throw new Error("setup: expected a queued attempt");
    await resolveMediaDeletion(db, attempt.id, { status: "succeeded" });
    let called = false;
    expect(
      await retryMediaDeletion(db, shop.id, attempt.id, async () => {
        called = true;
        return { ok: true };
      }),
    ).toBe(false);
    expect(called).toBe(false);
  });
});

describe("retryPendingMediaDeletions (bounded orphan cleanup)", () => {
  it("retries every stuck attempt across shops, up to the bound", async () => {
    const { db, shop } = ctx;
    await queueAndAttemptMediaDeletion(
      db,
      {
        shopId: shop.id,
        kind: "recap_photo",
        url: "https://diveday-media.s3.us-east-1.amazonaws.com/recap/i.jpg",
      },
      failing,
    );
    await queueAndAttemptMediaDeletion(
      db,
      {
        shopId: shop.id,
        kind: "course_photo",
        url: "https://diveday-media.s3.us-east-1.amazonaws.com/courses/j.jpg",
      },
      failing,
    );
    const result = await retryPendingMediaDeletions(db, 50, await dbNowPlus(db, 1000), ok);
    expect(result).toEqual({ attempted: 2, succeeded: 2 });
    expect(
      await listUnfinished(db, shop.id, "media_deletion", { olderThan: await dbNowPlus(db, 1000) }),
    ).toEqual([]);
  });

  it("respects the bound instead of retrying an unbounded batch", async () => {
    const { db, shop } = ctx;
    for (let i = 0; i < 3; i++) {
      await queueAndAttemptMediaDeletion(
        db,
        {
          shopId: shop.id,
          kind: "recap_photo",
          url: `https://diveday-media.s3.us-east-1.amazonaws.com/recap/bound-${i}.jpg`,
        },
        failing,
      );
    }
    const result = await retryPendingMediaDeletions(db, 2, await dbNowPlus(db, 1000), ok);
    expect(result.attempted).toBe(2);
    // One attempt was left untouched by the bounded run.
    expect(
      await listUnfinished(db, shop.id, "media_deletion", { olderThan: await dbNowPlus(db, 1000) }),
    ).toHaveLength(1);
  });

  it("leaves a still-failing attempt failed rather than losing track of it", async () => {
    const { db, shop } = ctx;
    await queueAndAttemptMediaDeletion(
      db,
      {
        shopId: shop.id,
        kind: "recap_photo",
        url: "https://diveday-media.s3.us-east-1.amazonaws.com/recap/k.jpg",
      },
      failing,
    );
    const result = await retryPendingMediaDeletions(db, 50, await dbNowPlus(db, 1000), failing);
    expect(result).toEqual({ attempted: 1, succeeded: 0 });
    expect(
      await listUnfinished(db, shop.id, "media_deletion", { olderThan: await dbNowPlus(db, 1000) }),
    ).toHaveLength(1);
  });
});

// The edit page reads a dive-site photo's holders before it queues
// the delete, so a copy or an import that lands a row naming the photo after
// that read must still keep it. The worker asks again just before deleting.
describe("a dive-site photo a site still holds", () => {
  const url = "https://diveday-media.s3.us-east-1.amazonaws.com/dive-sites/kept.jpg";

  it("survives the nightly retry when a site picked it up after the delete was queued", async () => {
    const { db, shop } = ctx;
    await queueAndAttemptMediaDeletion(
      db,
      { shopId: shop.id, kind: "dive_site_photo", url },
      failing,
    );
    await db.insert(diveSites).values({
      shopId: shop.id,
      name: "Copy",
      slug: "copy-2193",
      imageUrls: [url],
      deletedAt: new Date("2026-01-01T00:00:00.000Z"),
    });

    const deleteFn = vi.fn(ok);
    const result = await retryPendingMediaDeletions(db, 50, await dbNowPlus(db, 1000), deleteFn);
    expect(deleteFn).not.toHaveBeenCalled();
    expect(result.succeeded).toBe(0);
    expect(
      await db.select().from(mediaDeletionAttempts).where(eq(mediaDeletionAttempts.url, url)),
    ).toEqual([]);
  });

  it("is never deleted on the immediate attempt or an owner's retry while a site holds it", async () => {
    const { db, shop } = ctx;
    await db.insert(diveSites).values({
      shopId: shop.id,
      name: "Holder",
      slug: "holder-2193",
      routeImageUrl: url,
    });
    const deleteFn = vi.fn(ok);
    await queueAndAttemptMediaDeletion(
      db,
      { shopId: shop.id, kind: "dive_site_photo", url },
      deleteFn,
    );
    expect(deleteFn).not.toHaveBeenCalled();

    const [attempt] = await db
      .insert(mediaDeletionAttempts)
      .values({ shopId: shop.id, kind: "dive_site_photo", url, status: "failed" })
      .returning();
    if (!attempt) throw new Error("attempt insert failed");
    expect(await retryMediaDeletion(db, shop.id, attempt.id, deleteFn)).toBe(false);
    expect(deleteFn).not.toHaveBeenCalled();
  });

  it("is still deleted once no site holds it", async () => {
    const { db, shop } = ctx;
    const deleteFn = vi.fn(ok);
    await queueAndAttemptMediaDeletion(
      db,
      { shopId: shop.id, kind: "dive_site_photo", url },
      deleteFn,
    );
    expect(deleteFn).toHaveBeenCalledWith(url);
  });
});

describe("media version deletion policy", () => {
  it("persists irreversible erasure through a failed attempt and retry", async () => {
    const { db, shop } = ctx;
    const url = "https://diveday-media.s3.us-east-1.amazonaws.com/recap/erase.jpg";
    const remove = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: "outage" })
      .mockResolvedValueOnce({ ok: true });
    const attempt = await queueMediaDeletion(db, {
      shopId: shop.id,
      kind: "recap_photo",
      url,
      purgeVersions: true,
    });
    expect(attempt?.purgeVersions).toBe(true);
    if (!attempt) throw new Error("missing attempt");
    expect(await retryMediaDeletion(db, shop.id, attempt.id, remove)).toBe(false);
    expect(await retryMediaDeletion(db, shop.id, attempt.id, remove)).toBe(true);
    expect(remove.mock.calls).toEqual([
      [url, true],
      [url, true],
    ]);
  });
  it("ordinary removal remains recoverable", async () => {
    const { db, shop } = ctx;
    const attempt = await queueMediaDeletion(db, {
      shopId: shop.id,
      kind: "course_photo",
      url: "https://diveday-media.s3.us-east-1.amazonaws.com/courses/replaced.jpg",
    });
    expect(attempt?.purgeVersions).toBe(false);
  });
});

it("cannot let an old recoverable-delete response discharge a promoted erasure", async () => {
  const { db, shop } = ctx;
  const attempt = await queueMediaDeletion(db, {
    shopId: shop.id,
    kind: "recap_photo",
    url: "https://diveday-media.s3.us-east-1.amazonaws.com/recap/race.jpg",
  });
  if (!attempt) throw new Error("missing attempt");
  const remove = vi.fn(async () => {
    await db
      .update(mediaDeletionAttempts)
      .set({ purgeVersions: true, status: "pending" })
      .where(eq(mediaDeletionAttempts.id, attempt.id));
    return { ok: true as const };
  });
  expect(await retryMediaDeletion(db, shop.id, attempt.id, remove)).toBe(false);
  const [current] = await db
    .select()
    .from(mediaDeletionAttempts)
    .where(eq(mediaDeletionAttempts.id, attempt.id));
  expect(current).toMatchObject({ purgeVersions: true, status: "pending", resolvedAt: null });
});

it("attributes a delayed retirement to the authoritative merge survivor", async () => {
  const { db, shop } = ctx;
  const [survivor] = await db
    .insert(peopleWithRemoved)
    .values({ shopId: shop.id, fullName: "Survivor" })
    .returning();
  if (!survivor) throw new Error("missing survivor");
  const [shell] = await db
    .insert(peopleWithRemoved)
    .values({
      shopId: shop.id,
      fullName: "Merged source",
      mergedIntoPersonId: survivor.id,
      mergedAt: await dbNowPlus(db, 0),
      deletedAt: await dbNowPlus(db, 0),
      mergedByPersonId: survivor.id,
    })
    .returning();
  if (!shell) throw new Error("missing shell");
  const attempt = await queueMediaDeletion(db, {
    shopId: shop.id,
    personId: shell.id,
    kind: "recap_photo",
    url: "https://diveday-media.s3.us-east-1.amazonaws.com/recap/delayed.jpg",
  });
  expect(attempt).toMatchObject({ personId: survivor.id, purgeVersions: false });
});

it("follows a merge chain into an erased survivor and refuses cycles", async () => {
  const { db, shop } = ctx;
  const [survivor] = await db
    .insert(peopleWithRemoved)
    .values({
      shopId: shop.id,
      fullName: "Erased",
      anonymizedAt: await dbNowPlus(db, 0),
      deletedAt: await dbNowPlus(db, 0),
    })
    .returning();
  if (!survivor) throw new Error("missing survivor");
  const [middle] = await db
    .insert(peopleWithRemoved)
    .values({
      shopId: shop.id,
      fullName: "Middle",
      mergedIntoPersonId: survivor.id,
      mergedAt: await dbNowPlus(db, 0),
      deletedAt: await dbNowPlus(db, 0),
      mergedByPersonId: survivor.id,
    })
    .returning();
  if (!middle) throw new Error("missing middle");
  const [shell] = await db
    .insert(peopleWithRemoved)
    .values({
      shopId: shop.id,
      fullName: "Source",
      mergedIntoPersonId: middle.id,
      mergedAt: await dbNowPlus(db, 0),
      deletedAt: await dbNowPlus(db, 0),
      mergedByPersonId: survivor.id,
    })
    .returning();
  if (!shell) throw new Error("missing source");
  const input = {
    shopId: shop.id,
    personId: shell.id,
    kind: "recap_photo" as const,
    url: "https://diveday-media.s3.us-east-1.amazonaws.com/recap/late-erasure.jpg",
  };
  expect(await queueMediaDeletion(db, input)).toMatchObject({
    personId: survivor.id,
    purgeVersions: true,
  });
  await db
    .update(peopleWithRemoved)
    .set({
      mergedIntoPersonId: shell.id,
      mergedAt: await dbNowPlus(db, 0),
      mergedByPersonId: middle.id,
    })
    .where(eq(peopleWithRemoved.id, survivor.id));
  await expect(queueMediaDeletion(db, input)).rejects.toThrow(
    "media_deletion_subject_chain_invalid",
  );
});
