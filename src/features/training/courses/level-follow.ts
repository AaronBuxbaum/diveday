import { and, asc, eq, gt } from "drizzle-orm";
import { listTripsReadiness } from "@/db/boarding/readiness";
import type { AppDb, AppTransaction } from "@/db/client";
import { recordTripActivity } from "@/db/platform/operations";
import { tripRequirements, trips } from "@/db/schema/index";
import type { CertificationLevel, ReadinessBlockerCode } from "@/lib/boarding/readiness";
import { higherCertificationLevel } from "@/lib/certifications/certification-levels";
import { nowDate } from "@/lib/time/clock";

const BELOW_LEVEL: ReadonlySet<ReadinessBlockerCode> = new Set<ReadinessBlockerCode>([
  "certification_missing",
  "certification_insufficient",
  "certification_not_yet",
]);

export function fallsBelowSessionLevel(codes: readonly ReadinessBlockerCode[]) {
  return codes.some((code) => BELOW_LEVEL.has(code));
}

type LevelChange = {
  shopId: string;
  courseId: string;
  actorPersonId: string;
  from: CertificationLevel | null;
  to: CertificationLevel | null;
};

function levelAfterCourseChange(
  sessionLevel: CertificationLevel | null,
  { from, to }: Pick<LevelChange, "from" | "to">,
): CertificationLevel | null {
  return sessionLevel === from ? to : higherCertificationLevel(sessionLevel, to);
}

export async function sessionsNotStartedFollowCourseLevel(tx: AppTransaction, change: LevelChange) {
  const { shopId, courseId, from, to } = change;
  if (from === to) return;
  const sessions = await tx
    .select({ tripId: trips.id, level: tripRequirements.minimumCertificationLevel })
    .from(trips)
    .innerJoin(
      tripRequirements,
      and(eq(tripRequirements.tripId, trips.id), eq(tripRequirements.shopId, shopId)),
    )
    .where(
      and(eq(trips.shopId, shopId), eq(trips.courseId, courseId), gt(trips.startsAt, nowDate())),
    );
  for (const session of sessions) {
    const level = levelAfterCourseChange(session.level, change);
    if (level === session.level) continue;
    await tx
      .update(tripRequirements)
      .set({ minimumCertificationLevel: level })
      .where(and(eq(tripRequirements.shopId, shopId), eq(tripRequirements.tripId, session.tripId)));
    await recordTripActivity(tx, {
      shopId,
      tripId: session.tripId,
      actorPersonId: change.actorPersonId,
      entry: {
        code: "session_level_followed_course",
        from: session.level ?? "none",
        to: level ?? "none",
      },
    });
  }
}

export type StudentBelowLevel = {
  bookingId: string;
  tripId: string;
  startsAt: Date;
  fullName: string;
};

export async function studentsBelowSessionLevel(
  db: AppDb,
  shopId: string,
  courseId: string,
): Promise<StudentBelowLevel[]> {
  const sessions = await db
    .select({ tripId: trips.id, startsAt: trips.startsAt })
    .from(trips)
    .where(
      and(eq(trips.shopId, shopId), eq(trips.courseId, courseId), gt(trips.startsAt, nowDate())),
    )
    .orderBy(asc(trips.startsAt), asc(trips.title), asc(trips.id));
  const startsAt = new Map(sessions.map((session) => [session.tripId, session.startsAt]));
  const roster = await listTripsReadiness(db, shopId, [...startsAt.keys()]);
  const below = roster.flatMap((row) => {
    const tripStartsAt = startsAt.get(row.booking.tripId);
    const short = fallsBelowSessionLevel(row.readiness.blockers.map((blocker) => blocker.code));
    return short && tripStartsAt
      ? [
          {
            bookingId: row.booking.id,
            tripId: row.booking.tripId,
            startsAt: tripStartsAt,
            fullName: row.person.fullName,
          },
        ]
      : [];
  });
  return below.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
}
