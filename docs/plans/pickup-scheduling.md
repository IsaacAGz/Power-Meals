# Pickup scheduling

Customers choose when they pick up: as soon as possible, or a 1-hour window up to 7 days ahead. Built in five phases, each its own branch, merge and (optional) deploy. The app works after every phase.

## Rules

| Order size (plates) | ASAP ("Lo antes posible") | Scheduled window |
|---|---|---|
| 1–6 | Only while the kitchen is open (and, from phase 3, the current window has room). Otherwise the first window is preselected. | Starts at least 2 hours from now |
| 7–30 | Not offered | Starts at least 24 hours from now |
| 31+ | Not offered: "Escríbenos por WhatsApp" | Not offered |

- A plate is one meal per unit of quantity; a package counts all of its meals (`CartView.mealCount`).
- Windows are 1 hour, inside the chosen kitchen's hours for that day (`lib/kitchens.ts`); the last one ends at closing time. Closed days have none. Up to 7 days after today.
- All times are `America/Tijuana`, daylight saving included. Orders store UTC instants.
- The server builds the windows (`GET /api/pickup-windows`) and re-checks the chosen one when the order is placed. Never trust the client's choice or clock.
- From phase 3: 30 plates per kitchen window, counting every order that is not cancelled. ASAP orders count against the window they were placed in.

## Phases

### Phase 1 — pickup windows on orders (merged, deployed to staging 2026-11-30)
- `orders.pickup_window_start` / `pickup_window_end` (both null = ASAP).
- `lib/orders/pickup-window.ts`: windows, the check, labels. Pure, shared by browser and server.
- `GET /api/pickup-windows?punto=&platos=`; `POST /api/orders/whatsapp` and `/api/checkout` validate `recoger` ("asap" or a window start).
- Checkout "¿Cuándo recoges?"; the customer's WhatsApp message gets `Recoger: …`.
- Guests keep today's flow; the Redis snapshot carries the validated window and the claim keeps it.
- Kitchen board shows the pickup time and sorts by it; the printed ticket gets an optional `pickup` line; `/historial` and the receipt show it.
- Owner task: submit the phase 4 WhatsApp template to Meta.

### Phase 2 — guest orders saved when sent (merged, deployed to staging 2026-11-30)
- Guest WhatsApp orders are inserted as `ordered_whatsapp` (unpaid) on send; cart cleared.
- Turnstile on the guest send; 3 guest orders per hour per IP and per phone.
- Message starts with "Pedido #123"; after sending, the page shows the number and the receipt link.
- Sign-in or registration on the same browser attaches the session's guest orders to the account (Redis set per session).
- The old snapshot-claim path stays one release for orders sent just before the deploy.
- e2e uses Turnstile test keys; the smoke suite hands the guest order form to a person and uses a `smoke.` email.

### Phase 3 — capacity and releasing unpaid orders (merged, deployed to staging 2026-11-30; `expire` timer and its Healthchecks.io check installed)
- 30 plates per kitchen window; full windows hidden; per-kitchen advisory lock and recount in the order transaction.
- `orders.payment_due_at` = earlier of sent + 2 h and window start − 1 h. Unpaid orders past it stop counting.
- "Cancelar" on unpaid kitchen cards; `power-meals-expire` timer cancels overdue unpaid orders.
- Owner task: install the timer on the server (docs/ec2-setup.md, "Unpaid-order expiry") and, optionally, a Healthchecks.io check for `HEARTBEAT_EXPIRE_URL`.
- Also: the watchdog's `orders.paid_not_started` waits until 30 minutes before a scheduled order's window, and `orders.unpaid_overdue` reports the expiry timer not running. A cancelled WhatsApp order's receipt says it was cancelled for lack of payment.
- Deploy note: migration 0008 backfills the deadline for unpaid orders. An order the old release places in the seconds between the migration and the switch has no deadline, so it neither counts toward capacity nor expires; staff cancel it by hand if it is never paid.

### Decisions after deploying (2026-11-30)

- The receipt link reaches the customer only when the payment is confirmed: the paid-order email, or the WhatsApp template when the order has no email. A phone-only guest also sees it on the checkout right after sending. The customer's own WhatsApp message carries the order number, not the link.
- A cancellation (by staff or by the expiry timer) sends nothing. Kitchen staff tell the customer on WhatsApp if asked.

### Phase 4 — pickup hour in the paid-order message (code ready 2026-12-19; template switch waits on Meta)
- New template `pedido_pagado_recoger` (es_MX, Utility): "Hola {{1}}, tu pedido #{{2}} está pagado. Recoger: {{3}}. Sigue tu pedido aquí: {{4}}".
- The WhatsApp notification sends four variables once `WHATSAPP_TEMPLATE_NAME` is the new name, and three for any other name; the paid-order email gets the same line (`Recoger: …`) whatever the template.

### Phase 5 — cleanup (snapshot claim removed 2026-12-19)
- Removed the snapshot-claim path: sign-in, email verification and password reset now only attach the session's saved guest orders. A snapshot an old release left in Redis is no longer read and expires with its session.
- Docs pass done; a full staging smoke run is still to do (owner).
