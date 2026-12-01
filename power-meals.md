# Power Meals

Source brief for a portfolio case study. Rewrite this in the portfolio's voice. Keep the facts. Do not add metrics, client quotes, revenue, or launch claims that are not in this document. Power Meals is a real business; the site is being launched for it, so keep what is live and what is not stated as this document states it.

The runtime model for anyone changing the code is [`.cursor/rules/application.mdc`](./.cursor/rules/application.mdc). This file is the case-study source. When they disagree, follow the code.

## One-line summary

Spanish-language ordering site for a Tijuana meal-prep kitchen. Customers build plates or pick weekly packages, choose a pickup time, then place an order that the kitchen tracks. Live checkout is WhatsApp plus a bank transfer. Accounts, a kitchen dashboard, and a receipt tracker are part of the site. Card checkout is built and stays off.

## Role

I designed and built the product end to end: information architecture, visual system, plate builder, cart, accounts, order pipeline, kitchen board, map, and the print and notification outbox.

## The product

Power Meals is a local meal-prep brand in Tijuana, Baja California. It cooks in the kitchens of Carreta 22, a Tijuana restaurant group and one of its two partners. The offer is weekly high-protein meals, cooked and packed so the customer heats and eats. The audience is urban and local: people training, working, and ordering in Spanish (Mexico).

The banner is: **Comida real. Energía real. Resultados reales.**

The first version was a static brand site whose only conversion was a `wa.me` link. The kitchen already sold through WhatsApp and a bank transfer, so the useful job was a complete, readable order instead of a blank "hola, quiero pedir." That path is still the live one. The current app keeps it and adds the records the kitchen needs: a priced cart, an order row, a status the customer can watch, and a board for the staff at each kitchen.

There is still no card charge on the live path, and no WhatsApp Business message to the customer until a template is approved. The business number on the public `wa.me` links is +1 619 600 1137. That link only opens a chat the customer starts. It is not how the site messages them after an order is paid.

## Pages

| Route | What it does |
| --- | --- |
| `/` | Brand home. Full-viewport split hero, how ordering works, a menu strip, a map teaser, and a closing call to order. Copy switches when card payment is on. |
| `/nosotros` | Editorial about page. Origin story and what the kitchen cares about: local ingredients, protein, ready-for-the-week packaging, and proximity. |
| `/menu` | Menu of suggested plates, filtered by protein (Pollo, Res, Pescado) or goal (Alto en proteína, Alto en carbohidrato, Bajo en calorías). Each plate can start an order. Copy switches when card payment is on. |
| `/ubicaciones` | Map of the four kitchens. Choosing one flies the map there. Pickup at checkout uses these same kitchens. |
| `/proyectos` | Partners: Casa Toro (cabin rentals) and Carreta 22 (restaurants), each with its logo and web or Instagram links, plus a call to `/contacto` for gyms, offices, and events. |
| `/contacto` | Requests from gyms (become a public pickup point), offices (a plan for a team), and catering. The form emails the request to the business through SES. |
| `/pedido` | Plate builder, suggested plates, POWER packages, cart, pickup time, and checkout. |
| `/pedido/success`, `/pedido/cancel` | Sessionless receipt by `order_ref`. The success page shows each kitchen step and polls until the order is completed or cancelled. |
| `/ingresar`, `/registro`, `/cuenta`, `/historial` | Customer sign-in, registration, profile, and order history. |
| `/verificar` | Email confirmation link. Opening it signs the person in. |
| `/recuperar`, `/recuperar/nueva` | Password reset request and the one-time new-password page. |
| `/aviso-de-privacidad` | Privacy notice under the 2025 LFPDPPP, linked from the footer, registration, and checkout. The legal name and address are still placeholders. |
| `/kitchen/dashboard` | Staff only, scoped to one kitchen. Marketing header and footer are hidden. |

Shared chrome: sticky header (Power Meals wordmark, nav, persistent "Pedir" button, theme toggle, full-screen mobile menu), footer with the WhatsApp number, and a skip link.

## Ordering

The sellable catalog is not a list of fixed dishes. It is proteins, carb bases, portion sizes, suggested plates, and two package families, POWER Chicken and POWER Mix. Prices are integer cents in PostgreSQL. Checkout recomputes them on the server. The total shown in the browser is a preview.

A plate is base, protein, tamaño (Regular or Plus), estilo (Balanceado or Doble carb), and salsa (Roja or Verde). The builder opens with Regular, Balanceado, and Roja already selected. Confirmar stays disabled until base and protein are chosen too. Confirming adds one cart line at quantity 1, clears the builder, and says "Listo, está en tu pedido." with a link down to the cart. The cart appears once, under "Tu pedido": a plate can change quantity (1–20) or be removed there. The cart holds at most 30 lines.

Suggested plates are hidden until "Ver platillos sugeridos." Then category chips (Pollo, Res, Pescado, Alto en proteína, Alto en carbohidrato, Bajo en calorías) narrow the list. Choosing one fills the builder. It does not add a line by itself. Packages stay on their own tab: 6, 10, or 15 meals, Regular or Plus. The customer fills one as combinations: a plate (picked from the suggestions or built from protein, base, style and salsa) and how many of the meals it covers, with "Llenar todas con" for a single plate. Premium proteins show their per-meal difference in the dropdowns, and the package cannot be added until the combinations add up to the meal count. A package is one priced header plus a slot per meal.

Checkout is pickup only, at the four kitchens on the map: Plaza Río, Otay, Plaza Monarca, and El Punto. Each location card on `/ubicaciones` shows the address, the weekly hours, and a "Cómo llegar" link to Google Maps. "Entrega a domicilio" is visible and disabled. A posted delivery is rejected. The order is assigned to the kitchen of the pickup point.

Every order also has a pickup time: "Lo antes posible" or a 1-hour window inside the kitchen's hours, from today through seven days ahead, in Tijuana time. Up to 6 plates can be ASAP while the kitchen is open, or scheduled from 2 hours out. 7 to 30 plates need 24 hours' notice. Larger orders are arranged on WhatsApp. Each kitchen takes 30 plates per window; full windows are not offered, and an ASAP order counts against the hour it was sent in. The server builds the options and checks the choice again when the order is saved, under a per-kitchen lock, so two customers cannot both take a window's last plates.

Two ways an order is born:

- **WhatsApp.** One transaction writes the order, frozen line items, a pending payment, and the first status event. Status is `ordered_whatsapp`. The cart is cleared. This is not paid and does not print. The customer's message names the order number ("quiero hacer el pedido #57") and the pickup time, and the checkout shows a link to the receipt.
- **Guest, WhatsApp.** The same order without an account, saved when sent. Guests pass Cloudflare Turnstile, and each IP and each phone number can send three an hour. Signing in on the same browser attaches the order to the account.
- **Card, only when Openpay is configured.** Status starts at `pending_payment`. The webhook re-fetches the charge. The first verified success sets `paid` and clears the cart. A WhatsApp order is never marked paid from that webhook. `POST /api/checkout` returns 503 while the keys are unset. Home, menu, footer, and the order page keep the transfer copy until both keys are set.

After a WhatsApp order, only a staff action moves it to paid. Payment is due 2 hours after sending, or 1 hour before the pickup window if that is earlier. An unpaid order holds its plates until then; after that a timer cancels it, and staff can cancel it from the board sooner. A cancellation sends no message: staff tell the customer if asked, and the receipt says the order was cancelled for lack of payment. The path is `ordered_whatsapp` → `paid` → `preparing` → `ready` → `completed`. The customer sees the same steps on `/historial` and on the receipt link, without the phone number.

The first transition to `paid` writes one notification and one kitchen ticket in that same transaction. That message is how the customer gets the receipt link: by email when the order has an address, otherwise by WhatsApp. Later steps send nothing. If the mail sender or the queue is unset, the row is stored as `skipped`, and turning the channel on later does not message or print those old orders.

## Accounts

Passwords are Argon2id with a server-side pepper, minimum 10 characters. The session cookie is HttpOnly and SameSite=Strict and holds only the session id. Redis stores the session, the guest cart, and the guest's order ids, and slides them together.

Public registration requires a Cloudflare Turnstile token. A missing or failed token does not create a user. A new account is not signed in. Redis holds a single-use confirm link for 24 hours, and Amazon SES sends it. If the sender is unset or the send fails, the new user row is not kept. Login with the right password before the link is opened tells them to confirm. A wrong password stays a generic error. Opening the link marks the email confirmed and signs them in.

Password reset is only the email link. The request form requires Turnstile and always answers the same sentence, whether or not the address exists. The link lasts one hour, sets the new password once, marks the email confirmed, and signs them in.

Kitchen staff are a separate role, tied to one facility. Public registration creates customers only. Staff accounts are created with a script.

## Kitchen

`/kitchen/dashboard` loads only the staff member's facility. It polls every 10 seconds, pauses while the tab is hidden, and rolls back an optimistic status change the server rejects. The client sends the expected current status so a double click cannot skip a step. Orders are sorted by pickup time. Staff see the pickup time, phone, fulfillment, notes, grams, style, and salsa, and on an unpaid order the payment deadline and a "Cancelar" button with a confirmation. A new order plays a short chime and shows a "Nuevo" badge. It is a web page, so it runs on a tablet or phone browser.

The ticket is an 80mm Spanish receipt with the pickup time in bold. A small Node daemon pulls one Amazon SQS queue, prints tickets for its own kitchen, and hands other kitchens' messages back. The queue has been verified against a local stand-in. A real AWS queue has not been exercised. The daemon needs an always-on computer in each kitchen and prints to a network (raw port 9100) or USB ESC/POS printer. Kitchen tablets and printers have not been bought yet.

## What is real and what is still off

Say this plainly if the portfolio mentions content or launch. Do not present stand-ins as a live catalog, a client roster, or a production deploy.

- The catalog the app prices is seeded in PostgreSQL: seven proteins, five bases, nineteen suggested plates, and POWER Chicken / POWER Mix at 6, 10, and 15 meals. Regular plates start at $139 MXN and Plus at $179 MXN. Premium proteins add a per-plate upgrade. Food and site photography are stand-in images until a shoot after the first server deploy.
- The partners on `/proyectos`, Casa Toro and Carreta 22, are real.
- The privacy notice is a draft: legal name, address, and privacy mailbox are placeholders until legal review, which comes after the server test deployment.
- Map pins are the four kitchen coordinates, with the street address and opening hours of each kitchen.
- Bank, CLABE, and account holder are intentionally absent. The kitchen sends those details on WhatsApp after the order.
- Card payment (Openpay) is implemented and off until merchant credentials exist. The site copy says transfer, not card.
- Delivery is shown and cannot be selected.
- Paid-order email needs `ORDER_EMAIL_FROM`. Paid-order WhatsApp needs an approved Spanish utility template and three Cloud API env vars. The kitchen printer needs `SQS_QUEUE_URL`. Each of those stays skipped until it is set.
- The app runs on one EC2 server behind CloudFront at `staging.powermealstj.com`, where it passed an end-to-end smoke test. The cutover of `powermealstj.com` to that server is not done. The earlier static site on Cloudflare has been taken down.

## Tech stack

- **Next.js 16** App Router on **Node**, **React 19**, **TypeScript**. Not a static export.
- **Tailwind CSS v4** (`@tailwindcss/postcss`), brand tokens in `@theme`
- **Drizzle ORM** and **PostgreSQL** for the catalog, users, orders, payments, and status events
- **Redis** for sessions, guest carts, guest order ids, rate limits, and one-time email tokens
- **Motion** (`motion/react`) for hero and scroll reveals and menu transitions
- **MapLibre GL JS** with the **OpenFreeMap** `positron` style (free, no key), recolored to the brand
- **Phosphor Icons**, bold weight. Server components import `@phosphor-icons/react/dist/ssr`
- **Argon2id** (`@node-rs/argon2`) and a `PASSWORD_PEPPER`
- **Cloudflare Turnstile** on registration, password-reset requests, and guest orders
- **Amazon SES** for confirmation, reset, and paid-order email
- **Amazon SQS** and a separate Node print daemon (`packages/print-daemon`) for kitchen tickets
- **Openpay** redirect checkout and webhook, compiled in and left off
- **Fonts:** Cabinet Grotesk (local, display), Geist (body), Geist Mono (prices)
- Money is formatted with `Intl.NumberFormat` for `es-MX` from integer cents. Timezone is `America/Tijuana`, for pickup windows too, across daylight-saving changes.
- **systemd timers** on the server for the outbox retries, expiring unpaid orders, the watchdog, and the nightly backup

`next/image` is used with `images.unoptimized: true`. Security headers, including the content security policy, are set from `next.config.ts`. The policy allows OpenFreeMap tiles and the Turnstile script and frame. `worker-src 'self' blob:` lets the MapLibre worker start.

## Visual system

Clean and minimal. Light by default, with a dark mode the visitor can switch to; the choice is applied before first paint so the page does not flash.

- Colors are role tokens in `app/globals.css` (`cream` page, `paper` card, `ink` text and inverse surface) that dark mode redefines. A few never flip: text over photos, map pins, always-dark bands.
- Light values: ink `#111111` (not pure black), paper `#FFFFFF`, cream `#F5F1E8`, one accent: Power Yellow `#F5C400`
- Muted text `#5E5A52`, hairline borders at 8% and 16% ink
- Controls and inputs use a 6px radius. Cards, photos, and the map frame use 12px. No pills.
- Buttons are shared class strings in `lib/ui.ts`: yellow primary, ink outline secondary, ink dark. Press scales to 0.98. Hover on the yellow button deepens to `#E3B500`.
- Prices use tabular monospace.
- Motion is short and eased (`cubic-bezier(0.16, 1, 0.3, 1)`). Every animation checks `prefers-reduced-motion` and renders the final state immediately when it is on.
- Copy is Spanish (Mexico). The header uses the Power Meals wordmark; UI chrome uses the lightning mark, not an emoji.

The home hero is a brand statement, not a dashboard: one headline, one short support line, two actions ("Ver menú", "Pedir"), and one full-bleed food photograph. No stat strip, no badge row, no card grid in the first viewport.

The order page has to stay usable on a phone. The builder, suggested plates, cart, and checkout are in normal document flow, so no part of the form sits under a fixed panel.

## Architecture

Marketing pages are server-rendered. Client JavaScript is limited to the interactions that need it: the mobile menu, the theme toggle, the contact form, the menu filters, the plate builder and cart, checkout, the map, auth forms, the receipt poll, and the kitchen board.

An order is one database transaction: `orders`, frozen `order_line_items`, one `payments` row, and the first `order_status_events` row. Package lines are one priced header plus zero-price slot rows. The kitchen is copied from the pickup point at that moment. Guest carts live in Redis. Logged-in carts live in Postgres. Login moves the guest cart onto the user.

Because the session cookie is SameSite=Strict, the Openpay return cannot use the session. The success and cancel pages load by `order_ref`. Openpay has one redirect URL; a failed charge is sent from the success page to the cancel page.

## Map

The locations page is a list plus a sticky map of the four kitchens. On desktop the list is on the left and the map fills the right column. On mobile the map sits on top at `60dvh` and the list follows. Mobile turns on MapLibre cooperative gestures so a vertical swipe still scrolls the page; the first gesture on the map asks for two fingers.

The home teaser does not load MapLibre until the section is within 300px of the viewport. It is non-interactive. A cream panel over the map links to `/ubicaciones`.

Markers are custom HTML: a 12px-radius black square with a yellow lightning icon. Selecting a kitchen highlights its marker and moves the camera. Reduced motion uses `jumpTo` instead of `flyTo`.

On `style.load`, `lib/map-style.ts` walks every base-style layer and repaints it: cream land, warm water and parks, white roads with hairline casings, ink labels with a cream halo. POI, transit, and building extrusions are hidden. If the tiles cannot load or WebGL fails, the same coordinates are drawn by an SVG fallback. The slot keeps its height so the page does not jump.

MapLibre's worker is copied into `public/maplibre` on install, dev, and build, and the map calls `setWorkerUrl` before `new Map()`. The worker files are gitignored because they come from `node_modules`.

## Experience from building it

These are the parts worth putting on a portfolio. They are decisions and problems, not a feature list.

### Keep the sale where the kitchen already is

The tempting version is a cart that charges a card and a chatbot that confirms it. The live version still ends in WhatsApp and a transfer, because that is how this kitchen gets paid. The app's job is to make that order complete before the chat starts, then keep a record: who it is for, which kitchen cooks it, and whether the transfer has been marked paid. Card checkout is written and switched off, so the copy on the site does not promise a payment the business cannot take yet.

### Price and assign the kitchen on the server

A plate is five choices, and a package is a header plus slots. The browser can preview a price. Checkout loads the catalog again and writes frozen line items, so a tampered total or a retired protein does not become the order. The kitchen is copied from the pickup point in the same transaction. Delivery is rejected even if someone posts it while the button is disabled.

### A guest can order without an account, and the order still has an owner

A guest's order is saved when it is sent, so the kitchen sees it and it takes its place in the pickup window. Because that row exists before anyone pays, guests pass Turnstile and a per-IP and per-phone limit first. The browser session remembers the order, and signing in there attaches it to the account. Registration itself does not sign anyone in: Turnstile, then a confirmation email, then the link. If the mail send fails, no user is kept. The receipt link works without a session, because the payment return cannot send the Strict cookie.

### A pickup window holds a fixed number of plates

Each kitchen cooks 30 plates per hour-long window. The options the customer sees leave out full windows, but two people can still pick the last plates at the same moment, so the order is checked again inside its own transaction under a per-kitchen advisory lock; the loser is asked to choose another time. An unpaid order holds its plates only until its payment is due, so an abandoned order frees the window by itself, and a timer takes it off the kitchen board. Windows are computed in Tijuana time and stay correct across daylight-saving changes.

### One paid transition, one ticket, one message

Staff move a WhatsApp order to paid. That step sets `paid_at`, marks the payment succeeded, and writes the ticket and the customer message in the same transaction. A second click, a duplicate webhook, or a later status change does not print or message again. An unconfigured mail sender or queue is stored as skipped, so turning it on later does not flush a backlog.

### A map inside a bundler is its own project

MapLibre loads a web worker relative to its own module URL. Once Next bundles the library, that URL is wrong and the map dies quietly. The fix is a small Node script that copies the worker and the shared chunk it imports, plus `setWorkerUrl` before `new Map()`. Around that: dynamic import with `ssr: false`, a lazy home teaser, cooperative gestures on phones, `jumpTo` for reduced motion, React roots inside marker elements unmounted so React 19 does not warn during cleanup, a layer-walking recolor, a CSP that allows OpenFreeMap and a same-origin worker, and an SVG fallback with the same coordinates.

### Accessibility is part of the motion and the forms

Reduced motion is checked in the reveal component, the menu filter, and the map camera. The header traps body scroll while the mobile menu is open and closes on Escape and on navigation. Form errors sit on the fields. The kitchen board and the receipt poll update in place. Focus rings use the ink token, so they keep their contrast in both themes. The skip link is the first thing in the page.

## Suggested portfolio framing

**Title:** Power Meals

**Subtitle:** Ordering platform for a Tijuana meal-prep kitchen, from plate builder to kitchen ticket

**Tags:** Next.js, React, TypeScript, Tailwind CSS, PostgreSQL, Redis, MapLibre

**Highlight three things:**

1. A plate builder that confirms one meal at a time, previews a price, and lets the server recompute the total and the kitchen at checkout. Pickup is the four kitchens on the map. Delivery cannot be submitted.
2. A WhatsApp order with a pickup time, checked against each kitchen's 30-plate windows, that is not paid until staff say so, then prints one ticket and sends one receipt message. Unpaid orders expire on their own.
3. A brand-recolored MapLibre map that lazy-loads, respects reduced motion, and falls back to a drawn map of the same four kitchens.

## Do not claim

- Live sales, traffic, conversion, or a launched client engagement
- That card payment is available to customers, or that a WhatsApp order is paid when it is placed
- That the site messages customers on WhatsApp today, or that a real kitchen printer has taken a ticket from AWS
- That delivery is available
- That the food or site photography is final
- That the privacy notice is final
- A production launch on `powermealstj.com`. The server is live only as staging
