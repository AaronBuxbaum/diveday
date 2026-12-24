import { and, eq, isNotNull, type SQL, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { heldSendValues } from "@/db/messages/held-send-rows";
import { notificationSendQueue } from "@/db/schema";
import { type HeldSendPayload, heldSendPayloadSchema } from "@/lib/messages/held-sends";

/**
 * Held sends as a test reads them: the send-queue rows still
 * inside their hold, shaped like the `held_sends` row they used to be. A row
 * claimed, settled or undone is not here, which is what "the row is gone"
 * meant when the claim deleted it.
 */
export type HeldRow = {
  id: string;
  shopId: string;
  kind: string;
  payload: HeldSendPayload;
  actorPersonId: string | null;
  runAt: Date;
};

function intentOf(row: typeof notificationSendQueue.$inferSelect): HeldSendPayload {
  if (!row.intent) throw new Error(`queue row ${row.id} holds no send`);
  return heldSendPayloadSchema.parse(row.intent);
}

function heldWhere(match: { id?: string; shopId?: string; kind?: string }): SQL {
  const held = and(
    isNotNull(notificationSendQueue.intent),
    eq(notificationSendQueue.status, "queued"),
    match.id ? eq(notificationSendQueue.id, match.id) : undefined,
    match.shopId ? eq(notificationSendQueue.shopId, match.shopId) : undefined,
    match.kind ? sql`${notificationSendQueue.intent}->>'kind' = ${match.kind}` : undefined,
  );
  if (!held) throw new Error("a held-send match has no condition");
  return held;
}

export async function heldRows(
  db: DbExecutor,
  match: { id?: string; shopId?: string; kind?: string } = {},
): Promise<HeldRow[]> {
  const rows = await db.select().from(notificationSendQueue).where(heldWhere(match));
  return rows.map((row) => {
    const payload = intentOf(row);
    return {
      id: row.id,
      shopId: row.shopId,
      kind: payload.kind,
      payload,
      actorPersonId: row.actorPersonId,
      runAt: row.nextAttemptAt,
    };
  });
}

export async function deleteHeldRows(
  db: DbExecutor,
  match: { id?: string; shopId?: string; kind?: string },
): Promise<void> {
  await db.delete(notificationSendQueue).where(heldWhere(match));
}

export async function insertHeldRow(
  db: DbExecutor,
  input: { shopId: string; payload: HeldSendPayload; actorPersonId: string | null; runAt: Date },
): Promise<HeldRow> {
  const [row] = await db.insert(notificationSendQueue).values(heldSendValues(input)).returning();
  if (!row) throw new Error("held row was not written");
  const payload = intentOf(row);
  return {
    id: row.id,
    shopId: row.shopId,
    kind: payload.kind,
    payload,
    actorPersonId: row.actorPersonId,
    runAt: row.nextAttemptAt,
  };
}
