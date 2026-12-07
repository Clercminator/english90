# English90 analytics

## Architecture

Both Vercel projects build from the same repository. The commercial domain runs production checkout. The Trainer’s commerce configuration can be disabled even though the Trainer itself is a production deployment. Analytics derives its environment from the reviewed hostname and Vercel deployment environment, independently of the commerce flag. A preview may write only to `sandbox`.

The shared TypeScript module collects optional events and posts batches of up to 20 to `/api/commerce?action=analytics-events`. The Python function validates a versioned [event catalog](../server/analytics_events.json), categories, timestamps, origin and consent. A pseudonymous visitor and a 30-minute inactivity session are shared across the English90 hosts. Each navigation has its own page view identifier. Supabase owns receipt time, deduplication and retention. Browser clocks can be inaccurate. Events more than 30 minutes old or more than two minutes in the future are rejected.

The same browser may connect its history to a verified account when it signs in on the commercial site. The server gets the user ID from Supabase Auth. A local sign-out rotates the pseudonymous identity. There is no cross-device identity reconstruction or Trainer-wide sign-in. The Trainer's existing browser-local progress and backups remain canonical for that learner.

The migration adds RLS-enabled event, receipt and withdrawal tables, order correlation columns, and an optional exact refund amount on the existing payment event. The ingestion and report RPCs are executable only by the server role. The report joins existing orders, applied payment events, entitlements and signed delivery evidence. The browser purchase event remains for compatibility with existing listeners. It does not feed revenue or authoritative conversion.

Provider references for the release review are [Supabase row-level security](https://supabase.com/docs/guides/database/postgres/row-level-security), [Vercel Git deployment](https://vercel.com/docs/git) and [Mercado Pago Orders notifications](https://www.mercadopago.cl/developers/es/docs/checkout-api-orders/notifications).

## Event catalog

| Surface | Captured events |
|---|---|
| Shared | Session start, page view, sanitized route change, visibility, active-time sample, basic navigation timing and script error category |
| Landing | Hero, purchase and benefits exposure and engagement, 25/50/75/90/100% scroll, CTA/contact, purchase form exposure/start/field errors/submission, checkout creation start/failure/redirect |
| Account | Email access requested or failed, authentication confirmed by Supabase, guide link requested or access failed |
| Trainer | Tool opened, specialization selected, daily and quiz starts/completions, vocabulary grades, quiz attempt correctness and retries, mapped guide day started, objective practice-test start/completion |
| Commercial facts | Internal order creation and checkout URL, applied Mercado Pago status including accredited payment and reversals, entitlement activation, delivery workflow and signed Resend evidence |

Optional telemetry carries fixed semantic values. It excludes entered answers, text, account or payment fields, private links and raw errors. The PDF belongs to a separate reading flow. A signed download link establishes that the link was requested and issued. Resend delivery means acceptance by the recipient's email server.

## Metrics and cohort definitions

Reports use America/Santiago day boundaries, grouping events by UTC timestamps interpreted in that zone. Reports show the last 7, 30, 60 or 90 calendar days including today. Commercial rollups are **order cohorts based on order creation date** with the latest durable outcome. Outcome timestamps remain available in the pseudonymous order timeline.

Unfiltered 7- and 30-day reports show a preceding period of equal duration when it has observed traffic. DSSS measures are tied to real features. Deconstruction uses exercise attempts and test scores. Selection uses vocabulary activity. Sequencing uses mapped guide days and the Trainer's existing routes. Stakes uses return-to-practice and retention.

| Metric | Definition |
|---|---|
| Visitors, sessions, returning visitors | Distinct pseudonymous visitor IDs, session IDs, and visitors with more than one observed session in the period |
| Exposure and engagement | At least 25% section visibility for 700 ms. Engagement adds a three-second exposure and recent interaction. |
| Active study time | Foreground samples associated with practice routes after interaction. An inactive minute stops accrual. The report shows mean and median measured seconds per visitor/session. |
| Approved purchase and gross revenue | One online order with an applied `processed/accredited` provider event. Gross sums exact CLP amounts. Grants and manual paid orders have separate counts. |
| Reimbursements and net collected | Provider-confirmed cumulative refund amounts where present. The report withholds net when orders contain unresolved disputes or a missing refund or approval amount. Net excludes processor fees and taxes. |
| Delivery rate | Orders with signed first-delivery evidence divided by those with an entitlement, per cohort. Email submission, retries and edition updates do not create another conversion. |
| Funnel | One landing session with strictly ordered event milestones, linked to its first matching checkout. The report also shows total orders and conversions for alternate paths. A missing visitor link keeps the order in commercial totals. |
| Abandonment | Landing/form/study signals mature after 30 minutes and account access after 48 hours. These are inferences recalculated after later activity. The report separately shows pending, canceled and failed payments. Inactivity uses the last observed completion, with a seven-day threshold. |
| Activation | First observed meaningful practice completion in available telemetry. Account authentication and registration are different. The report shows authenticated visitors as its account access measure. |
| Retention | Return to a completed activity on the exact Santiago calendar day 1, 7, 14 or 30 after first observed completion. Later days enter the denominator only once fully elapsed. Activity before the retention window can be absent. |
| Learning progress | Daily practice, graded exercise/test performance, guided activity day and tool use. These are measured interactions and exercise scores. The PDF and offline learning have no program-completion signal. |
| Pipeline health | Received events, latest receipt, mean delay and duplicate counts. Category-only invalid and failed ingestion logs are in Vercel. |

The private report supports source, medium, campaign, content, term, device, site, release, learning path and paid-audience filters. Individual journeys require an authorized admin and an existing internal pseudonymous visitor ID. Campaign exports contain aggregate counts and amounts. Paid audience depends on an observed visitor–order link.

In Promociones, each measured session uses its latest observed campaign tag. A visitor can appear under two channels if they visit through both. Compare engagement, purchase intent, checkouts, verified purchases and gross revenue by campaign. Measured conversion divides distinct visitors with a verified purchase linked to that same session and campaign by distinct measured visitors. The approved-purchase total also includes tagged orders without a linked visit.

## Campaign links

Open **Crear enlace de promoción** in the private report and choose the sales landing or practice platform. Enter a source, medium and campaign. Add a distinct content tag for each placement or influencer, and a term when useful. For example, use `instagram` + `influencer`, `instagram` + `paid_social`, `tiktok` + `paid_social`, `whatsapp` + `referral`, or `newsletter` + `email`. The same campaign slug lets you compare these sources and media. Use slugs of up to 100 letters, digits, underscores, hyphens or dots.

[Maca's canonical purchase link](https://english90-landing.imrtech.xyz/comprar/?utm_source=instagram&utm_medium=influencer&utm_campaign=english90_lanzamiento&utm_content=macalirvi_dm) is the default destination for the link builder. The [root landing link](https://english90-landing.imrtech.xyz/?utm_source=instagram&utm_medium=influencer&utm_campaign=english90_lanzamiento&utm_content=macalirvi_dm) remains available.

The current tab retains campaign tags through same-site navigation. Links between the public English90 sites carry the five campaign tags only, so a tagged Trainer visit can still credit a later checkout on the landing site. Checkout snapshots its last non-direct campaign into the existing order field. With consent, the same visitor can retain sticky first/last campaign values on that origin, and reporting can associate the two hosts through the shared visitor ID. A direct visit preserves a known touch. Attribution can be incomplete after browser storage limits, private browsing, device changes, blocked cookies or initially different browser contexts. Use tagged links for promotions. Untagged visits with no known campaign appear as **Sin etiqueta**. An influencer tag is an acquisition signal. No commission is calculated or paid.

## Privacy and access

- Optional capture starts only after acceptance, respects Global Privacy Control when exposed by the browser and stops on withdrawal. Rejection leaves the operational purchase path and its URL campaign tags available.
- The live hosts use `Secure`, `SameSite=Strict` cookies on `imrtech.xyz` for the consent flag and random visitor/session values. No campaign properties, commercial identifiers or account details go into those cookies. A preview uses host-only cookies. The shared parent domain means sibling hosts can receive the cookie headers. Only trusted hosts should run under that parent.
- Withdrawal deletes events for the browser's prior pseudonym and removes its order links. A one-day hashed marker rejects late batches. It preserves required purchase records. The existing support contact handles access, deletion and account-wide requests.
- The analytics retention job runs once a day where `pg_cron` exists. It defaults to 90 days. For a different approved policy configure the schedule to call `public.analytics_retention(<days>)` with 1–90 days. Verify the job run and count health after rollout.
- Grant the server-managed Supabase `app_metadata.english90_analytics_admin` boolean to the approved operator through an authorized Auth admin flow. User-editable metadata confers no access. Sign in on the same host and then open [the production dashboard](https://english90-landing.imrtech.xyz/cuenta/?view=analytics). Preview uses `/cuenta/?view=analytics` on its own host. Role removal is enforced on later server-side report requests.
- Turn on real collection only after validating the production privacy notice and consent process against the markets served. Chile's updated [personal data law](https://www.bcn.cl/leychile/navegar?f=2026-12-01&i=1209272) took effect on December 1, 2026.

## Verification and rollout

Run `npm run lint`, `npm test`, `npm run test:commerce`, `npm run build`, `npm run prepare:git`, `npm run check:public` and `npm run test:browser`. Commerce tests include a local Postgres-compatible fixture for grants, duplicates, withdrawal, isolation, campaign attribution and reversals. Browser tests intercept checkout and verify Maca's exact tags after navigating to `/comprar/`, as well as opt-in and withdrawal across both production hostnames using local assets. These tests do not create a provider order.

1. Use a dedicated staging Supabase database. With Supabase CLI v3, check the target with `supabase migration list --remote=<project-ref>`. The three historical fulfillment files were renamed to their hosted timestamps after their normalized SQL hashes matched. Their SQL and hosted history were preserved. Verify this alignment on any pre-existing staging project before pushing.
2. After confirming the target and resolving drift, run `supabase db push --remote=<project-ref> --dry-run`. The intended change on an existing English90 database is only `first_party_analytics`. Apply it with `supabase db push --remote=<project-ref>` and verify the new grants and retention job.
3. Deploy the dedicated Git branch to Vercel Preview. Set `ANALYTICS_ENABLED=true` in the selected preview environment only after confirming its credentials target the staging database. Grant an approved staging admin and verify ingest and dashboard access against that environment.
4. On the commerce preview, open `/landing.html?utm_source=instagram&utm_medium=influencer&utm_campaign=english90_lanzamiento&utm_content=macalirvi_dm`. Confirm checkout reports `environment: "sandbox"` before submitting a test purchase. Verify the approved Mercado Pago result and duplicate notification, Auth, Resend delivery, guide access, learning completion and the private dashboard. Separately check a pending payment and a refund. Validate an ordinary signed-in account receives a denial. Check the Instagram in-app browser with the campaign account where feasible. The canonical campaign URL points to the live store.
5. After preview evidence, apply the additive migration to production with the same dry-run check. Release the reviewed commit from `main` on both Vercel projects and enable `ANALYTICS_ENABLED=true` on their Production environments. Confirm that the public config returns the feature flag on each canonical host, that the report only reads production, and that the commerce settings and price still match their approved values.

For an acquisition-first rollout, set only `ANALYTICS_ENABLED=true` on both production projects. Leave `ANALYTICS_COMMERCE_ENABLED` unset until a sandbox test verifies one provider approval, entitlement, protected guide delivery, buyer access and subsequent learning. Commercial order tags and verified order totals remain available. Visitor-linked conversion, linked checkout-to-study stages and supplemental refund amounts remain unavailable during this phase.

Rollback collection by removing `ANALYTICS_ENABLED` from the affected environment and redeploying its current release. The UI and event transport stay inactive. Keep the additive migration and let retention expire historical analytics data under the approved policy. If a release rollback is required, restore the previous production deployment for each project and check both aliases, the checkout configuration and the disabled collection flag.

## Overhead and current limits

The browser queue is capped at 120 in-memory events and retries a batch up to three times. Flushes are best effort on page hide. There is one asynchronous public configuration read per loaded app entry, and the private report module loads only on the admin view. A 20-event batch is limited to 16 KB. As a sizing example, 200 daily visitors at 25 stored events each yields about 450,000 events over 90 days before deduplication and deletion. Actual storage depends on indexes and payload sizes. Monitor Vercel duration, Supabase write volume and report latency before increasing collection or adding daily materialized aggregates.

There is no advertising SDK, advertising spend or CAC/ROAS calculation. The app records basic navigation duration and categories of errors. Historical behavioral funnels, provider fees, program completion, cross-origin purchase handoff in embedded browsers and independent legal review require additional evidence. The scoped implementation does not claim a complete historic baseline or language acquisition from engagement.

## Administrator email

The production commerce project reads `ADMIN_NOTIFICATIONS_ENABLED`, `ADMIN_NOTIFICATION_EMAILS`, and the ISO 8601 cutoff `ADMIN_NOTIFICATIONS_START_AT`. Set the recipient to `davidclerc@imrtech.xyz`. Leave `ADMIN_NOTIFY_SANDBOX=false` unless a controlled Preview test is required. The existing verified `RESEND_FROM` and `RESEND_API_KEY` are used by the existing recovery job. The System section uses the same server-verified administrator role as the rest of the report.

The outbox records the first confirmed sale, refund, dispute or terminal original-guide failure per order and notification type. It timestamps confirmation in Chilean time, shows the actual order amount and masks the buyer address. Missing attribution does not affect eligibility. The test button is rate-limited and creates only a test outbox item. Provider acceptance and recipient-server delivery are shown separately when a signed Resend event arrives. A send with an unresolved outcome stops for review after six attempts or before Resend's 24-hour idempotency window expires. Review the provider record before any manual replacement email.

Customer delivery runs first. The existing shared budget defers administrator mail at 55 total messages per UTC day or 1,650 per month. Administrator reservations are also capped at 15 per day and 450 per month across environments. With one recipient, a normal paid purchase adds one administrator email to its usual customer delivery. Alerts and controlled tests consume the same budget.

To stop notifications, set `ADMIN_NOTIFICATIONS_ENABLED=false` on the commerce project and redeploy. Use a fresh `ADMIN_NOTIFICATIONS_START_AT` when intentionally resuming without sending the paused backlog. Preserve the outbox and its deduplication records. A database trigger error emits a sanitized warning and lets the commercial transaction complete. Check that warning against the commercial record if it occurs.
