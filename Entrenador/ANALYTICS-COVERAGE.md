# English90 analytics coverage and rollout evidence

This matrix follows the original **End-to-End Product Analytics, Conversion Tracking & Admin Dashboard** brief. Application tests use controlled fixtures. Provider confirmation, device behavior and production collection require separate evidence.

| Original requirement | Status | Evidence and limits |
|---|---|---|
| Preserve commerce and Trainer functionality | Implemented and verified | Existing order, payment, delivery, manual recipient and progress models are reused. Commerce regression tests cover those paths. |
| First-party architecture | Implemented and verified | Shared browser collector, existing server endpoint, versioned schema, deduplication and SQL reporting. |
| Visitor, session, page and user identity | Implemented and verified | Browser tests cover shared pseudonyms, session continuity and withdrawal. Device changes can separate identities. |
| Campaign attribution and influencer links | Implemented and verified | Browser and SQL fixtures cover both purchase entries, campaign tags, direct returns, first touch and purchase attribution. Campaign tags do not establish a commission. |
| Landing instrumentation and form friction | Partially implemented | Times section visibility, records scroll milestones and categories of form errors, and captures checkout events. Dead clicks and repeated-click diagnostics are unavailable. |
| Abandonment inference | Partially implemented | Time thresholds use the last observed action. Closed tabs and missing events can leave the reason unknown. |
| Payment, refunds and revenue | Implemented but not verified | Local tests cover provider-shaped state, idempotence, refunds, unknown amounts and separate free grants. Fresh provider-backed campaign payment remains a release gate. |
| Guide delivery and access | Partially implemented | Order, entitlement and signed Resend evidence feed the report. The app observes guide link requests. Offline study and PDF reading are unavailable. |
| Learning and DSSS | Partially implemented | The Trainer captures practice, score, retry, vocabulary, sequence and return events. A ten-question sandbox completion was recorded using iPhone WebKit emulation. Program completion, exam outcomes and proficiency are unavailable. |
| Data model, isolation and retention | Implemented and verified | Hosted checks confirm the migration history, RLS, server-only RPCs, indexes, both environment reports and retention job. |
| Reliability and performance | Partially implemented | Queue caps, retry, deduplication and transfer budget are tested. Timing is sampled. Complete Core Web Vitals and production load remain unverified. |
| Privacy and security | Partially implemented | Hosted sandbox ingestion accepted an opted-in visitor. A disposable verified account received HTTP 403. Browser fixtures cover withdrawal and cross-site cookies. Independent privacy review and device-specific coverage remain open. |
| Private dashboard and journey | Partially implemented | The nominated verified administrator opened the hosted sandbox report. Local tests cover CSV, filters and promotion comparisons. The private report includes pseudonymous journeys, technical events and ingestion health. Verified purchase and production metrics remain pending. |
| Metric definitions and cohorts | Implemented and verified | Defined Santiago period boundaries, mature retention cohorts and consent-aware denominators. Visitor conversion uses linked verified purchases in the same campaign and session. Unavailable values are distinct from zero. |
| Advertising integrations | Not applicable | Campaign tags are supported. No pixels, ad spend ingestion or ROAS calculation is active. |
| End-to-end tests and actual mobile devices | Partially implemented | 81 focused browser cases, including seven promotion links followed by a direct return, passed. Hosted Android Chrome emulation reached checkout, and iPhone WebKit emulation recorded learning. Actual Instagram in-app testing, physical devices and fresh provider payment remain open. |
| Rollout | Partially implemented | Reviewed migration applied and Vercel preview available. Production collection is off pending release gates. |
| Runbook | Implemented and verified | The [analytics runbook](ANALYTICS.md) defines the model, metrics, tests, deployment and rollback. |

## Recovery and database evidence

Hosted Supabase applied only `20261205190941_first_party_analytics` after matching five historical migrations by SQL hash. A transactional before-and-after check compared the original columns of nine commerce tables. Three analytics tables use RLS. Five application RPCs grant execution only to the server role. Both environment reports returned through that role, and the daily retention job is active.

Supabase denied the CLI's backup-list request. A scoped snapshot of the nine commerce tables was encrypted using Windows DPAPI, checked by decrypting in memory, and saved under `%LOCALAPPDATA%\English90\recovery`. This is a scoped recovery artifact. It does not replace whole-project backup coverage.

The verified identity `davidclerc@imrtech.xyz` was granted the server-managed `english90_analytics_admin` role and authenticated to the sandbox dashboard through Supabase Auth. The verified ordinary test account received HTTP 403. The temporary Auth entries created for these tests were cleaned up.

## Sandbox and production status

- Both Maca URLs returned HTTP 200 on the currently deployed production landing. The production checkout still reports 59,990 CLP. Both websites remain on the preceding application release, and the production analytics table has zero production events.
- The hosted sandbox stored opted-in visits, section and scroll events, purchase intent and checkout interactions. The administrator filtered the live sandbox dashboard to Maca's DM campaign and saw one attributed checkout. The sandbox report showed zero approved purchases for that campaign.
- The attributed sandbox order is `ORDTST01M9418ZS0MATNEQ5B3PBEJ4XV`. Mercado Pago returned `created` with no payment transactions, and the application order was pending. Automated Chromium, Chrome and Edge could not render the payment form. Edge recorded a redirect to the provider's `/crawlers` page and a HTTP 403 verification response. Manual completion in an incognito browser using official test data is the remaining payment gate. No entitlement or delivery exists for this test order.
- The sandbox accepted the completion of a ten-question practice activity through an emulated iPhone WebKit browser. This checks learning ingestion independently of payment and PDF delivery.

## Rollback

Remove or disable `ANALYTICS_ENABLED` in the affected Vercel environment and redeploy. If the application release must be rolled back, restore the preceding deployment and check both domain aliases. Keep the additive schema and commercial records in place. To revoke the dashboard role, remove only `english90_analytics_admin` from the account's server-managed app metadata. Restore commercial records only to an isolated recovery target using a reviewed procedure.
