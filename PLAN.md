# Power Meals — remaining work

The retail app is built and live on staging (EC2 behind CloudFront). This file is what is left before and after the production cutover to `powermealstj.com`. [`power-meals.md`](./power-meals.md) is the portfolio brief for the current app. `power-meals-v2.md` is the original build prompt. [`.cursor/rules/application.mdc`](./.cursor/rules/application.mdc) is the runtime model. Server steps are in [`docs/ec2-setup.md`](./docs/ec2-setup.md). When they disagree, follow the code.

## Launch status (2026-11-30)

**Staging is live and verified, and the next step is the [production cutover](#production-cutover).** Sections 0–11 of [`docs/ec2-setup.md`](./docs/ec2-setup.md) are done on the real server, the [smoke test](#smoke-test) passed, and backups have been restored once. `powermealstj.com` and `www` are not on the new server yet.

### How the launch is being run

- The project owner runs every AWS console click, CloudShell command and server command, then pastes the output back. An agent working on this never has AWS or server access. Give exact commands, one per code block. Multi-line pastes into the Session Manager shell got mangled, so avoid `\` continuations.
- There are two shells. Use **CloudShell** (`~ $`, us-west-2) for `aws` commands that touch IAM, S3 setup, CloudWatch, DLM or EC2. Use the **server shell** (Session Manager, `ssm-user@ip-172-31-46-240`) for everything on the box. The instance role can't read IAM. `ssm-user` needs `sudo journalctl` to see unit logs.
- Secrets (the `.env` values, passwords, the pepper, the Cloudflare token, Healthchecks ping URLs) never go into chat or the repo. The owner edits `/srv/power-meals/shared/.env` with `sudo nano`.
- Deploys: in the server shell, run `sudo /srv/power-meals/current/scripts/deploy.sh` (rollback: `… deploy.sh rollback`). It deploys `origin/main`, so push first. Releases live in `/srv/power-meals/releases/`. The current one was built from `998ee60` on 2026-11-30 (pickup scheduling, phases 1–3); `deploy.sh list` shows its number.
- Code and doc changes go on a branch in a worktree, because another session uses the main checkout. Push only when the owner says so.

### What is running

| Piece | Value |
|---|---|
| Instance | `i-0ce9e1b53c31a086c`, `t3.medium`, Ubuntu 26.04, Elastic IP `54.188.160.18`, role `power-meals-ec2` |
| Disk | `vol-047ed419aa35ce44f`, 30 GB, encrypted, tagged `Backup=power-meals` |
| Software | Node 22, PostgreSQL 18.6 and Redis 8 (both from Ubuntu), Nginx, CloudWatch agent 1.300075 |
| DNS (Cloudflare, all **DNS only**) | `origin` A → the Elastic IP; `staging` CNAME → `dsrg4j4f1c6ko.cloudfront.net` |
| CloudFront | Distribution `E38E2EYH5KY1NS` on the **Pro flat-rate plan** ($15/month, ten behaviors at most). Alternate name: `staging` only. Five behaviors, as in [section 9](./docs/ec2-setup.md#9-cloudfront-behaviors) |
| Origin certificate | Let's Encrypt via the Cloudflare DNS challenge, for the root domain, `www`, `origin` and `staging`. Expires 2027-02-26; the renewal dry run passed |
| Security group | 443 only, from the prefix list `com.amazonaws.global.cloudfront.origin-facing`. No port 80 rule: that prefix list counts as about 55 of the 60 rules a group allows |
| Timers | `notify`, `expire`, `watchdog`, `cloudfront-ips` and `backup` are installed. `dispatch` is not installed, because there are no printers or SQS queue yet |
| Staff | `cocina.{otay,plazario,plazamonarca,elpunto}@powermealstj.com` |
| `.env` | `NEXT_PUBLIC_SITE_URL` is still the staging URL and `NEXT_PUBLIC_SENTRY_ENVIRONMENT=staging`. Both change at the cutover |
| Logs and alarms | Log groups `/power-meals/app` (30 days) and `/power-meals/nginx-error` (14 days). Alarms `power-meals-{errors,watchdog,disk,memory}` go to SNS `power-meals-alerts` (email confirmed) |
| Uptime | UptimeRobot keyword monitor on `https://staging.powermealstj.com/` and HTTP monitor on `/menu`. Both move to the root domain at the cutover |
| Backups | Nightly dump to `s3://power-meals-backups-<account-id>/postgres/` (03:30 Tijuana time). The first dump was 2026-11-30 06:20 UTC, and restoring it into a scratch database matched the live row counts. DLM takes a daily disk snapshot at 11:00 UTC and keeps 7 |

### Things that bit during staging

- **Turnstile fails every browser a test drives:** Playwright Chromium, Chrome over CDP, and Chrome in WSL (error 600010). The smoke suite therefore hands the registration and reset-request forms to a person, who fills them in their own browser. See [`smoke/README.md`](./smoke/README.md).
- **Nginx `limit_req` caused 503s three times.** One page load fires many `?_rsc` prefetches; the measured peak was 64 requests/s. The limits now are `pm_general` 50 r/s with a burst of 200, `pm_auth` 30 r/min with a burst of 20, and the static paths are exempt. The app's own Redis limits (`ratelimit:*`) still apply on top: 5 logins per email, 20 per IP, and 5 registrations per IP per hour.
- **Clearing rate-limit counters:** `redis-cli -u` fails with WRONGPASS. Delete the `ratelimit:*` keys with a short `tsx` script that uses `getRedis()` from the app instead.
- **CloudFront's default behavior must allow all methods.** With GET/HEAD only, it answers POSTs with 403 "only cachable requests".
- **Smoke data** is removed with `npm run smoke:cleanup -- smoke.powermealstj.com --yes` on the server. Real test accounts created by hand are deleted with SQL, together with their orders.

### Order scheduling (deployed to staging 2026-11-30)

Plan and phases: [`docs/plans/pickup-scheduling.md`](./docs/plans/pickup-scheduling.md). Phases 1–3 are on `main` and on the staging server:

- **Pickup windows.** ASAP (up to 6 plates, while the kitchen is open) or a 1-hour window from 2 hours out (up to 6 plates) or 24 hours out (7–30 plates), up to 7 days ahead. Over 30 plates: WhatsApp. The time is in the customer's WhatsApp message, on the kitchen board (sorted by it), on the ticket, the receipt and `/historial`.
- **Guest orders are saved when sent,** behind Turnstile and 3 per hour per IP and per phone. The message names the order number, and the checkout links the receipt. Signing in on that browser attaches the order to the account.
- **Capacity and unpaid orders.** 30 plates per kitchen per window; unpaid orders count until their payment is due (sent + 2 h, or window start − 1 h if earlier). Staff can cancel an unpaid order from its card; the `expire` timer (every 5 minutes, Healthchecks.io check green) cancels overdue ones.

Decisions:

- **The customer gets the receipt link only once the payment is confirmed:** the paid-order email, or the WhatsApp template for orders without an email. A phone-only guest also sees it on the checkout right after sending, and nowhere else until then.
- **Cancellations send nothing.** If a customer asks, kitchen staff tell them on WhatsApp. The receipt of a cancelled order says it was cancelled for lack of payment.

Still to do:

- [ ] Rerun `npm run smoke` against staging. The guest order is now a hand-off: the suite prints what to fill in and waits for the order on the kitchen board
- [ ] Phase 4: the code is ready (2026-12-19): the paid-order email has the pickup time, and the WhatsApp message sends it once `WHATSAPP_TEMPLATE_NAME` is `pedido_pagado_recoger`. Still to do: when Meta approves that template (submitted 2026-11-30, in review), deploy this release and then switch `WHATSAPP_TEMPLATE_NAME`. See [WhatsApp template](#whatsapp-template)
- [x] Phase 5: the old guest snapshot claim is removed (2026-12-19). Snapshots an old release left in Redis are no longer read and expire with their session. Its full staging smoke run is the open item above

### Open items (none of them block the cutover)

- [ ] **Duplicate DLM policy?** A `power-meals daily` policy was created on 2026-11-24, and a second one (`policy-070065b2c68243c41`) on 2026-11-30. With both, the disk is snapshotted twice a day. In CloudShell, run `aws dlm get-lifecycle-policies` and delete the extra one with `aws dlm delete-lifecycle-policy --policy-id <id>`.
- [ ] **Confirm the first snapshot** after 11:00 UTC: `aws ec2 describe-snapshots --owner-ids self --filters Name=tag:Backup,Values=power-meals --query 'Snapshots[].[SnapshotId,StartTime,State]' --output text`.
- [ ] **Sentry through CloudFront** has not been checked with a test error yet.
- [ ] **Plaza Río staff row:** check `email_verified_at` and that the display name keeps its accent.
- [ ] **No MX record on `powermealstj.com`,** so replies to `pedidos@` bounce. Add mail hosting or a forwarder for the root domain. `smoke.powermealstj.com` has its own MX for SES inbound.
- [ ] **Healthchecks.io:** keep `dispatch-timer` paused until printers exist. `backup` should have turned green on its first ping (2026-11-30 06:20 UTC); confirm it.

## Already built

- [x] Platform: Next.js on Node, PostgreSQL, Redis sessions, Drizzle schema and seed
- [x] Customer auth, `/cuenta`, `/historial`, kitchen staff role
- [x] Accounts: email confirmation before first sign-in, Turnstile on registration and reset requests, password reset by email link
- [x] Catalog, cart, guest checkout, WhatsApp order ingestion (`ordered_whatsapp`, not paid). Guest orders are saved when sent, behind Turnstile and per-IP and per-phone limits
- [x] Pedido: pickup only at the four kitchens (delivery shown disabled and rejected), Arma tu platillo one confirmed plate at a time, the cart only under "Tu pedido", suggested plates behind "Ver platillos sugeridos"
- [x] Pickup time: ASAP or a 1-hour window, 30 plates per kitchen per window, payment deadlines, staff cancel and the `orders:expire` timer
- [x] Openpay checkout and webhook code, kept off until [Openpay](#openpay)
- [x] Kitchen dashboard, facility-scoped, 10s poll, sorted by pickup time, "Cancelar" on unpaid orders
- [x] Kitchen ticket outbox and print daemon. A real AWS queue has not been exercised; see [Real kitchen queue](#real-kitchen-queue)
- [x] Receipt tracker at `/pedido/success?order_ref=`
- [x] One message when an order first becomes Pagado: email if the order has an address, otherwise WhatsApp. Later kitchen steps send nothing
- [x] Observability: JSON logs ([`lib/log.ts`](./lib/log.ts)), Sentry, Healthchecks.io heartbeats for the timers and print daemons, and the `ops:watchdog` timer. Setup is in [`docs/ec2-setup.md`](./docs/ec2-setup.md#10-observability)
- [x] Tests: Vitest unit, component and integration suites, Playwright ordering flow

## Before production

Launch takes WhatsApp orders with a bank transfer. Card payment, the WhatsApp Cloud API message and kitchen printing are [turned on later](#turn-on-later); none of them blocks the launch. Neither do the [kitchen devices](#kitchen-devices) or the [privacy notice](#after-the-smoke-test): staff can use the dashboard from any phone or laptop browser.

### Code

- [x] **Database backups.** Nightly `pg_dump` to S3 (30 days), a systemd timer that pings its own Healthchecks.io check, and a written restore procedure. EBS snapshots through Data Lifecycle Manager as a second layer. See [`docs/ec2-setup.md`](./docs/ec2-setup.md#11-backups)
- [x] **Deploy script.** `scripts/deploy.sh`: check the required env vars, `npm ci`, migrate, build, restart, wait for `/api/health`, and keep the previous build to roll back to. Releases under `/srv/power-meals/releases`, see [`docs/ec2-setup.md`](./docs/ec2-setup.md#6-deploy)
- [x] **Nginx client IP behind CloudFront.** [`deploy/nginx/powermeals.conf`](./deploy/nginx/powermeals.conf) restores the viewer IP from CloudFront's origin-facing ranges, which `scripts/cloudfront-real-ip.mjs` writes and a daily timer refreshes. See [`docs/ec2-setup.md`](./docs/ec2-setup.md#7-nginx)
- [x] **Fields before hydration.** A pick or keystroke on `/pedido` before React hydrated was reset (dropdowns, radios and text alike). The order UI now sits in a fieldset that stays disabled until hydration (`components/useHydrated.ts`), with a Playwright test that holds the JavaScript
- [x] **Aviso de privacidad page.** `/aviso-de-privacidad`, linked from the footer, both registration forms and checkout. The draft text describes what the app does (data, providers, retention, the `pm_session` cookie, allergies in order notes as sensitive data) under the 2025 LFPDPPP
- [x] **CI.** [`.github/workflows/ci.yml`](./.github/workflows/ci.yml): lint, typecheck, unit and component tests and a production build on every push; integration and Playwright tests against PostgreSQL 18 and Redis 8 containers; the print daemon typecheck
- [x] Merge `pedir-change` and `observability` into the main branch and push.

### Accounts and AWS console

- [x] Sentry project and DSN
- [x] Healthchecks.io: `notify-timer`, `dispatch-timer`, `watchdog`, `backup`, the unpaid-order expiry check (added 2026-11-30, green), and the printer checks `printer-zona-rio` (Plaza Río), `printer-otay`, `printer-monarca` and `printer-punto` (El Punto). They stay in the "new" state, which does not alert, until the server or the kitchen PC first pings them
- [x] UptimeRobot account, alert email verified 2026-11-24 (monitors are added at launch)
- [x] SES: `powermealstj.com` verified, sending from `pedidos@powermealstj.com` in `us-west-2`, production access. Confirmed 2026-11-16 by `npm run email:test` to an unverified inbox
- [x] Cloudflare Turnstile widget for `powermealstj.com` (subdomains included) and `localhost`; keys go into the server `.env`
- [x] EC2 instance role `power-meals-ec2`, created 2026-11-24 ahead of the launch: `AmazonSSMManagedInstanceCore`, `CloudWatchAgentServerPolicy`, the backup bucket policy, and `ses:SendEmail` on `identity/powermealstj.com`, `identity/pedidos@powermealstj.com` **and** `configuration-set/my-first-configuration-set` (the domain's default set; SES checks it too), with the condition `ses:FromAddress = pedidos@powermealstj.com`. The local `powermeals-ses-local` user has the same statement
- [x] Backup S3 bucket `power-meals-backups-<account-id>` in `us-west-2` with versioning, encryption, public access blocked and the 30-day lifecycle rule; DLM policy `power-meals daily` (7 snapshots) for volumes tagged `Backup=power-meals`. Done 2026-11-24. The policy does nothing until the instance's volume carries that tag
- [x] ACM certificate in `us-east-1` for `powermealstj.com`, `www` and `staging`, issued 2026-11-24. Its validation CNAMEs in Cloudflare must stay for renewals
- [x] Cloudflare API token `power-meals cert` (DNS: Edit on `powermealstj.com` only, no expiry) for the origin certificate's DNS challenge, created and verified 2026-11-24. The value is in the password manager; it goes into `/etc/letsencrypt/cloudflare.ini` in section 0
- [x] SNS topic `power-meals-alerts` in `us-west-2`, email subscription confirmed 2026-11-24. Section 10 uses its ARN for the CloudWatch alarms (`aws sns list-topics --region us-west-2`)

### Server

Follow [`docs/ec2-setup.md`](./docs/ec2-setup.md) in order:

- [x] Section 0: launch the instance (encrypted volume tagged `Backup=power-meals`, the `power-meals-ec2` role, Elastic IP, `origin.powermealstj.com`), install Node 22, PostgreSQL 18, Redis and Nginx, and the origin certificate through the DNS challenge
- [x] Sections 1–5: app user, PostgreSQL, Redis with persistence on, security groups (443 from the CloudFront prefix list only; shell through Session Manager)
- [x] Staging `.env` with the `HEARTBEAT_*` URLs, Sentry `NEXT_PUBLIC_SENTRY_ENVIRONMENT=staging`, `BACKUP_S3_BUCKET`. `PASSWORD_PEPPER` is backed up with the database credentials. The production values are set at the [cutover](#production-cutover)
- [x] Deploy, seed, and one staff account per kitchen
- [x] Notify, watchdog and backup timers, with their Healthchecks.io checks green. The dispatch timer waits for the [real kitchen queue](#real-kitchen-queue)
- [x] CloudFront IP list and its timer, then Nginx
- [x] CloudFront behaviors. Sentry's `/monitoring` goes through the default behavior, which allows all methods
- [x] CloudWatch: rsyslog, agent, metric filters and the four alarms on `power-meals-alerts`
- [x] One backup run and a restore into a scratch database (2026-11-30)

### Smoke test

On `staging.powermealstj.com` (CloudFront in front of EC2), before moving DNS. `npm run smoke` passed 7/7 on 2026-11-30, and the smoke data was cleaned up afterwards.

- [x] Register, confirm the email, sign in, reset the password
- [x] WhatsApp order as a guest and signed in
- [x] Each kitchen account sees only its kitchen; marking an order paid sends the email and moves the receipt
- [ ] A test error reaches Sentry through CloudFront (not yet checked); app log lines reach CloudWatch (done)
- [x] The order flow on a real phone over mobile data: the map loaded, WhatsApp opened, and the confirmation email arrived

## After the smoke test

Once the server, services and kitchen devices are connected:

- [ ] **Aviso de privacidad.** Replace the bracketed legal name and address in `PRIVACY` ([`lib/constants.ts`](./lib/constants.ts)), create the `privacidad@powermealstj.com` mailbox, and have a lawyer review the text
- [ ] **Photography.** The food and site photos are stand-ins; replace them after a shoot

## Production cutover

This is the next step. It is the only one that changes what real customers see, so pick a quiet hour. Detailed commands are in [`docs/ec2-setup.md` section 12](./docs/ec2-setup.md#12-cutover-to-powermealstjcom).

- [ ] Check that the CloudFront ACM certificate covers `powermealstj.com` and `www`
- [ ] `.env`: `NEXT_PUBLIC_SITE_URL=https://powermealstj.com` and `NEXT_PUBLIC_SENTRY_ENVIRONMENT=production`, then deploy again. Both values are inlined at build time, so a restart is not enough
- [ ] CloudFront: add `powermealstj.com` and `www.powermealstj.com` as alternate domain names
- [ ] Cloudflare: write down the current root and `www` records, then point both at the distribution (DNS only)
- [ ] Check both names over HTTPS, place one WhatsApp order, mark it paid from the kitchen board, then delete it
- [ ] UptimeRobot: move the keyword monitor (`Power Meals`) and the `/menu` monitor to `https://powermealstj.com/`, with SSL expiry alerts on
- [ ] Watch Sentry and Healthchecks.io for the first hour. There is no static fallback (the Cloudflare Worker was deleted). Roll back a bad build with `scripts/deploy.sh rollback`, and a bad DNS change by restoring the written-down records
- [ ] Decide whether `staging` stays as an alternate name. It points at the live database after the cutover

## Kitchen devices

Not bought yet. The kitchens are Carreta 22's.

- [ ] **Dashboard screen per kitchen.** `/kitchen/dashboard` is a web page, so a tablet or phone works. Keep the screen on and the tab in front: the board stops polling while the tab is hidden, and the new-order chime needs one tap on the page before the browser lets it play
- [ ] **Printer per kitchen.** The daemon sends ESC/POS to an 80 mm printer over the network (`tcp://<ip>:9100`) or USB (`file:/dev/usb/lp0`). The restaurant's existing receipt printers work if they speak ESC/POS on Ethernet/Wi-Fi or USB; Bluetooth-only printers and label printers (ZPL, Brother) are not supported
- [ ] **Always-on computer per kitchen for the print daemon.** A tablet or phone cannot run it. A Raspberry Pi, a mini PC or an old laptop on the kitchen network is enough
- [ ] Then the [real kitchen queue](#real-kitchen-queue)

## Turn on later

These are already implemented. They stay off until the outside account exists. Turning one on does not send or print a backlog: an unconfigured channel is stored as `skipped`.

### Openpay

Do not start until sandbox credentials exist. No new payment design.

- Set `OPENPAY_MERCHANT_ID`, `OPENPAY_PRIVATE_KEY`, `OPENPAY_SANDBOX_MODE=true`, `OPENPAY_WEBHOOK_USER`, and `OPENPAY_WEBHOOK_PASSWORD`. Set `NEXT_PUBLIC_SITE_URL` before building; it is inlined at build time, including the redirect URL.
- Add the Openpay domains to the CSP in [`next.config.ts`](./next.config.ts).
- Register the webhook URL in the Openpay dashboard with those basic-auth credentials. Confirm the verification code from the `openpay.webhook` log.
- Run one real sandbox payment: pending order, redirect, webhook marks `paid` once, replay is `duplicate`, guest cart clears, `/pedido/success` shows the receipt. That first success also queues the kitchen ticket and the paid-order message.
- Home, `/menu`, the footer, and `/pedido` already follow `isOpenpayConfigured()` and switch to the card-payment copy when both keys are set.

Production keys only after the sandbox payment has worked: `OPENPAY_SANDBOX_MODE=false` and webhook `https://powermealstj.com/api/webhooks/openpay`.

### WhatsApp template

The Cloud API sender is in [`lib/whatsapp-cloud.ts`](./lib/whatsapp-cloud.ts). It sends only when all three are set:

- `WHATSAPP_TOKEN`
- `WHATSAPP_PHONE_NUMBER_ID` (the phone number id from Meta, not the display number)
- `WHATSAPP_TEMPLATE_NAME`

Two Spanish (`es_MX`) utility templates exist in Meta:

- `pedido_pagado` (Active). Body variables, in order: first name, order number, receipt link. The code sends these three for any template name except the one below.
- `pedido_pagado_recoger` (submitted 2026-11-30, in review): "Hola {{1}}, tu pedido #{{2}} está pagado. Recoger: {{3}}. Sigue tu pedido aquí: {{4}}". Variables: first name, order number, pickup time, receipt link. When `WHATSAPP_TEMPLATE_NAME` is this name the code sends all four. The pickup time is the receipt's label, for example "martes 1 de diciembre, 12:00 – 13:00" or "Lo antes posible". Switch the name only after Meta approves it and the phase 4 release is deployed.

A 10-digit Mexican number is sent as `52` plus those digits. Orders that have an email still get email only. This paid-order message is the only one the app sends a customer; cancellations send nothing. Do not use the `wa.me` link to message the customer.

### Real kitchen queue

Code is done and was verified against a local stand-in. Creating `power-meals-kitchen`, the DLQ, and the EC2 and kitchen IAM permissions is in [`docs/ec2-setup.md`](./docs/ec2-setup.md#kitchen-printing-sqs). Set `SQS_QUEUE_URL` after that. Orders already marked `skipped` are not printed. Each kitchen PC also gets `HEARTBEAT_URL` for its `printer-<kitchen>` check.

## Later improvements

- [ ] Sentry source maps (`SENTRY_ORG`, `SENTRY_PROJECT`, `SENTRY_AUTH_TOKEN` at build time), then the GitHub integration for suspect commits
- [ ] Sentry alert for a spike (more than 20 events in an hour)
- [ ] Tune `WATCHDOG_PAID_STALE_MINUTES` to kitchen hours if the overnight alert is noisy

## Routine after launch

- Weekly: Sentry triage, Healthchecks.io all green, last night's backup in S3
- Monthly: disk and CloudWatch cost, OS updates applied
- Every few months: restore a backup into a scratch database
