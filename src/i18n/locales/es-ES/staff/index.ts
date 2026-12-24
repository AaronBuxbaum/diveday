import computerDives from "./computerDives.json";
// The staff message bundle for es-ES, one namespace per file.
//
// Split from a single staff.json because that file was the repo's top merge
// conflict magnet: every parallel branch adds staff copy, and one 3,500-line
// file put every addition in one another's way — the same reason seed/index.ts
// became per-scenario modules (ADR 20260807-per-area-staff-bundles). A new
// namespace is a new <namespace>.json here plus one import line; new keys in
// an existing area touch only that area's file.
//
// **A namespace can also get too big to type.** next-intl derives the key union
// from the bundle's own shape, and past a certain size TypeScript stops
// resolving new keys in it — not with an error naming the cause, but by
// rejecting a key that is demonstrably in the JSON, at some call sites and not
// others. `trips` hit that at ~560 keys: keys added to it typechecked in a
// fresh file and failed inside `trips/[id]/_components/`. Splitting the series
// copy out into `tripSeries.json` fixed it with no other change. So the
// per-area rule above is not only about merge conflicts — if a `t()` call
// rejects a key you can see in the file, the namespace is full, and the fix is
// a new one rather than a cast.
//
// pnpm check:repo locale proves the file sets match across locales and that every
// file is imported here, so a stray or orphaned namespace cannot ship.

import words from "@/i18n/locales/es-ES/words.json";
import activity from "./activity.json";
import assistsFront from "./assistsFront.json";
import backup from "./backup.json";
import benchFollowUp from "./benchFollowUp.json";
import billing from "./billing.json";
import blowout from "./blowout.json";
import boatSafety from "./boatSafety.json";
import boats from "./boats.json";
import bookings from "./bookings.json";
import calendar from "./calendar.json";
import calls from "./calls.json";
import checkIn from "./checkIn.json";
import closeout from "./closeout.json";
import counterRentals from "./counterRentals.json";
import courses from "./courses.json";
import desk from "./desk.json";
import deskAssists from "./deskAssists.json";
import disputeSheet from "./disputeSheet.json";
import divers from "./divers.json";
import diveSites from "./diveSites.json";
import dock from "./dock.json";
import emailSettings from "./emailSettings.json";
import feed from "./feed.json";
import gear from "./gear.json";
import gearRentals from "./gearRentals.json";
import howItWent from "./howItWent.json";
import inbox from "./inbox.json";
import incidentExport from "./incidentExport.json";
import incidents from "./incidents.json";
import integrations from "./integrations.json";
import lenses from "./lenses.json";
import manifest from "./manifest.json";
import orderLine from "./orderLine.json";
import orders from "./orders.json";
import participants from "./participants.json";
import platform from "./platform.json";
import print from "./print.json";
import promos from "./promos.json";
import reports from "./reports.json";
import requests from "./requests.json";
import reviews from "./reviews.json";
import schedule from "./schedule.json";
import seatDiver from "./seatDiver.json";
import settings from "./settings.json";
import shared from "./shared.json";
import shopHome from "./shopHome.json";
import staffing from "./staffing.json";
import stats from "./stats.json";
import today from "./today.json";
import tripPrep from "./tripPrep.json";
import tripSeries from "./tripSeries.json";
import trips from "./trips.json";
import waiversStaff from "./waiversStaff.json";
import whatsapp from "./whatsapp.json";
import workOrders from "./workOrders.json";

const staff = {
  computerDives,
  assistsFront,
  benchFollowUp,
  calendar,
  emailSettings,
  calls,
  staffing,
  stats,
  feed,
  gear,
  gearRentals,
  divers,
  dock,
  courses,
  counterRentals,
  diveSites,
  orders,
  platform,
  orderLine,
  print,
  promos,
  reports,
  requests,
  reviews,
  schedule,
  trips,
  today,
  tripPrep,
  tripSeries,
  manifest,
  settings,
  checkIn,
  closeout,
  howItWent,
  waiversStaff,
  shopHome,
  shared,
  whatsapp,
  billing,
  activity,
  backup,
  bookings,
  seatDiver,
  blowout,
  inbox,
  incidentExport,
  incidents,
  integrations,
  boatSafety,
  boats,
  lenses,
  participants,
  workOrders,
  desk,
  deskAssists,
  disputeSheet,
  words,
};

export default staff;
