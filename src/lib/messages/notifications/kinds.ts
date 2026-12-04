import { z } from "zod";
import { founderDigestSchema } from "./founder-digest-kind";
import { emailAddressSchema } from "./kind-fields";
import {
  addressConfirmationSchema,
  demoStartedAlertSchema,
  diverSignInRequestSchema,
  interestReceivedSchema,
  magicSignInRequestSchema,
  newAccountAlertSchema,
  passwordChangedSchema,
  passwordResetRequestSchema,
  previewActiveAlertSchema,
  setupRequestAlertSchema,
  staffInviteSchema,
  usageCeilingAlertSchema,
  welcomeSchema,
} from "./kinds-account";
import {
  howItWentSchema,
  incidentMissingDiverFoundSchema,
  incidentMissingDiverSchema,
  rollCallStaleSchema,
  rollCallStaleShoreSchema,
  shoreAlertStoppedSchema,
} from "./kinds-alerts";
import {
  bookingConfirmationSchema,
  bookingHandoffSchema,
  checkoutRecoverySchema,
  guardianReleaseCopySchema,
  readinessLinkSchema,
  seatOfferCommercialSchema,
  seatOfferSchema,
  waiverRequestSchema,
} from "./kinds-booking";
import {
  bookkeeperConfirmationSchema,
  bookkeeperMonthEndSchema,
  bookkeeperNoticeSchema,
  courseCertifiedSchema,
  crewScheduleChangeSchema,
  departureNoteSchema,
  deskAfterHoursSchema,
  flySafeCorrectionSchema,
  gearServiceDueSchema,
  interestReceivedAckSchema,
  lostItemFoundSchema,
  moveAskSoonSchema,
  packageGiftSchema,
  partyNotBookedSchema,
  partyPaymentReceiptSchema,
  seatAlreadyHeldSchema,
  seatSoldDigestSchema,
  setupRequestReceiptSchema,
  stripePaymentsRestrictedSchema,
  workOrderReadySchema,
} from "./kinds-desk";
import { staffReplySchema, weeklyDigestSchema } from "./kinds-messages";
import {
  bookingCancelledSchema,
  tripBlowoutSchema,
  tripConditionsHoldSchema,
  tripGoingSchema,
  tripMinimumNotMetSchema,
  tripRecapSchema,
  tripReminder7dSchema,
  tripReminder24hSchema,
  tripRescheduledSchema,
} from "./kinds-trip";

/**
 * Every kind of notification DiveDay sends, as a discriminated union of zod
 * schemas — the contract between the code that decides to notify somebody and
 * the adapter that puts it on the wire.
 *
 * A kind is validated at the boundary (`notify` parses before sending), so a
 * caller cannot half-fill a message: a missing diver name or a malformed
 * address fails where it is built rather than arriving as a blank email. Adding
 * a kind means a schema in a `./kinds-*.ts` sibling, a row in `notificationSchema`, a case in
 * `notificationIdempotencyKey` (`./kind-policy.ts`), and a body in a `./*-emails.ts` template — the type checker
 * enforces the last two.
 */

export const notificationSenderSchema = z.object({
  /**
   * The staff member whose action sent this, read off the session at the send
   * (`currentSendActor`) and carried into a queued retry. Tagged on the SES
   * send (`SES_SENDER_TAG`) so a bounce names who sent it. Absent on mail
   * nobody pressed a button for.
   */
  sentByPersonId: z.uuid().optional(),
  replyTo: emailAddressSchema.optional(),
  /** One line, already in postal order (`shopAddressLines(...).join(", ")`). */
  postalAddress: z.string().trim().min(1).max(300).optional(),
  /**
   * The send comes from a demo shop (`shops.is_demo`), so the SES provider holds
   * it (`DEMO_SHOP_HELD_DELIVERY`) instead of mailing anyone. Absent on every
   * real shop's send.
   */
  demoShop: z.literal(true).optional(),
  /**
   * The shop's name is flagged for review (`shopNameUnderReview`, issue #2450):
   * it matched the brand and trust-word list and no human has cleared it, so
   * the From column carries the plain "DiveDay" name, never "{Shop} via
   * DiveDay" (`fromAddressFor`). Absent on every other shop's send.
   */
  nameUnderReview: z.literal(true).optional(),
  /**
   * The shop's logo, already resolved to an absolute `https:` URL on DiveDay's
   * own origin or its managed storage (`shopSenderOf`), so the email can lead
   * with the shop's mark (ux review 2026-10-11, item 3). Never a URL the shop
   * typed: a remote image in mail is a request the recipient's client makes,
   * and only first-party storage may be the host of it.
   */
  logoUrl: z
    .url()
    .max(2_000)
    .refine((value) => value.startsWith("https://"))
    .optional(),
  /**
   * The shop's published phone and its confirmed contact address, for the
   * sign-off every shop email ends on (`withShopSignOff`, visual review
   * 2026-10-24, B31). The address only once the shop has confirmed it
   * (`deliverableShopContactEmail`), the same rule `Reply-To` keeps.
   */
  // One printable line: a newline or control character could fake extra lines
  // in the plain-text sign-off (security review, B31).
  contactPhone: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .refine((value) => !/\p{Cc}/u.test(value))
    .optional(),
  contactEmail: emailAddressSchema.optional(),
  /** The shop's brand colour, `#rrggbb` (`shops.brand_color`), for the wrapper's accents. */
  brandColor: z
    .string()
    .regex(/^#[0-9a-f]{6}$/)
    .optional(),
});

export type NotificationSender = z.infer<typeof notificationSenderSchema>;

/**
 * **Every internal mail to DiveDay's own inbox is one kind.** The five
 * founder alerts differ in what they say, not in who reads them: English, no
 * locale, nobody to address. `event` picks the payload, the subject and the
 * idempotency key; the kind is the one thing a queue row, an SES tag and a
 * reader of `render.ts` have to know. A nested union keeps each event's fields
 * exact, so an alert cannot be sent with another's payload.
 */
const operatorAlertSchema = z.discriminatedUnion("event", [
  newAccountAlertSchema,
  demoStartedAlertSchema,
  previewActiveAlertSchema,
  usageCeilingAlertSchema,
  setupRequestAlertSchema,
  founderDigestSchema,
]);

export type OperatorAlertEvent = z.infer<typeof operatorAlertSchema>["event"];

export const notificationSchema = z
  .discriminatedUnion("kind", [
    bookingConfirmationSchema,
    waiverRequestSchema,
    guardianReleaseCopySchema,
    readinessLinkSchema,
    bookingHandoffSchema,
    seatOfferSchema,
    seatOfferCommercialSchema,
    tripReminder7dSchema,
    tripReminder24hSchema,
    tripRescheduledSchema,
    flySafeCorrectionSchema,
    tripRecapSchema,
    tripConditionsHoldSchema,
    tripGoingSchema,
    tripMinimumNotMetSchema,
    tripBlowoutSchema,
    bookingCancelledSchema,
    partyPaymentReceiptSchema,
    seatAlreadyHeldSchema,
    partyNotBookedSchema,
    welcomeSchema,
    addressConfirmationSchema,
    passwordResetRequestSchema,
    magicSignInRequestSchema,
    diverSignInRequestSchema,
    passwordChangedSchema,
    staffInviteSchema,
    checkoutRecoverySchema,
    operatorAlertSchema,
    interestReceivedSchema,
    staffReplySchema,
    weeklyDigestSchema,
    workOrderReadySchema,
    gearServiceDueSchema,
    crewScheduleChangeSchema,
    deskAfterHoursSchema,
    seatSoldDigestSchema,
    stripePaymentsRestrictedSchema,
    moveAskSoonSchema,
    rollCallStaleSchema,
    rollCallStaleShoreSchema,
    howItWentSchema,
    incidentMissingDiverSchema,
    incidentMissingDiverFoundSchema,
    shoreAlertStoppedSchema,
    departureNoteSchema,
    lostItemFoundSchema,
    courseCertifiedSchema,
    packageGiftSchema,
    interestReceivedAckSchema,
    setupRequestReceiptSchema,
    bookkeeperMonthEndSchema,
    bookkeeperConfirmationSchema,
    bookkeeperNoticeSchema,
  ])
  .and(z.object({ sender: notificationSenderSchema.optional() }))
  // The set-up request alert carries a single-use setup link, and its contact
  // address was typed into a public form nobody verified: no Reply-To, from
  // any caller (issue 2834, security review 2).
  .refine(
    (notification) =>
      !(
        notification.kind === "operator_alert" &&
        notification.event === "setup_request" &&
        notification.sender?.replyTo
      ),
    { path: ["sender", "replyTo"] },
  );

export type Notification = z.infer<typeof notificationSchema>;
