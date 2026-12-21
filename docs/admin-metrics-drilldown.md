# Admin metrics drill-down

The website opens lists at `/admin/metrics/:metric`. Choosing an event opens
`/tailgates/:id?view=admin`. This route uses a read-only component and a separate
callable. It does not mount the normal event manager, run RSVP logic, create a
guest membership, or record ticket-page activity. The regular event URL keeps
its existing invitation and guest checks.

## Permissions and release

The dashboard remains available to users with the existing admin profile flag
or a Firebase Auth `admin` claim. The server requires a signed `admin: true`
or `metricsViewer: true` custom claim for both new callables. A profile is
user-editable and cannot authorize private event fields, user lists or
transactions. In particular, do not copy profile flags into Auth claims.

For an existing dashboard administrator who needs read-only drill-down, verify
their account independently in the target project and use the narrower
`metricsViewer` claim. Preserve unrelated claims. Refresh the sign-in session
after a claim change. The viewer claim alone does not grant dashboard access or
unlock other web admin routes. Authorization is separate in QA and production.

For releases, target the website functions `getAdminMetricRows` and
`getAdminTailgateView` before the matching Hosting build. Use the mode file
for the target project. No database migration, event backfill or Firestore
rule change is needed. Verify private, public and canceled events with a
verified viewer. Confirm a profile-only admin sees at most the existing
summary when restricted, and a regular host or signed-out visitor cannot
enter the admin pages.

## Reading the lists

- Event lists page through the existing `adminMetrics/global/tailgates`
  summaries. Upcoming lists exclude canceled and elapsed events. Dashboard
  counters can lag as events pass their start time.
- User and Stripe lists show display names and link to hosted events. Sale
  rows include confirmed purchases and legacy tickets. Refunds are separate.
  The lists omit guest data, buyer details and payment credentials.
- Trend links use the same 7 or 30 UTC calendar days as the daily buckets.
  Lists show current source records, so a deletion or later status change
  can cause a difference from historical activity.
- Search and sorting apply to loaded results. Use **Load more** to continue.
  Some batches have no matches because limits apply before filtering.

## Local verification

Run `npm test --prefix functions` and `npm run ci` with the locked dependencies.
The Playwright admin fixtures are limited to local mock tests.
