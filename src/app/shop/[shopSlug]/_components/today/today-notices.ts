import type { NoticeTone } from "@/components/ui/tone";
import type { ConfirmRentalFitOutcome } from "@/db/gear/rental-fit";
import type { NoticeOf } from "@/features/platform/server-action";
import { sendLimitWords } from "@/i18n/shared-sentences";
import type { StaffMessageKey } from "@/i18n/staff-messages";
import type { NoticeCodeOf } from "@/lib/platform/staff-notices";
import type * as shopHomeActions from "../../actions";

// A notice param maps to a message key, never a sentence (ADR 20260730-staff-copy-localization).
type EveningNotice = { key: StaffMessageKey; values?: Record<string, string>; tone: NoticeTone };

/** The fit-keep's refusals, in the spelling `noticeUrl` gives them. */
type FitKeepRefusalCode = NoticeCodeOf<Exclude<ConfirmRentalFitOutcome, "saved">>;

/** Loose in the keys it accepts, exact in the ones it demands. */
type ShopHomeAction = (typeof shopHomeActions)[keyof typeof shopHomeActions];

type EveningNoticeMap = Record<string, EveningNotice> &
  Record<FitKeepRefusalCode | NoticeOf<ShopHomeAction>, EveningNotice>;

/** The evening's own `?notice=` codes (H-20260827-close-out-remain-own). */
export const EVENING_NOTICES: EveningNoticeMap = {
  "recap-sent": { key: "closeout.notice.recapSent", tone: "success" },
  "recap-send-attention": { key: "closeout.notice.recapAttention", tone: "warning" },
  "recap-not-ready": { key: "closeout.notice.recapNotReady", tone: "neutral" },
  "recap-held": { key: "closeout.notice.recapHeld", tone: "warning" },
  "recap-send-limit": { ...sendLimitWords("recaps"), tone: "warning" },
  "recap-locked": { key: "closeout.notice.recapLocked", tone: "neutral" },
  "recap-photo-removed": { key: "trips.notices.recapPhotoRemoved", tone: "success" },
  "crew-photo-added": { key: "closeout.notice.crewPhotoAdded", tone: "success" },
  "crew-photo-removed": { key: "closeout.notice.crewPhotoRemoved", tone: "success" },
  "crew-photo-limit": { key: "closeout.notice.crewPhotoLimit", tone: "danger" },
  "crew-photo-unconfigured": { key: "closeout.notice.crewPhotoUnsupported", tone: "danger" },
  "crew-photo-failed": { key: "closeout.notice.crewPhotoFailed", tone: "danger" },
  // Where the owner-only departure log lands everyone else.
  "log-not-authorized": { key: "incidentExport.ownerOnlyNotice", tone: "neutral" },
  "cover-closed": { key: "staffing.notice.coverClosed", tone: "warning" },
  invalid: { key: "closeout.notice.invalid", tone: "danger" },
  // Telling this reader that the person id they reached is not in their own
  // shop is not a cross-tenant oracle: it confirms membership nowhere else.
  "unknown-person": { key: "closeout.notice.unknownPerson", tone: "danger" },
};
