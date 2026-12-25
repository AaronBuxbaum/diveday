----------------------------- MODULE SeatSales -----------------------------
(***************************************************************************)
(* Every order in which transactions that sell, free or move a seat can    *)
(* meet on two departures. The promise: no departure ever holds more       *)
(* people than it has places.                                              *)
(*                                                                         *)
(* Each step is one statement in the code. Postgres runs these             *)
(* transactions at READ COMMITTED, so a plain read sees the last commit    *)
(* and nothing stops the row changing afterwards; only a lock does. A      *)
(* transaction's one write to `bookings` lands with its commit.            *)
(*                                                                         *)
(* Workers never stop: each takes another operation when it finishes one,  *)
(* so one paused operation meets every sequence of the others.             *)
(*                                                                         *)
(*   Book      createBookingRecord        bookings/seat-write.ts           *)
(*   Restore   restoreBookingIn           bookings/restore.ts              *)
(*   Move      moveBookingIn              bookings/move.ts                 *)
(*   Cancel    cancelBookingRow           bookings/cancel.ts               *)
(*   Self      selfCancelBooking          bookings/cancel.ts               *)
(*   NoShow    markBookingNoShow          features/boarding/no-show.ts     *)
(*             turnBookingAway            features/boarding/turn-away.ts   *)
(*   Here      settleBoardingObservations boarding/boarding-observations.ts*)
(*                                                                         *)
(* Cancel, NoShow and Restore open with lockSeat (bookings/seat-locks.ts). *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS
  Workers,
  Seats,
  Trips,              \* numbers, so "in id order" means something
  Places,             \* places on each departure
  \* What the code does. Each is TRUE for the code as written; `pnpm formal`
  \* turns each off in turn, and that run must fail.
  BookLocksDeparture,       \* lockTripForSeat takes the row lock
  RestoreReadsUnderLock,    \* restoreBookingIn reads the seat after lockSeat
  LockSeatChecksDeparture,  \* lockSeat asks again which departure it is on
  MoveLocksInOrder          \* moveBookingIn locks two departures in id order

VARIABLES
  trip, status,       \* the committed bookings rows
  tripLock, seatLock, \* who holds each row lock, or Nobody
  at,                 \* the statement each worker runs next
  op,                 \* what each worker is doing, and to which seat
  sawTrip, sawStatus, \* what it read before it held a lock
  room,               \* whether its count found a free place
  lied,               \* an undo answered "restored" and changed nothing
  wrongBoat           \* a removal asked who is aboard the wrong departure

vars == <<trip, status, tripLock, seatLock, at, op, sawTrip, sawStatus,
          room, lied, wrongBoat>>

rows  == <<trip, status>>
locks == <<tripLock, seatLock>>
saw   == <<sawTrip, sawStatus, room>>
wrong == <<lied, wrongBoat>>

Nobody == "nobody"
Statuses == {"none", "booked", "cancelled", "no_show"}
Kinds == {"Book", "Restore", "Move", "Cancel", "Self", "NoShow", "Here"}

Other(t) == CHOOSE u \in Trips : u # t
Lower(t) == IF t < Other(t) THEN t ELSE Other(t)

Held(t) == {s \in Seats : trip[s] = t /\ status[s] = "booked"}
HasRoom(t) == Cardinality(Held(t)) < Places

(* The departure a move leaves is op.trip; the one it fills is the other. *)
Target(w) == IF op[w].kind = "Move" THEN Other(op[w].trip) ELSE op[w].trip

Idle == [kind |-> "Idle", seat |-> "none", trip |-> 1]

Init ==
  /\ trip \in [Seats -> Trips]
  /\ status \in [Seats -> {"none", "booked", "cancelled"}]
  /\ \A t \in Trips : Cardinality(Held(t)) <= Places
  /\ tripLock = [t \in Trips |-> Nobody]
  /\ seatLock = [s \in Seats |-> Nobody]
  /\ at = [w \in Workers |-> "idle"]
  /\ op = [w \in Workers |-> Idle]
  /\ sawTrip = [w \in Workers |-> 1]
  /\ sawStatus = [w \in Workers |-> "none"]
  /\ room = [w \in Workers |-> FALSE]
  /\ lied = FALSE
  /\ wrongBoat = FALSE

Go(w, step) == at' = [at EXCEPT ![w] = step]

(* Commit or roll back: every lock goes, and what was read is forgotten. *)
Finish(w) ==
  /\ Go(w, "idle")
  /\ op' = [op EXCEPT ![w] = Idle]
  /\ tripLock' = [t \in Trips |-> IF tripLock[t] = w THEN Nobody ELSE tripLock[t]]
  /\ seatLock' = [s \in Seats |-> IF seatLock[s] = w THEN Nobody ELSE seatLock[s]]
  /\ sawTrip' = [sawTrip EXCEPT ![w] = 1]
  /\ sawStatus' = [sawStatus EXCEPT ![w] = "none"]
  /\ room' = [room EXCEPT ![w] = FALSE]

Refuse(w) == Finish(w) /\ UNCHANGED <<rows, wrong>>

FirstStep(k) ==
  CASE k \in {"Restore", "Cancel", "NoShow"} -> "read seat"
    [] k = "Move" -> "lock first departure"
    [] k = "Self" -> "lock seat"
    [] OTHER -> "lock departure"

Start(w) ==
  /\ at[w] = "idle"
  /\ \E k \in Kinds, s \in Seats, t \in Trips :
       \* These look the departure up; naming one would only repeat states.
       /\ k \in {"Restore", "Cancel", "Self", "NoShow"} => t = 1
       /\ op' = [op EXCEPT ![w] = [kind |-> k, seat |-> s, trip |-> t]]
       /\ Go(w, FirstStep(k))
  /\ UNCHANGED <<rows, locks, saw, wrong>>

(* lockSeat's unlocked read of which departure the seat is on. An undo that *)
(* does not read again under the lock also trusts the status it saw here.  *)
ReadSeat(w) ==
  /\ at[w] = "read seat"
  /\ LET s == op[w].seat IN
       IF status[s] = "none"
          \/ (op[w].kind = "Restore" /\ ~RestoreReadsUnderLock /\ status[s] # "cancelled")
       THEN Refuse(w)
       ELSE /\ sawTrip' = [sawTrip EXCEPT ![w] = trip[s]]
            /\ sawStatus' = [sawStatus EXCEPT ![w] = status[s]]
            /\ op' = [op EXCEPT ![w].trip = trip[s]]
            /\ Go(w, "lock departure")
            /\ UNCHANGED <<rows, locks, room, wrong>>

LockDeparture(w) ==
  /\ at[w] = "lock departure"
  /\ LET t == op[w].trip
         k == op[w].kind
         free == k = "Book" /\ ~BookLocksDeparture IN
       /\ free \/ tripLock[t] = Nobody
       /\ tripLock' = IF free THEN tripLock ELSE [tripLock EXCEPT ![t] = w]
       /\ Go(w, CASE k = "Book" -> "count"
                  [] k = "Here" -> "lock seat"
                  [] k = "Restore" /\ ~RestoreReadsUnderLock -> "count"
                  [] OTHER -> "ask departure again")
  /\ UNCHANGED <<rows, seatLock, op, saw, wrong>>

(* lockSeat's second read, under the departure's lock. *)
AskDepartureAgain(w) ==
  /\ at[w] = "ask departure again"
  /\ IF LockSeatChecksDeparture /\ trip[op[w].seat] # op[w].trip
     THEN Refuse(w)
     ELSE /\ Go(w, IF op[w].kind = "Restore" THEN "read seat under lock" ELSE "lock seat")
          /\ UNCHANGED <<rows, locks, op, saw, wrong>>

ReadSeatUnderLock(w) ==
  /\ at[w] = "read seat under lock"
  /\ IF status[op[w].seat] # "cancelled"
     THEN Refuse(w)
     ELSE /\ Go(w, "count")
          /\ UNCHANGED <<rows, locks, op, saw, wrong>>

FirstLock(w) == IF MoveLocksInOrder THEN Lower(op[w].trip) ELSE op[w].trip

LockFirstDeparture(w) ==
  /\ at[w] = "lock first departure"
  /\ tripLock[FirstLock(w)] = Nobody
  /\ tripLock' = [tripLock EXCEPT ![FirstLock(w)] = w]
  /\ Go(w, "lock second departure")
  /\ UNCHANGED <<rows, seatLock, op, saw, wrong>>

LockSecondDeparture(w) ==
  /\ at[w] = "lock second departure"
  /\ tripLock[Other(FirstLock(w))] = Nobody
  /\ tripLock' = [tripLock EXCEPT ![Other(FirstLock(w))] = w]
  /\ Go(w, "lock seat")
  /\ UNCHANGED <<rows, seatLock, op, saw, wrong>>

(* The locking read of the seat, with each caller's own WHERE and gate. *)
SeatPasses(w) ==
  LET s == op[w].seat
      here == trip[s] = op[w].trip IN
  CASE op[w].kind = "Cancel" -> status[s] # "none"
    [] op[w].kind = "Self"   -> status[s] = "booked"
    [] op[w].kind = "NoShow" -> here /\ status[s] = "booked"
    [] op[w].kind = "Here"   -> here /\ status[s] = "no_show"
    [] op[w].kind = "Move"   -> here /\ status[s] \in {"booked", "no_show"}

LockSeat(w) ==
  /\ at[w] = "lock seat"
  /\ seatLock[op[w].seat] = Nobody
  /\ IF ~SeatPasses(w)
     THEN Refuse(w)
     ELSE /\ seatLock' = [seatLock EXCEPT ![op[w].seat] = w]
          /\ Go(w, IF op[w].kind \in {"Move", "Here"} THEN "count" ELSE "write")
          /\ UNCHANGED <<rows, tripLock, op, saw, wrong>>

(* heldSeatCounts against sellableCapacity. *)
Count(w) ==
  /\ at[w] = "count"
  /\ IF ~HasRoom(Target(w))
     THEN Refuse(w)
     ELSE /\ room' = [room EXCEPT ![w] = TRUE]
          /\ Go(w, IF op[w].kind = "Book" THEN "read row" ELSE "write")
          /\ UNCHANGED <<rows, locks, op, sawTrip, sawStatus, wrong>>

(* writeSeat looks for this diver's row on this departure. *)
ReadRow(w) ==
  /\ at[w] = "read row"
  /\ LET s == op[w].seat IN
       IF status[s] = "none" \/ (trip[s] = op[w].trip /\ status[s] = "cancelled")
       THEN /\ sawStatus' = [sawStatus EXCEPT ![w] = status[s]]
            /\ Go(w, "write")
            /\ UNCHANGED <<rows, locks, op, sawTrip, room, wrong>>
       ELSE Refuse(w)

Write(w) ==
  /\ at[w] = "write"
  /\ seatLock[op[w].seat] \in {Nobody, w}
  /\ LET s == op[w].seat
         k == op[w].kind
         \* An insert that lost the race meets bookings_trip_person_unique.
         beaten == k = "Book" /\ sawStatus[w] = "none" /\ status[s] # "none"
         \* Restore's UPDATE carries `status = 'cancelled'`.
         misses == k = "Restore" /\ status[s] # "cancelled" IN
       /\ IF beaten \/ misses
          THEN UNCHANGED rows
          ELSE /\ status' = [status EXCEPT ![s] =
                    CASE k \in {"Cancel", "Self"} -> "cancelled"
                      [] k = "NoShow" -> "no_show"
                      [] OTHER -> "booked"]
               /\ trip' = [trip EXCEPT ![s] =
                    CASE k = "Move" -> Target(w)
                      [] k = "Book" /\ sawStatus[w] = "none" -> op[w].trip
                      [] OTHER -> trip[s]]
       /\ lied' = (lied \/ misses)
       /\ wrongBoat' = (wrongBoat \/ (k = "Cancel" /\ op[w].trip # trip[s]))
  /\ Finish(w)

Next == \E w \in Workers :
  \/ Start(w)
  \/ ReadSeat(w)
  \/ LockDeparture(w)
  \/ AskDepartureAgain(w)
  \/ ReadSeatUnderLock(w)
  \/ LockFirstDeparture(w)
  \/ LockSecondDeparture(w)
  \/ LockSeat(w)
  \/ Count(w)
  \/ ReadRow(w)
  \/ Write(w)

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
(* The promises. *)

TypeOK ==
  /\ trip \in [Seats -> Trips]
  /\ status \in [Seats -> Statuses]
  /\ tripLock \in [Trips -> Workers \cup {Nobody}]
  /\ seatLock \in [Seats -> Workers \cup {Nobody}]

\* No departure ever holds more people than it has places.
NeverOversold == \A t \in Trips : Cardinality(Held(t)) <= Places

\* An undo that answers "restored" put the diver back.
UndoTellsTheTruth == ~lied

\* A removal asks who is aboard the boat the seat is really on.
RemovalAsksTheRightBoat == ~wrongBoat

\* No two transactions wait for each other, so Postgres never kills one.
WaitsFor(w) ==
  CASE at[w] = "lock departure" /\ ~(op[w].kind = "Book" /\ ~BookLocksDeparture)
         -> tripLock[op[w].trip]
    [] at[w] = "lock first departure"  -> tripLock[FirstLock(w)]
    [] at[w] = "lock second departure" -> tripLock[Other(FirstLock(w))]
    [] at[w] \in {"lock seat", "write"} -> seatLock[op[w].seat]
    [] OTHER -> Nobody

RECURSIVE Reaches(_, _, _)
Reaches(from, goal, hops) ==
  LET next == WaitsFor(from) IN
    /\ hops > 0
    /\ next # Nobody
    /\ next # from
    /\ next = goal \/ Reaches(next, goal, hops - 1)

NoDeadlockBetweenSales == \A w \in Workers : ~Reaches(w, w, Cardinality(Workers))

Symmetry == {p @@ q : p \in Permutations(Workers), q \in Permutations(Seats)}
=============================================================================
