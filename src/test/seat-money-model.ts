import type { AppDb } from "@/db/client";
import { entriesOf } from "@/lib/platform/typed-record";
import type { TestShop } from "@/test/db";
import { walkEveryState } from "@/test/model-walk";
import {
  CHARGES,
  type ChargeName,
  DEPOSIT_CENTS,
  type MoneyBooks,
  type MoneyWorld,
  openMoneyWorld,
  type PackageUse,
  REST_CENTS,
  type SeatName,
  type SeatSources,
} from "@/test/seat-money-world";
import { sourcesDisagreeBecause } from "@/test/seat-source-check";

export type MoneyStep =
  | `pay ${ChargeName}`
  | `pay ${ChargeName} again`
  | "pay invoice at the desk"
  | `refund ${ChargeName} ${number}`
  | `refund ${ChargeName} rest`
  | `refund of ${ChargeName} fails`
  | `cash ${number} from ${SeatName}`
  | `cash ${number} settles ${SeatName}`
  | `cash ${number} back to ${SeatName}`
  | `cancel ${SeatName}`
  | `restore ${SeatName}`
  | `return all to ${SeatName} by hand`
  | `match refund to ${SeatName}`;

type StripeRefund = { id: string; cents: number; failed: boolean };
type Charge = {
  captured: number;
  at: "stripe" | "desk" | null;
  refunds: readonly StripeRefund[];
};
type Tally = {
  charges: Record<ChargeName, Charge>;
  cash: Partial<Record<SeatName, number>>;
  returnedByHand: number;
};
type State = { tally: Tally; books: MoneyBooks };

type World = {
  seats: readonly SeatName[];
  package?: PackageUse;
};

const total = (cents: readonly number[]) => cents.reduce((sum, each) => sum + each, 0);
const kept = (charge: Charge) =>
  charge.captured - total(charge.refunds.map((refund) => (refund.failed ? 0 : refund.cents)));
const refundedAt = (charge: Charge) => charge.captured - kept(charge);
const chargesOf = (tally: Tally) => Object.values(tally.charges);

const heldByShop = (tally: Tally) =>
  total(chargesOf(tally).map(kept)) + total(Object.values(tally.cash)) - tally.returnedByHand;

const seatsOf = (books: MoneyBooks) => Object.values(books.seats);
const waiting = (books: MoneyBooks) => total(Object.values(books.waitingForDesk));

const heldOffSeats = (books: MoneyBooks) =>
  waiting(books) + books.returnedWithNoSeatCents - books.parkedRefundCents;

const heldInBooks = (books: MoneyBooks) =>
  total(seatsOf(books).map((seat) => seat.heldCents)) + heldOffSeats(books);

const capturedFor = (name: ChargeName, seats: number) =>
  name === "deposit" ? DEPOSIT_CENTS * seats : REST_CENTS;

function changeCharge(tally: Tally, name: ChargeName, change: Partial<Charge>): Tally {
  return {
    ...tally,
    charges: { ...tally.charges, [name]: { ...tally.charges[name], ...change } },
  };
}

function refundOn(tally: Tally, name: ChargeName, cents: number): Tally {
  const { refunds } = tally.charges[name];
  const id = `re_${name}_${refunds.length + 1}`;
  return changeCharge(tally, name, { refunds: [...refunds, { id, cents, failed: false }] });
}

const addCash = (tally: Tally, seat: SeatName, cents: number): Tally => ({
  ...tally,
  cash: { ...tally.cash, [seat]: (tally.cash[seat] ?? 0) + cents },
});

type Words = { verb: string; name: ChargeName; seat: SeatName; cents: number; tail: string };

function read(step: MoneyStep): Words {
  const words = step.split(" ");
  const name = CHARGES.find((charge) => words.includes(charge)) ?? "invoice";
  const seat: SeatName = words.includes("ben") ? "ben" : "ana";
  const cents = Number(words.find((word) => /^\d+$/.test(word)) ?? 0);
  return { verb: words[0] ?? "", name, seat, cents, tail: words.at(-1) ?? "" };
}

function possible({ tally, books }: State, step: MoneyStep, mostRefunds: number): boolean {
  const { verb, name, seat, cents, tail } = read(step);
  const charge = tally.charges[name];
  const seatBooks = books.seats[seat];
  const seated = seatBooks?.seat === "held";
  if (verb === "pay") {
    if (tail === "again") return charge.captured > 0 && charge.at === "stripe";
    return charge.captured === 0 && (tail !== "desk" || seated);
  }
  if (verb === "refund") {
    if (tail === "fails") return charge.refunds.some((refund) => !refund.failed);
    const refunds = total(chargesOf(tally).map((each) => each.refunds.length));
    if (charge.at !== "stripe" || refunds >= mostRefunds || tally.returnedByHand > 0) return false;
    return tail === "rest" ? kept(charge) > 0 : kept(charge) > cents;
  }
  if (verb === "cash") {
    if (step.includes("back")) return seated && (tally.cash[seat] ?? 0) >= cents;
    return seated && (tally.cash[seat] ?? 0) === 0;
  }
  if (verb === "cancel") return seated;
  if (verb === "restore") return seatBooks?.seat === "cancelled";
  if (verb === "return") return seatBooks?.seat === "cancelled" && seatBooks.heldCents > 0;
  return books.parkedRefundCents > 0;
}

const MOVES_ONE_SEAT = ["cash", "cancel", "restore", "return", "match"];

async function takeStep(
  on: AppDb,
  world: MoneyWorld,
  { tally, books }: State,
  step: MoneyStep,
): Promise<{ tally: Tally; taken: boolean }> {
  const { verb, name, seat, cents, tail } = read(step);
  const charge = tally.charges[name];
  const captured = capturedFor(name, world.seatNames.length);
  const took = (next: Tally) => ({ tally: next, taken: true });
  if (verb === "pay" && tail === "desk") {
    await world.payInvoiceAtDesk(on);
    return took(changeCharge(tally, name, { captured, at: "desk" }));
  }
  if (verb === "pay") {
    await world.payOnline(on, name, captured);
    return took(changeCharge(tally, name, { captured, at: "stripe" }));
  }
  if (verb === "refund" && tail === "fails") {
    const newest = charge.refunds.findLastIndex((refund) => !refund.failed);
    const failing = charge.refunds[newest];
    if (!failing) throw new Error("no refund left to fail");
    await world.refundFailed(on, name, failing);
    const refunds = charge.refunds.map((refund, at) =>
      at === newest ? { ...refund, failed: true } : refund,
    );
    return took(changeCharge(tally, name, { refunds }));
  }
  if (verb === "refund") {
    const next = refundOn(tally, name, tail === "rest" ? kept(charge) : cents);
    await world.chargeRefunded(on, name, refundedAt(next.charges[name]));
    return took(next);
  }
  if (verb === "cash") {
    const back = step.includes("back");
    const status = step.includes("settles") ? "paid" : "deposit_paid";
    const taken = back
      ? await world.handBack(on, seat, cents)
      : await world.takeCash(on, seat, status, cents);
    return { tally: taken ? addCash(tally, seat, back ? -cents : cents) : tally, taken };
  }
  if (verb === "cancel") {
    let next = tally;
    await world.cancel(on, seat, (asked, askedCents) => {
      if (asked === "invoice" || askedCents > kept(next.charges[asked])) return "refused";
      next = refundOn(next, asked, askedCents);
      return { refundId: next.charges[asked].refunds.at(-1)?.id ?? "" };
    });
    for (const each of CHARGES) {
      if (next.charges[each] !== tally.charges[each])
        await world.chargeRefunded(on, each, refundedAt(next.charges[each]));
    }
    return took(next);
  }
  if (verb === "restore") {
    await world.restore(on, seat);
    return took(tally);
  }
  if (verb === "return") {
    const handed = heldByShop(tally) - waiting(books);
    await world.returnAfterCancel(on, seat);
    return took({ ...tally, returnedByHand: tally.returnedByHand + handed });
  }
  const matched = await world.matchRefund(on, seat);
  return { tally, taken: matched === "attributed" };
}

const PAYS_THE_SEAT_BY_CARD = ["stripe", null];

function mayWait({ books }: State): boolean {
  return seatsOf(books).some(
    ({ seat, status, provider }) =>
      seat === "cancelled" ||
      status === "refunded" ||
      status === "partly_refunded" ||
      !PAYS_THE_SEAT_BY_CARD.includes(provider),
  );
}

function wrongIn(before: State, step: MoneyStep, { tally, books }: State): string[] {
  const { seat, verb, name: paid } = read(step);
  const wrong: string[] = [];
  if (heldInBooks(books) !== heldByShop(tally))
    wrong.push(`shop holds ${heldByShop(tally)}, app says ${heldInBooks(books)}`);
  for (const name of CHARGES) {
    const held = kept(tally.charges[name]);
    const asked = books.waitingForDesk[name];
    const shared = name === "deposit" && seatsOf(books).length > 1;
    if (books.ledger[name] !== held)
      wrong.push(`${name} holds ${held}, ledger says ${books.ledger[name]}`);
    if (asked !== undefined && asked !== held && !shared)
      wrong.push(`${name} holds ${held}, desk is asked about ${asked}`);
  }
  const cash = total(Object.values(tally.cash));
  if (tally.returnedByHand === 0 && books.ledger.hand !== cash)
    wrong.push(`cash is ${cash}, ledger says ${books.ledger.hand}`);
  for (const [name, was] of entriesOf(before.books.seats)) {
    const now = books.seats[name];
    if (!now || !was) continue;
    if ((now.provider === "dive_package") !== now.divesSpent > 0)
      wrong.push(`${name} spent ${now.divesSpent} dives and is paid by ${now.provider}`);
    if (MOVES_ONE_SEAT.includes(verb) && name !== seat && now.heldCents !== was.heldCents)
      wrong.push(`${name} moved from ${was.heldCents} to ${now.heldCents}`);
  }
  const newlyWaiting = verb === "pay" && books.waitingForDesk[paid] !== undefined;
  if (newlyWaiting && before.books.waitingForDesk[paid] === undefined && !mayWait(before))
    wrong.push(`${paid} waits for the desk though the seat could take it`);
  return wrong;
}

type Sources = Partial<Record<SeatName, SeatSources>>;

const heldFrom = (sources: Sources, source: keyof SeatSources) =>
  total(Object.values(sources).map((held) => held[source]));

const heldBySources = (sources: Sources, books: MoneyBooks) =>
  heldFrom(sources, "all") + heldOffSeats(books);

function wrongInSources(sources: Sources, { tally, books }: State): string[] {
  const wrong: string[] = [];
  for (const [name, seat] of entriesOf(books.seats)) {
    const held = sources[name]?.all ?? 0;
    if (seat && held !== seat.heldCents)
      wrong.push(`${name} holds ${seat.heldCents}, its sources hold ${held}`);
  }
  if (tally.returnedByHand > 0) return wrong;
  for (const name of CHARGES) {
    const onNoSeat =
      name === "deposit" ? books.returnedWithNoSeatCents - books.parkedRefundCents : 0;
    const held = heldFrom(sources, name) + (books.waitingForDesk[name] ?? 0) + onNoSeat;
    if (held !== kept(tally.charges[name]))
      wrong.push(`${name} holds ${kept(tally.charges[name])}, the seats' sources say ${held}`);
  }
  const cash = total(Object.values(tally.cash));
  if (heldFrom(sources, "hand") !== cash)
    wrong.push(`cash is ${cash}, the seats' sources say ${heldFrom(sources, "hand")}`);
  return wrong;
}

export type FaultName =
  | "a desk invoice misses the seat"
  | "a desk invoice pays a seat its package paid"
  | "a package on a seat put back hides the money it holds"
  | "a waiting payment is still listed whole after its refund"
  | "a waiting invoice's refund rewrites the seat"
  | "a waiting invoice is counted on the seat too"
  | "a repeated payment message lands a waiting payment twice"
  | "a waiting payment's failed refund is lost"
  | "a failed refund is lost once something else pays the seat"
  | "money handed back by hand is counted again"
  | "a return by hand is dropped while a payment waits"
  | "a parked refund is taken off early"
  | "a parked refund outlives the money"
  | "a repeated group refund is not parked"
  | "a failed group refund stays listed after it is made again";

function faultOf(before: State, step: MoneyStep, after: State): FaultName | null {
  const { verb, name, tail } = read(step);
  const { tally, books } = before;
  const over = heldInBooks(after.books) - heldByShop(after.tally);
  const waited = books.waitingForDesk[name] !== undefined;
  const seats = seatsOf(books);
  if (verb === "return") return "a return by hand is dropped while a payment waits";
  if (tally.returnedByHand > 0 && over > 0) return "money handed back by hand is counted again";
  if (verb === "restore" && over < 0)
    return "a package on a seat put back hides the money it holds";
  if (tail === "again") return "a repeated payment message lands a waiting payment twice";
  if (verb === "pay" && over === 0) return "a desk invoice pays a seat its package paid";
  if (verb === "pay" && over < 0) {
    if (books.parkedRefundCents > 0) return "a parked refund is taken off early";
    return tail === "desk" ? "a desk invoice misses the seat" : null;
  }
  if (verb === "pay")
    return waiting(books) > 0 ? "a waiting invoice is counted on the seat too" : null;
  if (verb !== "refund") return null;
  if (tail === "fails") {
    const paidOtherwise = seats.some(
      ({ provider, status }) => provider === "dive_package" || (status && provider === null),
    );
    return paidOtherwise && !waited
      ? "a failed refund is lost once something else pays the seat"
      : "a waiting payment's failed refund is lost";
  }
  if (name === "invoice" && waited && seats[0]?.heldCents !== after.books.seats.ana?.heldCents)
    return "a waiting invoice's refund rewrites the seat";
  if (waited && books.returnedWithNoSeatCents === 0 && over > 0)
    return "a waiting payment is still listed whole after its refund";
  if (seats.length === 1) return null;
  if (over < 0) return "a parked refund outlives the money";
  return books.parkedRefundCents > 0
    ? "a repeated group refund is not parked"
    : "a failed group refund stays listed after it is made again";
}

async function openAt(ctx: { db: AppDb; shop: TestShop }, input: World) {
  const world = await openMoneyWorld(ctx, input);
  const unpaid: Charge = { captured: 0, at: null, refunds: [] };
  const start: State = {
    tally: {
      charges: { deposit: unpaid, balance: unpaid, invoice: unpaid },
      cash: {},
      returnedByHand: 0,
    },
    books: await world.books(ctx.db),
  };
  const take = async (on: AppDb, state: State, step: MoneyStep) => {
    const { tally, taken } = await takeStep(on, world, state, step);
    const next: State = { tally, books: await world.books(on) };
    const wrong = wrongIn(state, step, next);
    const fault = wrong.length > 0 ? faultOf(state, step, next) : null;
    const sources = await world.sources(on);
    const wrongSources = wrongInSources(sources, next);
    if (wrong.length === 0 && wrongSources.length > 0)
      throw new Error(`${step}: ${wrongSources.join("; ")}`);
    const seatsDisagree = entriesOf(next.books.seats).some(
      ([name, seat]) => seat?.heldCents !== sources[name]?.all,
    );
    return {
      next,
      taken,
      wrong,
      fault,
      seatsDisagree,
      sourcesSay: heldBySources(sources, next.books),
    };
  };
  return { start, take };
}

export async function replayMoney(
  ctx: { db: AppDb; shop: TestShop },
  input: World & { order: readonly MoneyStep[] },
): Promise<{ fault: FaultName | null; wrong: string[]; sourcesSay: number }> {
  const { start, take } = await openAt(ctx, input);
  let state = start;
  let said = 0;
  for (const [at, step] of input.order.entries()) {
    if (!possible(state, step, input.order.length)) throw new Error(`cannot ${step} here`);
    const { next, wrong, fault, seatsDisagree, sourcesSay } = await take(ctx.db, state, step);
    said = sourcesSay;
    if (wrong.length > 0 && at === input.order.length - 1) {
      if (seatsDisagree) sourcesDisagreeBecause(fault ?? "unnamed fault");
      return { fault, wrong, sourcesSay };
    }
    if (wrong.length > 0) throw new Error(`already wrong at ${step}: ${wrong.join("; ")}`);
    state = next;
  }
  return { fault: null, wrong: [], sourcesSay: said };
}

export async function walkMoney(
  ctx: { db: AppDb; shop: TestShop },
  input: World & { steps: readonly MoneyStep[]; maxDepth: number; mostRefunds?: number },
): Promise<{ states: number; steps: number; faults: Partial<Record<FaultName, number>> }> {
  const { start, take } = await openAt(ctx, input);
  const faults: Partial<Record<FaultName, number>> = {};
  const { states, steps } = await walkEveryState<State, MoneyStep, readonly MoneyStep[]>({
    db: ctx.db,
    start,
    startReal: [],
    maxDepth: input.maxDepth,
    steps: (state) => input.steps.filter((step) => possible(state, step, input.mostRefunds ?? 2)),
    take: async (inside, { state, real }, step) => {
      const order = [...real, step];
      const { next, taken, wrong, fault } = await take(inside, state, step);
      if (wrong.length > 0) {
        if (!fault) throw new Error(`${order.join(" > ")}: ${wrong.join("; ")}`);
        faults[fault] = (faults[fault] ?? 0) + 1;
      }
      return { accepted: taken && wrong.length === 0, state: next, real: order };
    },
  });
  const byName = Object.entries(faults).sort(([a], [b]) => a.localeCompare(b, "en"));
  return { states, steps, faults: Object.fromEntries(byName) };
}
