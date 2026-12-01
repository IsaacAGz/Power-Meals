# Staging smoke suite

A real browser against the deployed site (`https://staging.powermealstj.com` by default), with real SES email. Confirmation, password-reset and paid-order emails go to addresses on `smoke.powermealstj.com`; SES receives them and saves each one to S3, where the suite reads it. Mail for `powermealstj.com` itself is untouched.

It runs, in order:

1. HTTPS through CloudFront, CSP and HSTS headers, HTTP redirects to HTTPS, `/api/health` closed from outside.
2. Register `run-<time>@smoke.powermealstj.com` (you submit this form, see below), sign-in refused before confirming, open the confirmation email, land signed in.
3. Sign out and back in.
4. Guest order (you place it, signed out, with a `guest-<time>@smoke.powermealstj.com` email): it shows on the kitchen board with its pickup time, the kitchen confirms the transfer, the "Pedido #N pagado" email reaches that address, and the order is moved through to delivered.
5. Signed-in WhatsApp order: it shows in `/historial`, the receipt says the transfer is pending.
6. The kitchen account confirms the transfer, the "Pedido #N pagado" email arrives, its receipt link says paid, then the order is moved through to delivered.
7. Password reset from the email (you submit the request); the old password stops working.

The manual check stays manual: place one order from a real phone on mobile data.

## One-time AWS setup (us-west-2, same region as SES sending)

1. **SES identity.** SES → Identities → Create identity → Domain `smoke.powermealstj.com`, Easy DKIM on. Add the three DKIM CNAMEs in Cloudflare (DNS only) and wait for "Verified". While SES is in the sandbox this is also what lets SES send to these addresses.
2. **MX record.** Cloudflare → DNS → MX, name `smoke`, mail server `inbound-smtp.us-west-2.amazonaws.com`, priority 10.
3. **Bucket.** S3 → Create bucket `power-meals-smoke-mail-<account-id>` in us-west-2, Block all public access on. Lifecycle rule: expire current objects after 7 days. Bucket policy, so SES can write:

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [{
       "Sid": "SesInbound",
       "Effect": "Allow",
       "Principal": { "Service": "ses.amazonaws.com" },
       "Action": "s3:PutObject",
       "Resource": "arn:aws:s3:::power-meals-smoke-mail-<account-id>/inbound/*",
       "Condition": { "StringEquals": { "AWS:SourceAccount": "<account-id>" } }
     }]
   }
   ```

4. **Receipt rule.** SES → Email receiving → Rule sets. If no rule set is active, create `power-meals` and set it active (only one can be active per region; if one already is, add the rule to it). Create rule `smoke-to-s3`: recipient condition `smoke.powermealstj.com`, action **Deliver to Amazon S3 bucket** with the bucket above and object key prefix `inbound/`.
5. **Read-only key for this machine.** IAM → Users → `powermeals-smoke-reader`, no console access, inline policy:

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       { "Effect": "Allow", "Action": "s3:ListBucket", "Resource": "arn:aws:s3:::power-meals-smoke-mail-<account-id>" },
       { "Effect": "Allow", "Action": "s3:GetObject", "Resource": "arn:aws:s3:::power-meals-smoke-mail-<account-id>/inbound/*" }
     ]
   }
   ```

   Create an access key and store it as a profile: `aws configure --profile powermeals-smoke` (region `us-west-2`).

To check the mail path before staging exists, send any email to `test@smoke.powermealstj.com` and look for a new object under `inbound/`.

## Running it

Create `.env.smoke` in the repo root (ignored by git):

```bash
AWS_PROFILE=powermeals-smoke
AWS_REGION=us-west-2
SMOKE_BASE_URL=https://staging.powermealstj.com
SMOKE_EMAIL_DOMAIN=smoke.powermealstj.com
SMOKE_MAIL_BUCKET=power-meals-smoke-mail-<account-id>
SMOKE_MAIL_PREFIX=inbound/
SMOKE_KITCHEN=Otay
SMOKE_STAFF_EMAIL=cocina.otay@powermealstj.com
SMOKE_STAFF_PASSWORD=...
```

```bash
npm run smoke
```

Registration, the password-reset request and guest orders are behind Turnstile, which refuses any browser a test drives, so the suite hands those three forms to you: it prints what to fill in, you submit the form in your own browser, and it waits up to four minutes for the email (or, for the guest order, for the order to show on the kitchen board) and carries on. Place the guest order signed out, for example in a private window; you don't need to send the WhatsApp message it opens. Everything else runs by itself. The test browser is visible; set `SMOKE_HEADLESS=1` to hide it. A failed step skips the rest; the trace is in `test-results/smoke/` (`npx playwright show-trace <file>`).

## Cleaning up

The run ends by printing the cleanup command. On the server, it deletes the customers on the smoke domain, their orders (with lines, status events, outbox rows and payments) and their sessions. Kitchen staff accounts are never touched, and the domain must start with `smoke.`.

```bash
cd /srv/power-meals/current
sudo -u powermeals npm run smoke:cleanup -- smoke.powermealstj.com        # counts only
sudo -u powermeals npm run smoke:cleanup -- smoke.powermealstj.com --yes  # deletes
```

Order numbers are a sequence, so the next real order skips the numbers the smoke orders used.
