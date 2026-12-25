import { AssistFillButton } from "@/components/assists/AssistFillButton";
import { getDb } from "@/db/client";
import { assistsAvailable } from "@/features/ai/assists";
import { staffTranslator } from "@/i18n/staff-messages";
import { RescheduleNotice } from "../../../_components/RescheduleNotice";
import { loadTranslationBox, ShopTextTranslation } from "../../../_components/ShopTextTranslation";
import { draftTripDescriptionAction } from "../../../content-assist-actions";
import {
  type DepartureDetailsSection,
  DetailsSection,
  type DetailsSectionContext,
} from "./DetailsSection";

/**
 * The details form, and under its Save row whatever the save set going: a retime's reschedule
 * notice, count-free progress with Undo.
 */
export async function DetailsEditor({
  shop,
  context,
  held,
  tell,
  section,
}: {
  shop: { id: string; slug: string; defaultLocale: string };
  context: DetailsSectionContext;
  section: DepartureDetailsSection;
  held: string | undefined;
  tell: string | undefined;
}) {
  const t = staffTranslator(context.locale);
  if (section !== "departure")
    return (
      <>
        <DetailsSection context={context} section={section} />
        {held && (section === "timing" || section === "meeting") ? (
          <div className="mt-3">
            <RescheduleNotice
              shopId={context.trip.shopId}
              heldId={held}
              tell={tell}
              tripId={context.trip.id}
              locale={context.locale}
              timeZone={context.timeZone}
            />
          </div>
        ) : null}
      </>
    );
  // Claude's "Draft it" on the description, and the description's Spanish
  // beside the form (the `copywriter` and `shop-translate` assists).
  const db = await getDb();
  const canAssist = await assistsAvailable(db, shop.id);
  const descriptionTranslation = await loadTranslationBox(
    db,
    shop,
    { kind: "trip", id: context.trip.id, field: "description" },
    context.trip.description,
  );
  return (
    <>
      <DetailsSection
        section={section}
        context={{
          ...context,
          descriptionAssist: canAssist ? (
            <AssistFillButton
              draft={draftTripDescriptionAction.bind(null, context.trip.id)}
              label={t("deskAssists.draft")}
              pendingLabel={t("deskAssists.drafting")}
              emptyLabel={t("deskAssists.nothing")}
            />
          ) : undefined,
        }}
      />
      <div className="mt-5 max-w-2xl">
        <ShopTextTranslation
          box={descriptionTranslation}
          canAssist={canAssist}
          locale={context.locale}
          timeZone={context.timeZone}
          maxLength={500}
          label={t("deskAssists.translate.descriptionLabel")}
        />
      </div>
    </>
  );
}
