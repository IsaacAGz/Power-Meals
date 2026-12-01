import { expect, test, type Page } from "@playwright/test";
import { CUSTOMER, signIn, STAFF } from "./support";

// In a production build a blocked script or a thrown error does not show an overlay; the page just stops
// working. Next's dev server needs `eval`, which the CSP forbids, so this only runs with E2E_SERVER=build.
test.skip(process.env.E2E_SERVER !== "build", "Needs the production build (npm run test:e2e:build)");

const PUBLIC_PAGES = [
  "/",
  "/menu",
  "/nosotros",
  "/proyectos",
  "/contacto",
  "/ubicaciones",
  "/pedido",
  "/ingresar",
  "/registro",
  "/recuperar",
  "/aviso-de-privacidad",
];

/** Records CSP violations and uncaught errors from the moment the page starts loading. */
async function watchPage(page: Page) {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(`uncaught: ${error.message}`));
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) => {
      console.warn(`csp-violation ${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  page.on("console", (message) => {
    if (message.text().startsWith("csp-violation")) problems.push(message.text());
  });
  return problems;
}

async function visit(page: Page, problems: string[], path: string) {
  const response = await page.goto(path);
  expect(response?.status(), path).toBeLessThan(400);
  // Not "networkidle": the Turnstile widget on /pedido, /registro and /recuperar keeps talking to Cloudflare.
  await page.waitForLoadState("load");
  await page.waitForTimeout(1_000);
  expect(problems, path).toEqual([]);
}

test("public pages load without CSP violations or uncaught errors", async ({ page }) => {
  const problems = await watchPage(page);
  for (const path of PUBLIC_PAGES) await visit(page, problems, path);
});

test("the order builder hydrates in the production build", async ({ page }) => {
  const problems = await watchPage(page);
  await visit(page, problems, "/pedido");
  await expect(page.getByLabel("Base")).toBeEnabled();
  await page.getByLabel("Base").selectOption({ label: "Arroz" });
  await page.getByLabel("Proteína").selectOption({ label: "Pollo" });
  await expect(page.getByRole("button", { name: "Confirmar · $139" })).toBeEnabled();
  expect(problems).toEqual([]);
});

test("signed-in pages load without CSP violations or uncaught errors", async ({ page, browser }) => {
  const problems = await watchPage(page);
  await signIn(page, CUSTOMER, "/cuenta");
  for (const path of ["/cuenta", "/historial"]) await visit(page, problems, path);

  const kitchen = await browser.newPage();
  const kitchenProblems = await watchPage(kitchen);
  await signIn(kitchen, STAFF, "/kitchen/dashboard");
  await visit(kitchen, kitchenProblems, "/kitchen/dashboard");
  await kitchen.close();
});
