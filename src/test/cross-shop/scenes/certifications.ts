import { eq } from "drizzle-orm";
import { clearNoCertificationDeclaration } from "@/db/certifications/self-declared-cards";
import { peopleWithRemoved } from "@/db/schema";
import { call, type Scene, scene } from "../scene";

export const CERTIFICATIONS_SCENES: readonly Scene[] = [
  scene(
    (db, a) =>
      db
        .update(peopleWithRemoved)
        .set({
          noCertificationDeclaredAt: a.now,
          noCertificationClearedAt: null,
          noCertificationClearedByPersonId: null,
        })
        .where(eq(peopleWithRemoved.id, a.personId)),
    ({ shopId, staffId }, _arranged, a) => [
      call(clearNoCertificationDeclaration, {
        shopId,
        personId: a.personId,
        byPersonId: staffId,
      }),
    ],
  ),
];
