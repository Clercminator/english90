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
| Learning and DSSS | Partially implemented | The Trainer captures practice, score, retry, vocabulary, sequence and return events. Observed activation is first measured completion. Program completion, exam outcomes and proficiency are unavailable. |
| Data model, isolation and retention | Implemented and verified | Hosted checks confirm the migration history, RLS, server-only RPCs, indexes, both environment reports and retention job. |
| Reliability and performance | Partially implemented | Queue caps, retry, deduplication and transfer budget are tested. Timing is sampled. Complete Core Web Vitals and production load remain unverified. |
| Privacy and security | Partially implemented | Opt-in, withdrawal and ordinary-role denial have fixture coverage. The nominated verified Auth identity has server-side access metadata. No tracking before consent. Independent privacy review and device-specific coverage remain open. |
| Private dashboard and journey | Partially implemented | Browser fixtures cover access and denial, promotion comparisons, CSV and filters. The private report includes pseudonymous journeys, technical events and ingestion health. Hosted role and data need separate verification. |
| Metric definitions and cohorts | Implemented and verified | Defined Santiago period boundaries, mature retention cohorts and consent-aware denominators. Visitor conversion uses linked verified purchases in the same campaign and session. Unavailable values are distinct from zero. |
| Advertising integrations | Not applicable | Campaign tags are supported. No pixels, ad spend ingestion or ROAS calculation is active. |
| End-to-end tests and actual mobile devices | Partially implemented | Desktop browsers and emulated mobile WebKit verify application behavior. Actual Instagram in-app testing, physical devices and fresh provider payment are separate checks. |
| Rollout | Partially implemented | Reviewed migration applied and Vercel preview available. Production collection is off pending release gates. |
| Runbook | Implemented and verified | The [analytics runbook](ANALYTICS.md) defines the model, metrics, tests, deployment and rollback. |

## Recovery and database evidence

Hosted Supabase applied only `20261205190941_first_party_analytics` after matching five historical migrations by SQL hash. A transactional before-and-after check compared the original columns of nine commerce tables. Three analytics tables use RLS. Five application RPCs grant execution only to the server role. Both environment reports returned through that role, and the daily retention job is active.

Supabase denied the CLI's backup-list request. A scoped snapshot of the nine commerce tables was encrypted using Windows DPAPI, checked by decrypting in memory, and saved under `%LOCALAPPDATA%\English90\recovery`. This is a scoped recovery artifact. It does not replace whole-project backup coverage.

The verified identity `davidclerc@imrtech.xyz` was granted the server-managed `english90_analytics_admin` role. Live login and dashboard behavior require verification beyond the grant.

## Rollback

Remove or disable `ANALYTICS_ENABLED` in the affected Vercel environment and redeploy. If the application release must be rolled back, restore the preceding deployment and check both domain aliases. Keep the additive schema and commercial records in place. To revoke the dashboard role, remove only `english90_analytics_admin` from the account's server-managed app metadata. Restore commercial records only to an isolated recovery target using a reviewed procedure.
