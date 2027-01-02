import * as iam from "aws-cdk-lib/aws-iam";
import type { InfraStack } from "../infra-stack";
import type { addBackups } from "./backups";
import type { addCdkDeployer } from "./cdk-deployer";
import type { addCostGuardrails } from "./cost-guardrails";
import type { readPreamble } from "./preamble";
import type { addRegSuit } from "./reg-suit";
import type { addSesCredential } from "./ses-credential";
import type { addSms } from "./sms";

export function addAddressLookup(
  this: InfraStack,
  ctx: ReturnType<typeof readPreamble> &
    ReturnType<typeof addRegSuit> &
    ReturnType<typeof addCdkDeployer> &
    ReturnType<typeof addCostGuardrails> &
    ReturnType<typeof addSesCredential> &
    ReturnType<typeof addSms> &
    ReturnType<typeof addBackups>,
) {
  const { envValues, mintAccessKey } = ctx;
  // 12. Address lookup for the settings address card - see ADR
  // 20260804-aws-location-address-lookup, amended by ADR
  // 20260811-address-is-one-search-box. Amazon Location Service's geo-places
  // Suggest, called *server-side* from a Next.js server action, which is the
  // whole reason this is an IAM user rather than the browser API key a Google
  // Places widget would need: the credential never reaches a browser, so
  // there is nothing to referrer-restrict and nothing spendable sitting in
  // client JavaScript.
  //
  // Its own user, not the SES or SNS one: least privilege means a geocoding
  // key can never send mail, and a mail key can never spend the geocoding
  // budget.
  const placesLookupUser = new iam.User(this, "PlacesLookupUser", {
    userName: "diveday-places-lookup",
  });
  placesLookupUser.addToPrincipalPolicy(
    new iam.PolicyStatement({
      // Suggest only. Not Autocomplete, not Geocode, not GetPlace, not
      // SearchText, and nothing from the maps or routes families - the app
      // calls exactly one operation, so that is exactly what this identity
      // can do.
      //
      // It was `geo-places:Autocomplete` until 2026-08-11. **A stack still
      // holding the old statement answers every keystroke with
      // AccessDeniedException** once the app switches operations, which the
      // card reports as the same "address lookup isn't available right now"
      // an outage does - so `cdk deploy` has to land with (or before) the app
      // release, not after it. Nothing else in the app calls Autocomplete, so
      // the reverse order is safe: this policy may be widened early.
      actions: ["geo-places:Suggest"],
      // The geo-places API is resource-less for this call shape (there is no
      // place-index resource to scope to in the standalone Places API), so
      // the action list above is the actual boundary.
      resources: ["*"],
    }),
  );

  const placesLookupKey = mintAccessKey("PlacesLookupUserAccessKey", placesLookupUser);
  // Named, not inherited. Every other AWS credential here takes `this.region`,
  // This used to be a `us-east-1` literal, written when the stack was
  // environment-agnostic and its region was whatever the operator's profile
  // happened to point at -- an accident, so the address lookup pinned itself
  // rather than ride one. The region is a reviewed constant now
  // (config/aws-regions.mjs), so the reason is gone and the literal with it.
  //
  // What has not changed is the failure mode, which is why this still says
  // which region it calls rather than leaving the SDK to a default: the SDK
  // builds `geo-places.<region>.amazonaws.com` out of this string and there
  // is no ruleset check behind it, so a region that does not serve the API
  // fails in DNS on every keystroke -- no HTTP status, no AWS exception name,
  // nothing to read but "address lookup isn't available right now". If the
  // address card goes quiet after a region move, that is the first thing to
  // check: `aws geo-places search-text --query-text test --region <region>`.
  envValues.PLACES_AWS_REGION = this.region;
  envValues.PLACES_AWS_ACCESS_KEY_ID = placesLookupKey.id;
  envValues.PLACES_AWS_SECRET_ACCESS_KEY = placesLookupKey.secret;
}
