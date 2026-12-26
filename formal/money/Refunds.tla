------------------------------ MODULE Refunds ------------------------------
(***************************************************************************)
(* One cancelled seat whose fare a card paid, and every order in which the *)
(* ways of giving it back can meet: taps on "refund to the card", "I gave  *)
(* it back by hand", and Stripe's two reports of a refund, which arrive    *)
(* late, twice or ahead of the answer to the call that made it. The charge *)
(* has other seats' money on it, so Stripe accepts a second refund.        *)
(*                                                                         *)
(* A tap's steps are the code's transactions and its Stripe call. A        *)
(* webhook that answers 503 is a step that is not yet enabled.             *)
(*                                                                         *)
(*   Claim    claimBookingRefund              money/refunds/refund-claim.ts*)
(*   Call     refundSeat                      money/refunds/seat-refund.ts *)
(*   Write    refundSeat                                                   *)
(*   Clear    refundOwedCancellationByCard    features/money/              *)
(*   Hand     markOwedCancellationReturned      owed-cancellation-refunds  *)
(*   Echo     recordStripeChargeRefund        money/refunds/external.ts    *)
(*   Failure  recordStripeRefundFailure       features/money/              *)
(*                                              refund-failures.ts         *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS
  Workers,
  \* What the code does. Each is TRUE for the code as written; `pnpm formal`
  \* turns each off in turn, and that run must fail.
  ClaimUnderLock,          \* the claim reads the seat under its lock
  ClaimRefusesLiveIntent,  \* a refund in flight refuses another
  UnansweredStaysClaimed,  \* a call with no answer is never resolved failed
  HandRefusesPending,      \* cash by hand is refused while a refund is unwritten
  ClearChecksFailure,      \* the owed mark stays if the refund has since failed
  EchoWaitsForWrite,       \* charge.refunded waits for DiveDay's own write
  EchoAppliesDifference,   \* it raises the total to Stripe's, never adds to it
  EchoNetsLaterFailures,   \* less the refunds that failed after it was sent
  FailureWaitsForWrite     \* a failure waits for the write of its refund

VARIABLES
  seat,     \* "paid": the shop's books say it holds the fare
  owed,     \* the seat is on the owed list
  byHand,   \* cash went back over the counter
  counted,  \* the checkout's refunded total, in fares
  newest,   \* the seat's newest payment entry
  refund,   \* what Stripe made of each tap's call
  intent,   \* each tap's payment_operation_intents row
  at,       \* the step each tap takes next
  echo,     \* charge.refunded not yet taken: the total it carries
  after,    \* the refunds that failed after that event was sent
  failure   \* refund.failed not yet taken

vars == <<seat, owed, byHand, counted, newest, refund, intent, at, echo,
          after, failure>>

None == 9  \* no event waiting

Ok == Cardinality({w \in Workers : refund[w] = "ok"})
Returned == Ok + IF byHand THEN 1 ELSE 0
Unwritten == \E w \in Workers : intent[w] = "started"
Live == \E w \in Workers : intent[w] \in {"started", "unanswered"}

Init ==
  /\ seat = "paid"
  /\ owed = TRUE
  /\ byHand = FALSE
  /\ counted = 0
  /\ newest = "capture"
  /\ refund = [w \in Workers |-> "none"]
  /\ intent = [w \in Workers |-> "none"]
  /\ at = [w \in Workers |-> "idle"]
  /\ echo = [w \in Workers |-> None]
  /\ after = [w \in Workers |-> {}]
  /\ failure = [w \in Workers |-> "none"]

Step(w, to) == at' = [at EXCEPT ![w] = to]
Row(w, state) == intent' = [intent EXCEPT ![w] = state]

MayClaim == ClaimRefusesLiveIntent => ~Live

(* Without the lock, the read and the claim are two statements. *)
Read(w) ==
  /\ ~ClaimUnderLock /\ at[w] = "idle" /\ seat = "paid" /\ MayClaim
  /\ Step(w, "claim")
  /\ UNCHANGED <<seat, owed, byHand, counted, newest, refund, intent, echo,
                 after, failure>>

Claim(w) ==
  /\ IF ClaimUnderLock
     THEN at[w] = "idle" /\ seat = "paid" /\ MayClaim
     ELSE at[w] = "claim"
  /\ Row(w, "started")
  /\ Step(w, "call")
  /\ UNCHANGED <<seat, owed, byHand, counted, newest, refund, echo, after,
                 failure>>

(* Stripe makes the refund or does not; its answer arrives or does not. *)
Call(w) ==
  /\ at[w] = "call"
  /\ \E made \in BOOLEAN, answered \in BOOLEAN :
       /\ refund' = [refund EXCEPT ![w] = IF made THEN "ok" ELSE "none"]
       /\ echo' = [echo EXCEPT ![w] = IF made THEN Ok + 1 ELSE None]
       /\ IF answered
          THEN /\ Row(w, IF made THEN "started" ELSE "done")
               /\ Step(w, IF made THEN "write" ELSE "done")
          ELSE /\ Row(w, IF UnansweredStaysClaimed THEN "unanswered" ELSE "done")
               /\ Step(w, "done")
  /\ UNCHANGED <<seat, owed, byHand, counted, newest, after, failure>>

Write(w) ==
  /\ at[w] = "write"
  /\ seat' = "refunded"
  /\ newest' = "refund"
  /\ counted' = counted + 1
  /\ Step(w, "resolve")
  /\ UNCHANGED <<owed, byHand, refund, intent, echo, after, failure>>

Resolve(w) ==
  /\ at[w] = "resolve"
  /\ Row(w, "done")
  /\ Step(w, "clear")
  /\ UNCHANGED <<seat, owed, byHand, counted, newest, refund, echo, after,
                 failure>>

Clear(w) ==
  /\ at[w] = "clear"
  /\ owed' = IF ClearChecksFailure /\ newest = "refund_failed" THEN owed ELSE FALSE
  /\ Step(w, "done")
  /\ UNCHANGED <<seat, byHand, counted, newest, refund, intent, echo, after,
                 failure>>

(* The payment row refuses the write while a refund is unwritten. *)
Hand ==
  /\ ~byHand /\ seat = "paid"
  /\ ~(Live /\ HandRefusesPending)
  /\ byHand' = TRUE
  /\ owed' = FALSE
  /\ seat' = IF Live THEN seat ELSE "refunded"
  /\ newest' = IF Live THEN newest ELSE "refund"
  /\ UNCHANGED <<counted, refund, intent, at, echo, after, failure>>

StripeFails(w) ==
  /\ refund[w] = "ok" /\ failure[w] = "none"
  /\ refund' = [refund EXCEPT ![w] = "failed"]
  /\ failure' = [failure EXCEPT ![w] = "waiting"]
  /\ after' = [e \in Workers |->
                 IF echo[e] # None THEN after[e] \cup {w} ELSE after[e]]
  /\ UNCHANGED <<seat, owed, byHand, counted, newest, intent, at, echo>>

(* `ownRefundInFlight` waits on an unanswered row too. *)
Echo(w) ==
  /\ echo[w] # None
  /\ EchoWaitsForWrite => ~Live
  /\ LET recorded == {f \in after[w] : failure[f] = "taken"}
         net == IF EchoNetsLaterFailures
                THEN echo[w] - Cardinality(recorded)
                ELSE echo[w]
         total == IF EchoAppliesDifference THEN net ELSE counted + net
     IN IF total > counted
        THEN /\ counted' = total
             /\ seat' = "refunded"
             /\ newest' = "refund"
        ELSE UNCHANGED <<counted, seat, newest>>
  /\ echo' = [echo EXCEPT ![w] = None]
  /\ UNCHANGED <<owed, byHand, refund, intent, at, after, failure>>

Failure(w) ==
  /\ failure[w] = "waiting"
  /\ FailureWaitsForWrite => ~Unwritten
  /\ IF counted > 0
     THEN /\ counted' = counted - 1
          /\ seat' = "paid"
          /\ newest' = "refund_failed"
          /\ owed' = TRUE
     ELSE UNCHANGED <<counted, seat, newest, owed>>
  /\ failure' = [failure EXCEPT ![w] = "taken"]
  /\ UNCHANGED <<byHand, refund, intent, at, echo, after>>

Next ==
  \/ Hand
  \/ \E w \in Workers :
       \/ Read(w) \/ Claim(w) \/ Call(w) \/ Write(w) \/ Resolve(w)
       \/ Clear(w) \/ StripeFails(w) \/ Echo(w) \/ Failure(w)

Spec == Init /\ [][Next]_vars

Symmetry == Permutations(Workers)

TypeOK ==
  /\ seat \in {"paid", "refunded"}
  /\ owed \in BOOLEAN /\ byHand \in BOOLEAN
  /\ counted \in Nat

(* No tap is half way, and every failure Stripe sent has been taken. *)
Quiet ==
  /\ \A w \in Workers : at[w] \in {"idle", "done"}
  /\ \A w \in Workers : failure[w] # "waiting"

(* ... and every other report too; an unanswered call is a person's to read. *)
Settled ==
  /\ Quiet
  /\ \A w \in Workers : echo[w] = None /\ intent[w] # "unanswered"

NeverReturnedTwice == Returned <= 1

HeldMoneyStaysListed == (Quiet /\ Returned = 0) => owed

BooksMatchStripe ==
  Settled => /\ counted = Ok
             /\ (seat = "refunded") = (Returned > 0)
=============================================================================
