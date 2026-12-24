import { and, eq, isNull, or } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { freshEachTurn, inLongList } from "@/db/platform/query-helpers";
import { gearItems, gearServiceEvents, people, priorGearAssignments } from "@/db/schema/index";
import { nowDate } from "@/lib/time/clock";
import type { PreparedGearImport } from "./rules";

// length-ok: over the limit when the rule was set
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
      let [item] = await freshEachTurn(
        tx
          .select()
          .from(gearItems)
          .where(
            and(
              eq(gearItems.shopId, shopId),
              isNull(gearItems.deletedAt),
              eq(gearItems.label, row.label),
            ),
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
            label: row.label,
            size: row.size,
            serialNumber: row.serialNumber,
            brandModel: row.brandModel,
            purchasedOn: row.purchasedOn,
          })
          .returning();
        unitsCreated++;
      } else {
        unitsMatched++;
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
      if (item && row.servicedOn && row.serviceKind) {
        const existing = await freshEachTurn(
          tx
            .select({ id: gearServiceEvents.id })
            .from(gearServiceEvents)
            .where(
              and(
                eq(gearServiceEvents.shopId, shopId),
                eq(gearServiceEvents.gearItemId, item.id),
                eq(gearServiceEvents.kind, row.serviceKind),
                eq(gearServiceEvents.servicedOn, row.servicedOn),
                row.nextDueOn
                  ? eq(gearServiceEvents.nextDueOn, row.nextDueOn)
                  : isNull(gearServiceEvents.nextDueOn),
                row.note ? eq(gearServiceEvents.note, row.note) : isNull(gearServiceEvents.note),
              ),
            )
            .limit(1),
        );
        if (existing.length) {
          eventsSkipped++;
          result.issues.push("service_already_recorded");
        } else {
          await tx.insert(gearServiceEvents).values({
            shopId,
            gearItemId: item.id,
            kind: row.serviceKind,
            servicedOn: row.servicedOn,
            nextDueOn: row.nextDueOn,
            nextDueDives: row.nextDueDives,
            note: row.note,
            recordedByPersonId: importedByPersonId,
          });
          eventsAdded++;
        }
      }
      if (item && (row.personEmail || row.personName || row.assignedFrom || row.assignedUntil)) {
        const person = divers.find((diver) =>
          row.personEmail ? diver.email === row.personEmail : diver.fullName === row.personName,
        );
        if (
          !person ||
          !row.assignedFrom ||
          !row.assignedUntil ||
          row.issues.some((issue) => issue.includes("assignment"))
        ) {
          assignmentsUnmatched++;
          result.issues.push("assignment_unmatched_or_invalid");
        } else {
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
              gearItemId: item.id,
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
          if (inserted.length) assignmentsAdded++;
          else {
            assignmentsSkipped++;
            result.issues.push("assignment_already_recorded");
          }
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
