import { canPerson } from "@/db/accounts/authz";
import { getDb } from "@/db/client";
import { requireStaffSession } from "@/features/accounts/session";
import { readBookkeeper } from "@/features/money/bookkeeper";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { saveBookkeeperAction } from "../bookkeeper-actions";
import { BookkeeperForm } from "./BookkeeperForm";
import { bookkeeperStatusLine } from "./bookkeeper-status";

/**
 * **The bookkeeper's address, under the month's downloads**: where the three files go on the 2nd.
 */
export async function MonthEndSection({
  locale,
  timeZone,
  t,
}: {
  locale: string;
  timeZone: string;
  t: StaffTranslator;
}) {
  // The session's shop and person, as the save reads them.
  const { user } = await requireStaffSession();
  const db = await getDb();
  if (!(await canPerson(db, user.shopId, user.personId, "exportShopData"))) return null;
  const bookkeeper = await readBookkeeper(db, user.shopId);
  const status = bookkeeper
    ? bookkeeperStatusLine(bookkeeper, {
        setterCanExport: await canPerson(
          db,
          user.shopId,
          bookkeeper.setByPersonId,
          "exportShopData",
        ),
        t,
        locale,
        timeZone,
      })
    : null;
  return (
    <section
      id="bookkeeper"
      aria-label={t("reports.bookkeeper.label")}
      className="mt-6 scroll-mt-24"
    >
      <BookkeeperForm
        action={saveBookkeeperAction}
        current={bookkeeper?.email ?? null}
        status={status}
        copy={{
          label: t("reports.bookkeeper.label"),
          description: t("reports.bookkeeper.description"),
          optional: t("settings.main.optionalHint"),
          save: t("reports.bookkeeper.save"),
          saving: t("words.busy.saving"),
          saved: t("reports.bookkeeper.saved"),
          cleared: t("reports.bookkeeper.cleared"),
          invalid: t("reports.bookkeeper.invalid"),
          confirmationSent: t("reports.bookkeeper.confirmationSent"),
          confirmationNotSent: t("reports.bookkeeper.confirmationNotSent"),
        }}
      />
    </section>
  );
}
