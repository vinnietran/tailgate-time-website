# Admin metrics drill-down

The website opens lists at `/admin/metrics/:metric`. Choosing an event opens
`/tailgates/:id?view=admin`. This route uses a read-only component and a separate
callable. It does not mount the normal event manager, run RSVP logic, create a
guest membership, or record ticket-page activity. The regular event URL keeps
its existing invitation and guest checks.

## Permissions and release

The existing dashboard and summaries use the admin profile flag or the
Firebase Auth `admin` claim. Both new callables also check a separate
server-issued `metricsViewer: true` claim and the owner's project, UID and
email from the verified ID token. A general admin claim, an editable profile
or a viewer claim assigned to a different account cannot unlock these calls.

Each entry in `functions/metrics-owner.json` is the SHA-256 hex digest of
`JSON.stringify([projectId, uid, email.trim().toLowerCase()])`. This keeps
personal identifiers out of source. Unknown projects, replacement accounts
and changed email addresses fail closed. Changing owners requires verifying
the new identity independently and updating the binding for that project.
Never assign claims from profile flags. Preserve unrelated claims and refresh
the sign-in session after a change. A viewer claim alone does not grant
dashboard access or unlock other admin routes.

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
