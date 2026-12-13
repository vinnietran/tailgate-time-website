# TailgateTime website · Season 3

The website is a separate repository from the Expo app. The initial source and interface review on December 13, 2026 was local. A separately authorized QA deployment and its checks are recorded below.

## Event access follow-up

The website now uses listPublicTailgates for the home page and Discover, getTailgateView for event details, and getMyTailgateViews for the dashboard. Public responses use an explicit field list. The separate RSVP page sends credentials in a POST body and accepts existing invitation URLs. A guest can see their own party. A manager can open the original event record.

Deploy the three callable functions and the companion RSVP endpoints before publishing the new website or tightening Firestore permissions. Run the browser suite and check a fresh signed-out session on both the home page and Discover. Check authenticated host tools in QA. Use the companion app's docs/EVENT_ACCESS.md to test and deploy the correct rules for each project. Production temporarily keeps broad signed-in access for older mobile builds. This remains a privacy risk until the mobile rollout is complete.

The host sitemap, canonical URLs, and share metadata use the project’s configured site domain. The signed-in dashboard still scans historical membership fields on the server to find old events. Plan an indexed membership migration as the collection grows.

## Original release blocker

**The Firestore rules in the Season 3 app source permit unauthenticated reads of entire event documents.** In the companion app at `8d1d4197`, `firestore.rules` lines 165–167 grant public get and list on `tailgateEvents`. A document can contain private event details and attendee information. The initial audit did not examine deployed rules or live data. This is a finding about the checked-in rules, not evidence of a data incident.

The website now requires explicit public visibility on its homepage, Discover, host profile callable and directly rendered host pages. It rejects conflicting private flags, drafts and cancellations. Those checks control presentation. They cannot restrict what a client is allowed to read.

Before release, provide a public listing response containing only the fields needed for public browsing. Resolve invitations through narrowly scoped server calls. Move hosts, co-hosts and attendees to permission-checked queries or callables, including the dashboard's existing collection-wide subscription in `src/hooks/useDashboardTailgates.ts`. Verify anonymous, invited, unrelated and authorized access using the emulator before changing rules. Changing the rules in isolation could break guest links, Discover and the host dashboard. The existing app discovery service requires authentication, while the website supports signed-out browsing.

## Source history

| Reference | Finding |
| --- | --- |
| Website `origin/main` · `1c61fc8` | GitHub default when inspected. Contains the November audit and checkout fixes. Used as the clean baseline. |
| Original checkout · `codex/website-audit-improvements` · `34b1244` | Same source tree as the merge. This checkout was left intact. Its local `main` was 73 commits behind the remote default. |
| Website `origin/season-2` · `f3637e8` | 23 commits behind the default with 7 branch-only commits. Two non-merge patches are unique, `e613225` for editing and photos and `e4c863b` for the paid host manifest. |
| Website `codex/season-3` | Local branch in a separate linked checkout. No existing remote Season 3 branch was found at the time of the audit. |
| Expo app `season-3` · `8d1d4197` | Visual reference for the shared pennant, stadium photos, colors, controls, and host and Discover screens. No app changes in this work. |

The older branch's **paid-ticket manifest** was absent from the new baseline. Existing guest management and ticket check-in are retained. The older manifest reads multiple ticket sources and needs a separate review of authorization, duplicates, refunds and status before porting. No older branch was merged. Git history alone cannot establish which revision is currently served in QA or production.

## Changes in this branch

- The public site, host tools, Discover, invitations and account pages use the app's light and dark palette. System mode follows the device. The theme selection is saved in the browser and applies to direct links too. Translucency is limited to navigation. Text reflows, motion respects the device preference, and the dock adapts to narrow displays.
- The home page puts hosting and discovery first. The North Lot Cookout card illustrates the guest list. Live listings remain separate. The community gallery advances only on request.
- Hosts can move directly from an event to its guest list or invitation form. The former check-in placeholder now routes to the appropriate ticket, attendance or guest tools. Active events with an end time remain available after their scheduled start.
- Private and free events keep five web steps. Ticketed events keep six. Public listings can include team and stadium tags. Ticket, payment and publishing controls remain in their original workflows.
- Discover supports Explore, For you, Saved, team and venue search, filters, lists, maps, and host profiles. Saved choices are scoped to this browser and account. Guest choices are separate. There is no cross-device synchronization. Real host ratings depend on the app's matching Firebase functions.
- Both React and the website's separate `functions/index.js` host-page renderer were updated. Direct requests to `/hosts/**` use that function via `firebase.json`. Testing only the React route would miss the direct-link implementation.
- Manual page-view analytics now use paths without query strings. The production pixel skips initial URLs with queries or fragments and the SPA skips those page-view calls. Authentication debug logging is opt-in for development. Third-party automatic collection and consent behavior still need a separate review.
- Named builds reject mismatched Firebase project IDs and mock builds. Contact and RSVP recognize QA domains. Mock browser runs use a dedicated port, disable live function proxies and block external host resolution. A missing Firebase configuration no longer grants the demo host identity.

## Local checks

Run `npm ci` in the website checkout and `npm ci --prefix functions` for the server tests. Use `npm run dev:mock -- --port 4173 --strictPort` for the loopback preview. The preview opens with a sample host. Choose **Account → Logout** to browse as a guest, then **Preview as host** on the login page to return. No credentials are needed. Plain `npm run dev` uses the environment configuration and can contact Firebase.

| Check | Result |
| --- | --- |
| ESLint and TypeScript | Passed with no errors or warnings. |
| Vite build to a separate output folder | Passed. The entry bundle and on-demand HEIC decoding libraries exceed Vite's 500 kB warning threshold. |
| Website function unit tests on Node 20 | 17 passed, including visibility and server-rendered metadata. |
| Playwright mock regression suite | 125 passed, 21 skipped by design. Twenty are live QA lifecycle cases across two browser profiles and one is the desktop sidebar-collapse case on mobile. |
| Browser layout checks | 31 routes in Chromium and WebKit at 375 px light, 1440 px dark and 390 px dark with 200% root text. Reviewed representative screens visually, including filters, private guests, creation, host profile editing and account settings. The direct server renderer was also checked with local fixtures. |

The first regression pass caught a focus restoration failure and an ambiguous filter selector. Both were corrected before the full rerun. A WebKit batch timed out on check-in and was repeated in smaller batches. Enlarging the browser root font is an approximation of accessibility text. These checks do not certify device Safari, VoiceOver or full accessibility compliance. Design references include Apple's [layout](https://developer.apple.com/design/human-interface-guidelines/layout), [typography](https://developer.apple.com/design/human-interface-guidelines/typography), [materials](https://developer.apple.com/design/human-interface-guidelines/materials) and [accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility) guidance.

## Remaining risks and verification

- The repository tracks `.env` and 92 files under `dist/`, around 22 MB at the baseline. Both were left intact. A generated bundle can diverge from source. Establish a reproducible build from reviewed source and inventory configuration before removing tracked output or rotating any credentials. Never infer the deployment target from the branch name.
- The website and Expo app have separate Firebase functions codebases. Inventory function ownership and targets before any future release. Avoid a blanket functions deployment from either checkout. Confirm all configured services belong to the intended environment, including Maps, Storage and payment callbacks.
- The original stylesheet still contains legacy layout rules in a lower-priority layer. Further cleanup should follow route-level coverage, especially for administrator screens.
- The initial preview used fixtures or unavailable states. Live lifecycle tests that publish events or start checkout were excluded.

## QA follow-up · December 13, 2026

The Season 3 website was deployed to [lot-legends QA](https://lot-legends.web.app/) with the project explicitly selected. The build used an isolated source tree, the local QA configuration and `npm run build:lot-legends`. Tracked `dist/` files were excluded. The compiled settings matched QA and 17 served pages and assets matched the new build byte for byte. Production, Expo and Firestore rules were unchanged.

- Firebase rejected the retired Node 20 runtime. The website functions package now requests Node 22. Only `ensureHostProfile`, `saveHostProfile`, `initializeHostProfileOnFirstEvent`, `getPublicHostPage` and `renderHostPage` changed in the QA function inventory. The other 66 function hashes stayed the same. Firebase reported a build-image cleanup failure that may incur storage charges. It also flagged the Functions SDK for a future upgrade.
- Guest pages defer reads of schedules and posts until sign-in. The dashboard now uses the attendee, legacy user and buyer fields allowed by the access rules. Only confirmed purchases count toward the buyer relationship. Signed-in testing no longer produced the four rejected ticket queries.
- The first WebKit run sometimes took about 32 seconds to display Discover. Five paired tests using public QA data showed all 25 listings within a second with [Firestore long polling](https://firebase.google.com/docs/reference/js/firestore_.firestoresettings#firestoresettingsexperimentalforcelongpolling) on WebKit. Four default connections missed the eight-second cutoff. Other browsers keep the default transport.
- ESLint, TypeScript, the QA build and 17 Node 22 function tests passed. The final mock browser suite passed 127 tests with 21 intentional skips.
- Live checks covered Discover list and map, text search, admission filters, browser bookmarks, detail pages, guest feed sign-in, appearance and protected routes. All 25 public listings were free. Three direct host pages matched the public callable response. These hosts had no upcoming public events.
- The existing QA account passed sign-in, dashboard tabs, host history, event details, feed loading, the check-in hub, editor preview, the first two private creation screens and logout in Chromium and mobile-sized WebKit. Opening the dashboard called `ensureHostProfile` and initialized a default public QA profile. The public sitemap count rose from two to three. No event was published, invitation sent, guest checked in or payment started.
- WebKit reported canceled Firestore streams when the automation replaced an active page with a different URL. Both guest and host checks passed without those errors using in-app navigation and separate tabs. This was browser automation, with no physical iPhone test. The guest feed was reviewed at standard and 200% root text. The enlarged desktop wordmark wraps. The test listings did not exercise a published timeline.
- The original rule review remains open. QA smoke testing did not validate access to private records, host edits, invitation delivery, paid listings, checkout, refunds, payouts, ticket scanning or administration.
