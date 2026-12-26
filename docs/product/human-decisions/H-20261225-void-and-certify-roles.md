# H-20261225-void-and-certify-roles: Who may void an open invoice, and who may certify a student?

- **Status:** Implemented
- **Human owner:** Product owner

## Decision or approval needed

**Two acts asked no role.** Any staff member could void an open invoice, though raising one needs an owner, a manager or the front desk. Any staff member could certify a student from a course session's roster, which writes a verified card.

## Minimum outcome to record

Which roles may do each.

## Outcome

**Decided 2026-12-25 (Aaron Buxbaum): "Limit both."**

- **Voiding an open invoice** takes the same roles as raising one: owner, manager, front desk (`manageOrders`).
- **Certifying a student from the roster** takes an owner, a manager or an instructor (`certifyStudent`).
- **The control is not drawn for anybody else.**
- **Sighting a card is unchanged**: any staff ([H-20260814-may-sight-card](H-20260814-may-sight-card.md)).

## Unblocks / follow-up

Nothing waits on this.

Part of the [human decision log](README.md#decision-register).
