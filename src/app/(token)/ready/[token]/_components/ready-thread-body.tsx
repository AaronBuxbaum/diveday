import type { AppDb } from "@/db/client";
import type { ReadyThreadData } from "@/features/boarding/ready-page";
import type { DiverTranslator } from "@/i18n/messages";
import type { DiverLocale } from "@/i18n/settings";
import { READINESS_BLOCKERS } from "@/lib/boarding/readiness";
import { partyIsAllSet } from "@/lib/boarding/thread-steps";
import { CourseNextStepNote } from "./CourseNextStepNote";
import { liveThreadSpine } from "./live-thread-spine";
import type { ReadyActionReads } from "./ready-date-actions";
import { ThreadSections } from "./ThreadSections";
import { readReadyThread } from "./thread-reads";

/**
 * The thread below the confirmation, as one promise the page hands to a
 * `<Suspense>` boundary rather than awaits (UX audit #5): a diver who has
 * just booked sees their seat confirmed while these reads are still in
 * flight. A Server Component renders a promise child as soon as it settles.
 * It reads nothing the masthead does not already hold authority for: the
 * same verified `bookingId`, the same shop scope.
 */
export async function readyThreadBody({
  db,
  token,
  bookingId,
  delivered,
  data,
  locale,
  t,
  search: { saved, pay, justBooked },
  diveDay,
  yourDays,
  reads: { partyClaimsPromise, groupClaimPromise },
}: {
  db: AppDb;
  token: string;
  bookingId: string;
  delivered: boolean;
  data: ReadyThreadData;
  locale: DiverLocale;
  t: DiverTranslator;
  search: { saved?: string; pay?: string; justBooked: boolean };
  diveDay: boolean;
  yourDays: React.ReactNode;
  reads: Pick<ReadyActionReads, "partyClaimsPromise" | "groupClaimPromise">;
}) {
  const { shop } = data;
  // Read here in the page, not in a layout: `instant = true` holds because every one of these sits
  // inside this segment's own `loading.tsx` boundary (ADR 20260804-instant-navigation).
  const reads = await readReadyThread(db, {
    data,
    bookingId,
    partyClaimsPromise,
    paymentMayBeInFlight: justBooked || pay === "paid",
    delivered,
  });
  const { partySeatClaims, fullShop, fullTrip, tripDives, changeEvents, publicCrew, flySafePlan } =
    reads;
  const { opening, ownSignSettled } =
    data.kind === "live"
      ? liveThreadSpine({ token, data, locale, t, saved, reads })
      : {
          opening: (
            <p className="mt-8 text-base text-muted">
              {t(READINESS_BLOCKERS.identity_unconfirmed.checklistKey)}
            </p>
          ),
          ownSignSettled: true,
        };

  /** "Everyone's set — see you at the dock." The rule is `partyIsAllSet`'s. */
  const partyAllSet = partyIsAllSet({ seats: partySeatClaims, ownSignSettled, diveDay });

  return (
    <>
      {opening}
      <CourseNextStepNote db={db} shopId={shop.id} bookingId={bookingId} t={t} />
      <ThreadSections
        context={{
          token,
          data,
          locale,
          t,
          fullShop,
          fullTrip,
          tripDives,
          changeEvents,
          publicCrew,
          ...{ partySeatClaims, groupClaim: await groupClaimPromise },
          partyAllSet,
          flySafePlan,
        }}
      />
      {yourDays}
    </>
  );
}
