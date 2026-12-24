import { and, eq, isNull, or } from "drizzle-orm";
import type { AppDb, AppTransaction } from "@/db/client";
import { freshEachTurn, inLongList } from "@/db/platform/query-helpers";
import { gearItems, gearServiceEvents, people, priorGearAssignments } from "@/db/schema/index";
import { nowDate } from "@/lib/time/clock";
import type { PreparedGearImport } from "./rules";

type GearRow = PreparedGearImport["rows"][number];

/** The unit this row names, matched by label then serial number, created or refreshed. */
async function upsertImportedUnit(tx: AppTransaction, shopId: string, row: GearRow, label: string) {
  let [item] = await freshEachTurn(
    tx
      .select()
      .from(gearItems)
      .where(
        and(eq(gearItems.shopId, shopId), isNull(gearItems.deletedAt), eq(gearItems.label, label)),
      )
      .limit(1),
  );
  if (!item && row.serialNumber) {
    [item] = await freshEachTurn(
      tx
        .select()
        .from(gearItems)
        .where(
          and(
            eq(gearItems.shopId, shopId),
            isNull(gearItems.deletedAt),
            eq(gearItems.serialNumber, row.serialNumber),
          ),
        )
        .limit(1),
    );
  }
  if (!item) {
    [item] = await tx
      .insert(gearItems)
      .values({
        shopId,
        kind: row.kind ?? "other",
        label,
        size: row.size,
        serialNumber: row.serialNumber,
        brandModel: row.brandModel,
        purchasedOn: row.purchasedOn,
      })
      .returning();
    return { item, created: true };
  } else {
    [item] = await tx
      .update(gearItems)
      .set({
        kind: row.kind ?? item.kind,
        size: row.size ?? item.size,
        serialNumber: row.serialNumber ?? item.serialNumber,
        brandModel: row.brandModel ?? item.brandModel,
        purchasedOn: row.purchasedOn ?? item.purchasedOn,
        updatedAt: nowDate(),
      })
      .where(and(eq(gearItems.id, item.id), isNull(gearItems.deletedAt)))
      .returning();
  }
  return { item, created: false };
}

async function addImportedAssignment(
  tx: AppTransaction,
  shopId: string,
  row: GearRow,
  gearItemId: string,
  divers: readonly { id: string; email: string | null; fullName: string }[],
): Promise<"added" | "skipped" | "unmatched"> {
  const person = divers.find((diver) =>
    row.personEmail ? diver.email === row.personEmail : diver.fullName === row.personName,
  );
  if (
    !person ||
    !row.assignedFrom ||
    !row.assignedUntil ||
    row.issues.some((issue) => issue.includes("assignment"))
  ) {
    return "unmatched";
  }

  const dedupeKey =
    row.assignmentReference ??
    [row.assignedFrom, row.assignedUntil, row.assignmentStatus, row.assignmentNote]
      .filter(Boolean)
      .join("|");
  const inserted = await tx
    .insert(priorGearAssignments)
    .values({
      shopId,
      personId: person.id,
      gearItemId,
      assignedFrom: row.assignedFrom,
      assignedUntil: row.assignedUntil,
      statusLabel: row.assignmentStatus,
      sourceReference: row.assignmentReference,
      note: row.assignmentNote,
      dedupeKey,
      importedAt: nowDate(),
    })
    .onConflictDoNothing()
    .returning({ id: priorGearAssignments.id });
  return inserted.length ? "added" : "skipped";
}

/** False when this exact service record is already on the unit. */
async function addImportedService(
  tx: AppTransaction,
  input: {
    shopId: string;
    row: GearRow;
    gearItemId: string;
    kind: NonNullable<GearRow["serviceKind"]>;
    servicedOn: NonNullable<GearRow["servicedOn"]>;
    importedByPersonId: string;
  },
): Promise<boolean> {
  const { shopId, row, gearItemId, kind, servicedOn, importedByPersonId } = input;
  const existing = await freshEachTurn(
    tx
      .select({ id: gearServiceEvents.id })
      .from(gearServiceEvents)
      .where(
        and(
          eq(gearServiceEvents.shopId, shopId),
          eq(gearServiceEvents.gearItemId, gearItemId),
          eq(gearServiceEvents.kind, kind),
          eq(gearServiceEvents.servicedOn, servicedOn),
          row.nextDueOn
            ? eq(gearServiceEvents.nextDueOn, row.nextDueOn)
            : isNull(gearServiceEvents.nextDueOn),
          row.note ? eq(gearServiceEvents.note, row.note) : isNull(gearServiceEvents.note),
        ),
      )
      .limit(1),
  );
  if (existing.length) return false;

  await tx.insert(gearServiceEvents).values({
    shopId,
    gearItemId,
    kind: kind,
    servicedOn: servicedOn,
    nextDueOn: row.nextDueOn,
    nextDueDives: row.nextDueDives,
    note: row.note,
    recordedByPersonId: importedByPersonId,
  });
  return true;
}

export async function commitGearImport(
  db: AppDb,
  shopId: string,
  prepared: PreparedGearImport,
  importedByPersonId: string,
) {
  return db.transaction(async (tx) => {
    const emails = prepared.rows.flatMap((row) => row.personEmail || []);
    const names = prepared.rows.flatMap((row) => (row.personEmail ? [] : row.personName || []));
    const divers = await tx
      .select({ id: people.id, email: people.email, fullName: people.fullName })
      .from(people)
      .where(
        and(
          eq(people.shopId, shopId),
          or(inLongList(people.email, emails), inLongList(people.fullName, names)),
        ),
      );
    const rowResults: { rowNumber: number; issues: string[] }[] = [];
    let unitsCreated = 0;
    let unitsMatched = 0;
    let eventsAdded = 0;
    let eventsSkipped = 0;
    let assignmentsAdded = 0;
    let assignmentsSkipped = 0;
    let assignmentsUnmatched = 0;
    for (const row of prepared.rows) {
      const unitIssues = row.issues.filter((issue) => !issue.includes("assignment"));
      const result = { rowNumber: row.rowNumber, issues: [...row.issues] };
      rowResults.push(result);
      if (unitIssues.length > 0 || !row.label) continue;
      const { item, created } = await upsertImportedUnit(tx, shopId, row, row.label);
      if (created) unitsCreated++;
      else unitsMatched++;
      if (item && row.servicedOn && row.serviceKind) {
        const added = await addImportedService(tx, {
          shopId,
          row,
          gearItemId: item.id,
          kind: row.serviceKind,
          servicedOn: row.servicedOn,
          importedByPersonId,
        });
        if (added) eventsAdded++;
        else {
          eventsSkipped++;
          result.issues.push("service_already_recorded");
        }
      }
      if (item && (row.personEmail || row.personName || row.assignedFrom || row.assignedUntil)) {
        const outcome = await addImportedAssignment(tx, shopId, row, item.id, divers);
        if (outcome === "added") assignmentsAdded++;
        else if (outcome === "skipped") {
          assignmentsSkipped++;
          result.issues.push("assignment_already_recorded");
        } else {
          assignmentsUnmatched++;
          result.issues.push("assignment_unmatched_or_invalid");
        }
      }
    }
    return {
      rowResults,
      unitsCreated,
      unitsMatched,
      eventsAdded,
      eventsSkipped,
      assignmentsAdded,
      assignmentsSkipped,
      assignmentsUnmatched,
      rowsSkipped: prepared.rows.filter(
        (row) => row.issues.some((issue) => !issue.includes("assignment")) || !row.label,
      ).length,
    };
  });
}
