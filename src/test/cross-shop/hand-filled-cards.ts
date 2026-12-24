import type { HandFill, Perspective } from "./plan";

const reviewedCard = ({ shop, values }: Perspective) => ({
  kind: "level",
  shopId: shop.id,
  certificationId: values.reviewedCardId,
});

const undo: HandFill = (perspective) => [
  { ...reviewedCard(perspective), reviewedAt: perspective.values.reviewedCardAt },
];

export const CARDS_HAND_FILLED: ReadonlyArray<[string, HandFill]> = [
  [
    "boarding/readiness/certifications.ts:createCard",
    ({ shop, values }) => [
      {
        kind: "nitrox",
        shopId: shop.id,
        personId: values.personId,
        agency: "padi",
        identifier: "SWEPT-1",
      },
    ],
  ],
  [
    "boarding/readiness/card-review.ts:reviewCard",
    (perspective) => [
      {
        ...reviewedCard(perspective),
        status: "verified",
        reviewedByPersonId: perspective.values.reviewedByPersonId,
      },
    ],
  ],
  ["boarding/readiness/card-review.ts:unreviewCard", undo],
  ["boarding/readiness/card-review.ts:reverseCardReview", undo],
  [
    "boarding/readiness/card-delete.ts:deleteCard",
    (perspective) => [
      {
        ...reviewedCard(perspective),
        deletedByPersonId: perspective.values.deletedByPersonId,
      },
    ],
  ],
  [
    "boarding/readiness/shop-issued.ts:issueShopCard",
    ({ shop, values }) => [
      {
        kind: "specialty",
        specialty: "cavern",
        shopId: shop.id,
        personId: values.studentId,
        tripId: values.studentTripId,
        issuedByPersonId: values.issuedByPersonId,
      },
    ],
  ],
];
