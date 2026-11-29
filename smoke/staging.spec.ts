import { expect, test, type Browser, type Page } from "@playwright/test";
import { confirmPlate, signIn, submitWhatsApp } from "../e2e/support";
import { firstLink, Mailbox } from "./mail";

// Every step builds on the one before (the account it registers, the order it places), so they run in order and
// the rest are skipped after a failure.
test.describe.configure({ mode: "serial" });

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Set ${name} (see smoke/README.md)`);
  return value;
}

const domain = required("SMOKE_EMAIL_DOMAIN");
const mailbox = new Mailbox(
  required("SMOKE_MAIL_BUCKET"),
  process.env.SMOKE_MAIL_PREFIX ?? "inbound/",
  process.env.AWS_REGION || "us-west-2",
);
const staff = { email: required("SMOKE_STAFF_EMAIL"), password: required("SMOKE_STAFF_PASSWORD") };
const kitchen = process.env.SMOKE_KITCHEN || "Otay";

const runId = new Date().toISOString().replace(/\D/g, "").slice(2, 14);
const customer = {
  name: "Prueba Smoke",
  email: `run-${runId}@${domain}`,
  password: `smoke-${runId}-uno`,
  newPassword: `smoke-${runId}-dos`,
};
let orderNumber = 0;

/** Waits for the Turnstile widget to hand the form a token, which may need a click in the visible browser. */
async function passTurnstile(page: Page, submit: string) {
  const button = page.getByRole("button", { name: submit });
  console.log(`  Waiting for Turnstile on ${new URL(page.url()).pathname}; click the checkbox if it asks.`);
  await expect(button).toBeEnabled({ timeout: 120_000 });
  return button;
}

async function signedIn(page: Page) {
  await expect(page).toHaveURL(/\/cuenta$/);
  await expect(page.getByRole("button", { name: "Cerrar sesión" })).toBeVisible();
}

async function fillPickup(page: Page) {
  await page.getByLabel("Nombre").fill(customer.name);
  await page.getByLabel("Teléfono", { exact: true }).fill("664 123 4567");
  await page.getByLabel("Punto de recolección").selectOption({ label: kitchen });
}

async function kitchenBoard(browser: Browser) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await signIn(page, staff, "/kitchen/dashboard");
  await expect(page.getByText(`Cocina ${kitchen}`)).toBeVisible();
  return page;
}

/** Clicks the order's one forward step in the board column it is in. */
async function advance(board: Page, column: string, action: string) {
  await board.getByRole("tab", { name: new RegExp(`^${column}`) }).click();
  const card = board.getByRole("listitem").filter({ hasText: new RegExp(`Pedido #${orderNumber}(?!\\d)`) });
  await card.getByRole("button", { name: action }).click();
  await expect(card).toBeHidden();
}

test("the site answers over HTTPS through CloudFront with its security headers", async ({ page, request, baseURL }) => {
  const response = await request.get("/", { maxRedirects: 0 });
  expect(response.status()).toBe(200);
  const headers = response.headers();
  expect(headers["content-security-policy"]).toContain("default-src 'self'");
  expect(headers["strict-transport-security"]).toContain("max-age=");
  expect(headers["via"] ?? headers["x-cache"] ?? "").toMatch(/cloudfront/i);

  const http = await request.get(baseURL!.replace(/^https:/, "http:"), { maxRedirects: 0 });
  expect([301, 302, 307, 308]).toContain(http.status());
  expect(http.headers()["location"]).toMatch(/^https:/);

  // The health check is for localhost only.
  expect((await request.get("/api/health")).status()).toBeGreaterThanOrEqual(400);

  for (const path of ["/menu", "/ubicaciones", "/pedido"]) {
    expect((await page.goto(path))?.status(), path).toBe(200);
  }
});

test("a new customer registers and confirms the account from the email", async ({ page }) => {
  await page.goto("/registro");
  await page.getByLabel("Nombre").fill(customer.name);
  await page.getByLabel("Correo").fill(customer.email);
  await page.getByLabel("Contraseña").fill(customer.password);
  await (await passTurnstile(page, "Crear cuenta")).click();
  await expect(page.getByText("Revisa tu correo.", { exact: false })).toBeVisible();

  // Not usable before confirming.
  await page.goto("/ingresar");
  await page.getByLabel("Correo").fill(customer.email);
  await page.getByLabel("Contraseña").fill(customer.password);
  await page.getByRole("button", { name: "Iniciar sesión" }).click();
  await expect(page.getByText("Confirma tu correo antes de iniciar sesión.", { exact: false })).toBeVisible();

  const email = await mailbox.waitFor(customer.email, "Confirma tu correo");
  const link = firstLink(email);
  expect(link.origin).toBe(new URL(page.url()).origin);
  await page.goto(link.pathname + link.search);
  await signedIn(page);
});

test("the customer signs out and back in with the password", async ({ page }) => {
  await signIn(page, customer, "/cuenta");
  await page.getByRole("button", { name: "Cerrar sesión" }).click();
  await expect(page.getByRole("button", { name: "Cerrar sesión" })).toBeHidden();
  await signIn(page, customer, "/cuenta");
  await signedIn(page);
});

test("a guest builds a plate and gets a written WhatsApp order", async ({ page }) => {
  await page.goto("/pedido");
  await confirmPlate(page, { base: "Arroz", protein: "Pollo", price: "$139" });
  await fillPickup(page);
  const message = await submitWhatsApp(page);
  expect(message).toContain(`Punto: ${kitchen}`);
  expect(message).toContain("Pollo + arroz + veggies · Regular");
});

test("a signed-in WhatsApp order shows in the history with its receipt", async ({ page }) => {
  await signIn(page, customer, "/pedido");
  await confirmPlate(page, { base: "Arroz", protein: "Asada", price: "$164" });
  await fillPickup(page);
  await submitWhatsApp(page);

  await page.goto("/historial");
  const latest = page.getByRole("link", { name: /^Pedido #\d+$/ }).first();
  orderNumber = Number((await latest.textContent())!.replace(/\D/g, ""));
  console.log(`  Order #${orderNumber} for ${customer.email}`);
  await latest.click();
  await expect(page.getByText("El pago por transferencia sigue pendiente.", { exact: false })).toBeVisible();
});

test("the kitchen confirms the transfer and the customer is emailed the receipt", async ({ page, browser }) => {
  const board = await kitchenBoard(browser);
  await advance(board, "Pedido por WhatsApp", "Confirmar transferencia");

  const email = await mailbox.waitFor(customer.email, `Pedido #${orderNumber} pagado`);
  const receipt = firstLink(email);
  await page.goto(receipt.pathname + receipt.search);
  await expect(page.getByText(`#${orderNumber}`)).toBeVisible();
  await expect(page.getByText("Tu pago está confirmado.", { exact: false })).toBeVisible();

  // Through to delivered, so the watchdog never sees it sitting paid.
  await advance(board, "Pagado", "Empezar a preparar");
  await advance(board, "En preparación", "Marcar listo");
  await advance(board, "Listo", "Marcar entregado");
  await board.context().close();

  await page.reload();
  await expect(page.getByText("Entregado").first()).toBeVisible();
});

test("the customer resets the password from the email and the old one stops working", async ({ page }) => {
  await page.goto("/recuperar");
  await page.getByLabel("Correo").fill(customer.email);
  await (await passTurnstile(page, "Enviar enlace")).click();
  await expect(page.getByText("te enviamos un enlace", { exact: false })).toBeVisible();

  const email = await mailbox.waitFor(customer.email, "Restablece tu contraseña");
  const link = firstLink(email);
  await page.goto(link.pathname + link.search);
  await page.getByLabel("Nueva contraseña").fill(customer.newPassword);
  await page.getByRole("button", { name: "Guardar contraseña" }).click();
  await signedIn(page);

  const other = await page.context().browser()!.newPage();
  await other.goto("/ingresar");
  await other.getByLabel("Correo").fill(customer.email);
  await other.getByLabel("Contraseña").fill(customer.password);
  await other.getByRole("button", { name: "Iniciar sesión" }).click();
  await expect(other.getByText("Correo o contraseña incorrectos.")).toBeVisible();
  await other.close();
});

test.afterAll(() => {
  console.log(
    `\nSmoke account ${customer.email}${orderNumber ? `, order #${orderNumber}` : ""}. Remove it on the server with:\n` +
      `  cd /srv/power-meals/current && sudo -u powermeals npm run smoke:cleanup -- ${domain} --yes\n`,
  );
});
