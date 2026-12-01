import { expect, test } from "@playwright/test";
import { confirmPlate, CUSTOMER, db, latestOrder, signIn, STAFF, submitWhatsApp } from "./support";

/** Fills the customer and Otay pickup, scheduled for the first window offered, so the run works at any hour. */
async function fillPickup(page: import("@playwright/test").Page) {
  await page.getByLabel("Nombre").fill(CUSTOMER.name);
  await page.getByLabel("Teléfono", { exact: true }).fill("664 123 4567");
  await page.getByLabel("Punto de recolección").selectOption({ label: "Otay" });
  await page.getByText("Programar", { exact: true }).click();
  await expect(page.getByRole("radio", { name: "Programar" })).toBeChecked();
  const day = await page.getByLabel("Día").locator("option:checked").innerText();
  const hours = await page.getByLabel("Horario").locator("option:checked").innerText();
  // "Hoy, lunes 30 de noviembre" → "lunes 30 de noviembre, 15:00 – 16:00"
  return `${day.replace(/^(Hoy|Mañana), /, "")}, ${hours}`;
}

test("a guest passes Turnstile, and the order is saved and named in the WhatsApp message", async ({ page }) => {
  await page.goto("/pedido");
  await confirmPlate(page, { base: "Arroz", protein: "Pollo", price: "$139" });
  await confirmPlate(page, { base: "Camote", protein: "Salmón", price: "$214" });
  await expect(page.getByText("Pollo + arroz + veggies · Regular").first()).toBeVisible();
  await expect(page.getByText("Salmón + camote + veggies · Regular").first()).toBeVisible();

  await expect(page.getByRole("radio", { name: "Entrega a domicilio" })).toBeDisabled();
  const pickup = await fillPickup(page);
  const message = await submitWhatsApp(page);

  const orderNumber = Number(message.match(/quiero hacer el pedido #(\d+)\./)?.[1]);
  expect(orderNumber).toBeGreaterThan(0);
  expect(message).toContain("Método: Recolección");
  expect(message).toContain("Punto: Otay");
  expect(message).toContain(`\nRecoger: ${pickup}\n`);
  expect(message).toContain("Pollo + arroz + veggies · Regular");
  expect(message).toContain("Total estimado: $353 MXN");

  const { rows } = await db().query("select user_id, status from orders where order_number = $1", [orderNumber]);
  expect(rows).toEqual([{ user_id: null, status: "ordered_whatsapp" }]);

  await expect(page.getByText(`Guardamos tu pedido #${orderNumber}.`, { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Ver el estado de tu pedido" }).click();
  await expect(page.getByText(`#${orderNumber}`).first()).toBeVisible();
  await expect(page.getByText(pickup)).toBeVisible();
});

test("the order fields stay disabled until the page hydrates, so an early pick is not lost", async ({ page }) => {
  // Hold the JavaScript so the server-rendered page sits there un-hydrated, as on a slow phone.
  let release!: () => void;
  const scriptsHeld = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/_next/static/**/*.js", async (route) => {
    await scriptsHeld;
    await route.continue();
  });
  await page.goto("/pedido", { waitUntil: "domcontentloaded" });
  await expect(page.getByLabel("Base")).toBeDisabled();
  await expect(page.getByLabel("Nombre")).toBeDisabled();
  await expect(page.getByLabel("Punto de recolección")).toBeDisabled();

  release();
  await page.getByLabel("Base").selectOption({ label: "Arroz" });
  await page.getByLabel("Nombre").fill(CUSTOMER.name);
  // Another field's change re-renders the builder and the form; the earlier values have to survive it.
  await page.getByLabel("Proteína").selectOption({ label: "Pollo" });
  await page.getByLabel("Punto de recolección").selectOption({ label: "Otay" });
  await expect(page.getByLabel("Base")).toHaveValue("arroz");
  await expect(page.getByLabel("Nombre")).toHaveValue(CUSTOMER.name);
  await expect(page.getByRole("button", { name: "Confirmar · $139" })).toBeEnabled();
});

test("a suggested plate fills the open row without adding it", async ({ page }) => {
  await page.goto("/pedido");
  await page.getByRole("button", { name: "Ver platillos sugeridos" }).click();
  await page.getByRole("button", { name: /Pollo \+ camote \+ veggies/ }).click();
  await expect(page.getByLabel("Base")).toHaveValue("camote");
  await expect(page.getByLabel("Proteína")).toHaveValue("pollo");
  await expect(page.getByRole("button", { name: /Quitar/ })).toHaveCount(0);
});

test("the kitchen board sends anonymous visitors to sign in", async ({ page }) => {
  await page.goto("/kitchen/dashboard");
  await expect(page).toHaveURL(/\/ingresar\?next=%2Fkitchen%2Fdashboard/);
});

test("a signed-in WhatsApp order is confirmed paid by the Otay kitchen and the receipt follows", async ({ page, browser }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "One full lifecycle is enough; it writes shared rows.");

  await signIn(page, CUSTOMER, "/pedido");
  await confirmPlate(page, { base: "Arroz", protein: "Asada", price: "$164" });
  const pickup = await fillPickup(page);
  await submitWhatsApp(page);

  await expect.poll(async () => (await latestOrder(CUSTOMER.email))?.status).toBe("ordered_whatsapp");
  const order = await latestOrder(CUSTOMER.email);

  await page.goto(`/pedido/success?order_ref=${order.public_order_ref}`);
  await expect(page.getByText(`#${order.order_number}`)).toBeVisible();
  await expect(page.getByText("El pago por transferencia sigue pendiente.", { exact: false })).toBeVisible();
  await expect(page.getByText(pickup)).toBeVisible();

  const kitchen = await browser.newPage();
  await signIn(kitchen, STAFF, "/kitchen/dashboard");
  await expect(kitchen.getByText("Cocina Otay")).toBeVisible();
  await expect(kitchen.getByText(`#${order.order_number}`)).toBeVisible();
  const card = kitchen.getByRole("listitem").filter({ has: kitchen.getByText(`Pedido #${order.order_number}`, { exact: true }) });
  await expect(card.getByText(/^Recoger: \w{3} \d{1,2} \w{3}, \d{2}:\d{2} – \d{2}:\d{2}$/)).toBeVisible();
  await card.getByRole("button", { name: "Confirmar transferencia" }).click();
  await expect.poll(async () => (await latestOrder(CUSTOMER.email))?.status).toBe("paid");
  await kitchen.close();

  await page.reload();
  await expect(page.getByText("Tu pago está confirmado.", { exact: false })).toBeVisible();

  // With SES and SQS unset in this server, the outbox rows exist and are skipped, not sent.
  const { rows } = await db().query(
    `select (select status from kitchen_dispatches where order_id = $1) as ticket,
            (select status from order_notifications where order_id = $1) as message`,
    [order.id],
  );
  expect(rows[0]).toEqual({ ticket: "skipped", message: "skipped" });
});

test("the kitchen cancels an unpaid order and the receipt says so", async ({ page, browser }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Writes shared rows.");

  await signIn(page, CUSTOMER, "/pedido");
  await confirmPlate(page, { base: "Arroz", protein: "Pollo", price: "$139" });
  await fillPickup(page);
  await submitWhatsApp(page);
  await expect.poll(async () => (await latestOrder(CUSTOMER.email))?.status).toBe("ordered_whatsapp");
  const order = await latestOrder(CUSTOMER.email);

  const kitchen = await browser.newPage();
  await signIn(kitchen, STAFF, "/kitchen/dashboard");
  const card = kitchen.getByRole("listitem").filter({ has: kitchen.getByText(`Pedido #${order.order_number}`, { exact: true }) });
  await expect(card.getByText(/^Se cancela sin pago: /)).toBeVisible();
  await card.getByRole("button", { name: "Cancelar", exact: true }).click();
  await card.getByRole("button", { name: "Sí, cancelar" }).click();
  await expect(card).toBeHidden();
  await expect.poll(async () => (await latestOrder(CUSTOMER.email))?.status).toBe("cancelled");
  await kitchen.close();

  await page.goto(`/pedido/success?order_ref=${order.public_order_ref}`);
  await expect(page.getByRole("heading", { name: "Tu pedido se canceló" })).toBeVisible();
  await expect(page.getByText(`#${order.order_number}`).first()).toBeVisible();
});

test.afterAll(async () => {
  await db().end();
});
