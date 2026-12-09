# `infra/lib/infra-stack.ts` and `infra/lib/stack/`: the long form of its comments

Each section is the reasoning that sat in the comment above the named declaration, moved here so the code reads in one screen. The code keeps the first paragraph and points here. Read a section before you change what it describes; delete one when its code goes.

## GITHUB_REPO_SUB

Scopes every GitHub Actions OIDC trust condition below (S18) to this repo.
Spelled with GitHub's own casing, and it has to be: this string is embedded
in an IAM `StringLike` on `token.actions.githubusercontent.com:sub`, and
`StringLike` is case-sensitive with no ignore-case variant to reach for.

Also spelled as `owner@ownerId/repo@repoId`, not the bare `owner/repo` that
reads naturally -- GitHub now mints the `sub` claim's `repo:` segment that
way, confirmed 2026-08-12 by printing a real token's decoded claims from a
workflow run (`repo:AaronBuxbaum@5578581/diveday@1302222351:ref:refs/heads/
main`), after the trust policy, the `GitHubActionsOidcProvider`, the AWS
account, and AWS Organizations SCPs/RCPs were each individually ruled out
as the cause of "Not authorized to perform sts:AssumeRoleWithWebIdentity"
on every credentialed CI step touching `infra/`. A `StringLike` built from
the bare name (`repo:AaronBuxbaum/diveday:*`) is not a prefix of that
string, so it matches nothing -- the same failure shape, and the same
read-as-something-else risk, the casing bug once caused. Both IDs are
GitHub's own immutable identifiers (account id and repository id -- this
repo's `git remote`/API surface calls them `owner.id` and `id`), stable
across a rename or an ownership transfer, which is presumably why GitHub
started including them: a deleted-and-recreated repo of the same name
mints a different `sub` and stops matching a trust policy built this way,
closing a spoofing gap a name-only match left open.

## PUBLIC_MEDIA_PREFIXES

The media key prefixes CloudFront is allowed to serve.

Mirrors the six public `keyPrefix` values in `src/lib/platform/storage/index.ts`
(`storeCourseImage`, `storeRecapImage`, `storeDiveSiteImage`,
`storeShopLogo`, `storeShopHeroImage`, `storeArrivalImage`). The three it
deliberately omits -- `import-waivers`, `import-receipts` and
`medical-clearances` -- sit in the same bucket and hold imported medical and
financial records, and physicians' evaluations of named divers (issue
#1252). They are read server-side only and must have no route out of the
edge (issue #1013).

`shop-heroes` and `arrival` were missing until issue #1352, and the way they
failed is the argument for the completeness test below. The upload succeeds:
`s3ImageStorageProvider.upload` stores the object and hands back the public
URL whatever the edge is configured to do, so a shop saw a save and a row was
written. Every viewer then got nothing -- and not even a tidy 403, because
the default behaviour is an origin on a reserved TLD that can never resolve,
so a storefront hero and a diver's arrival photo were landing in a black hole
built for `import-waivers/`. Nothing in the app logs says so; it is the
reader's failure, not the writer's.

Adding a prefix here publishes it, so this list is checked in **both**
directions by `infra/lib/media-distribution.test.ts`: the private prefixes
must be absent, and every prefix the app writes must be either served here or
in that file's explicit private list -- never both, never neither. One
direction alone is what let two prefixes go missing while the tests stayed
green.

## MEDIA_WRITE_PREFIXES

**Every key prefix the app writes**, and therefore the exact reach of the
media uploader's write grant (issue #1349).

This is the wall behind `deleteS3Image`'s key check, not a restatement of it.
That credential holds `DeleteObject`, the only control over *which* object is
the key the caller names, and the grant used to be `arnForObjects("*")` -- so
a key that escaped its namespace was a delete anywhere in the bucket. Named
here, the worst case is a delete inside another prefix.

Wider than {@link PUBLIC_MEDIA_PREFIXES} on purpose: the app *writes* the
import and medical namespaces, it just never serves them from the edge. The
two lists answer different questions and neither is derivable from the other.

`infra/lib/media-distribution.test.ts` asserts this equals the `keyPrefix`
values in `src/lib/platform/storage/index.ts`, read out of that file rather than
restated -- because the failure mode of a short list is silent. On a missing
prefix `s3ImageStorageProvider.upload` sees a non-ok response and returns
`{ status: "failed" }` rather than throwing, so the first symptom is a shop's
upload not sticking, with nothing in the logs pointing at IAM.

## domainName

The alternate domain name the media distribution answers on, or `undefined`
for the `d111111abcdef8.cloudfront.net` one AWS assigns.

**Two context values, and neither is useful without the other.** CloudFront
will not accept an alias without a certificate covering it, and a
certificate for CloudFront must live in **us-east-1** whatever region the
rest of this stack is in. `PRIMARY_REGION` happens to be us-east-1 today
(ADR 20260924-one-region-in-us-east-1), but it is a line meant to be able
to move, so the certificate is imported by ARN rather than built here or
in `GlobalStack`, because
`stack-config.ts` joins the three stacks by nothing at synth on purpose,
and because a CDK-created certificate would not help anyway: authoritative
DNS for `dive.day` is Vercel (S17, `ses-dkim-dns` says why), so validation is
a record a human pastes there, and CloudFormation would sit on the deploy
for hours waiting for it.

So both values are facts a human establishes once and records in cdk.json,
the same shape as `cloudfrontVerified` and for the same reason: the
committed value is what keeps a workflow deploy and a laptop deploy in the
same state. `media-domain-name` in S17 is the procedure.

Half-configured is a synth-time failure rather than a silent fallback. The
quiet version of this -- ignore the alias when the certificate is missing --
deploys a distribution nobody asked for on a domain that resolves to it and
answers every request with a TLS error, and does it *looking* successful.
