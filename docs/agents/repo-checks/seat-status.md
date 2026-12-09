# seat-status

The seat-status one (`scripts/check-seat-status.mjs`) refuses a hand-typed `ne(bookings.status, "cancelled")` outside `src/db/trips/trips-queries.ts` (issue #2758). The clause was typed by hand more than 200 times and reads as one thing while meaning two: the seats somebody still holds (`seatHeld`) or everyone not cancelled, a `no_show` included (`seatNotCancelled`). A reader names which; one that means something else says `diveday:allow-status-clause: <why>`. Tests are not scanned.
