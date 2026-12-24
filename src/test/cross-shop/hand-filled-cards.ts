import { deleteCard } from "@/db/boarding/readiness/card-delete";
import { reverseCardReview, reviewCard, unreviewCard } from "@/db/boarding/readiness/card-review";
import { createCard } from "@/db/boarding/readiness/certifications";
import { issueShopCard } from "@/db/boarding/readiness/shop-issued";
import type { DatabaseFunction, HandFill, Perspective } from "./plan";

const reviewedCard = ({ shop, values }: Perspective) => ({
  kind: "level",
  shopId: shop.id,
  certificationId: values.reviewedCardId,
});

const undo: HandFill = (perspective) => [
  { ...reviewedCard(perspective), reviewedAt: perspective.values.reviewedCardAt },
];

export const CARDS_HAND_FILLED: ReadonlyArray<[DatabaseFunction, HandFill]> = [
  [
    createCard,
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
    reviewCard,
    (perspective) => [
      {
        ...reviewedCard(perspective),
        status: "verified",
        reviewedByPersonId: perspective.values.reviewedByPersonId,
      },
    ],
  ],
  [unreviewCard, undo],
  [reverseCardReview, undo],
  [
    deleteCard,
    (perspective) => [
      {
        ...reviewedCard(perspective),
        deletedByPersonId: perspective.values.deletedByPersonId,
      },
    ],
  ],
  [
    issueShopCard,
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
