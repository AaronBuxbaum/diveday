# roll-call-order

The roll-call-order one (`scripts/check-roll-call-order.mjs`) refuses sorting a roll-call mark by hand (`asc(`/`desc(` on its `occurredAt`, `createdAt` or `seq`, on `seatMarks`, `crewMarks`, `rollCallEventsBothSubjects` or an alias of one) or comparing its `seq` anywhere but `src/db/boarding/roll-call-order.ts` (`newestMarkFirst`, `oldestMarkFirst`, `isNewerMark`); in memory, `compareMarkOrder` in `src/lib/boarding/roll-call.ts`. The tie-break was written by hand 39 times, and ADR 20260815-roll-call-order-is-a-property-of-the-data exists because one copy that forgot `seq` left every test green.

Which half a query reads is not this guard's: a read names it by the view it reads (`seatMarks`, `crewMarks`), and `rollCallEventsBothSubjects` is the table under both.
