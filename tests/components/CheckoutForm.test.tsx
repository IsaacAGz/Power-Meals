import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CheckoutForm } from "@/components/order/CheckoutForm";
import { resolveLine } from "@/lib/catalog/pricing";
import { emptyCartView, toCartView } from "@/lib/cart/view";
import { kitchenHours } from "@/lib/kitchens";
import { pickupOptions, type PickupOptions } from "@/lib/orders/pickup-window";
import { meal, seedCatalog } from "../fixtures/catalog";

// The real widget loads Cloudflare's script; this one hands over a token when clicked.
vi.mock("@/components/auth/TurnstileField", () => ({
  turnstileSiteKey: () => "test-site-key",
  TurnstileField: ({ onToken }: { onToken: (token: string) => void }) => (
    <button type="button" onClick={() => onToken("pass")}>
      Verificar
    </button>
  ),
}));

const SAVED = { ok: true, saved: true, orderNumber: 57, receiptPath: "/pedido/success?order_ref=abc" };

// Monday 30 November 2026, 12:10 in Tijuana: Otay is open.
const NOW = new Date("2026-11-30T20:10:00Z");
const otayOptions = (plates: number, now = NOW) => pickupOptions(kitchenHours("otay")!, plates, now);

/** Answers /api/pickup-windows with `options` and the order endpoint with `order`. */
function stubFetch(order: Record<string, unknown>, options: PickupOptions = otayOptions(2)) {
  const fetchMock = vi.fn((url: string) =>
    Promise.resolve(Response.json(url.startsWith("/api/pickup-windows") ? options : order)),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const orderCalls = (fetchMock: ReturnType<typeof stubFetch>) =>
  fetchMock.mock.calls.filter(([url]) => url === "/api/orders/whatsapp") as unknown as [string, RequestInit][];

async function fillCustomer(user: ReturnType<typeof userEvent.setup>, { verify = true } = {}) {
  await user.type(screen.getByLabelText("Nombre"), "Mariana López");
  await user.type(screen.getByLabelText("Teléfono"), "664 123 4567");
  await user.selectOptions(screen.getByLabelText("Punto de recolección"), "otay");
  if (verify) await user.click(screen.getByRole("button", { name: "Verificar" }));
}

const points = [
  { slug: "otay", name: "Otay", address: "" },
  { slug: "zona-rio", name: "Zona Río", address: "" },
];

function renderForm(cart = toCartView([resolveLine(seedCatalog(), meal(), 2)!]), signedIn = false) {
  render(
    <CheckoutForm
      cart={cart}
      zones={[]}
      points={points}
      prefill={{ name: "", email: "", phone: "" }}
      openpayEnabled={false}
      signedIn={signedIn}
    />,
  );
  return userEvent.setup();
}

const submit = () => screen.getByRole("button", { name: "Enviar pedido por WhatsApp" });

afterEach(() => vi.unstubAllGlobals());

describe("CheckoutForm", () => {
  it("offers pickup only, with delivery visible and disabled", () => {
    renderForm();
    expect((screen.getByRole("radio", { name: "Entrega a domicilio" }) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole("radio", { name: "Recolección" }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText("La entrega a domicilio no está disponible por ahora.")).toBeTruthy();
  });

  it("shows field errors and sends nothing when the form is incomplete", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const user = renderForm();
    await user.click(screen.getByRole("button", { name: "Verificar" }));
    await user.click(submit());
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByText("Escribe tu nombre.")).toBeTruthy();
    expect(screen.getByText("Elige un punto de recolección.")).toBeTruthy();
  });

  it("refuses an empty cart", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const user = renderForm(emptyCartView());
    await user.click(screen.getByRole("button", { name: "Verificar" }));
    await user.click(submit());
    expect(screen.getByText("Agrega al menos un platillo a tu pedido.")).toBeTruthy();
  });

  it("stores the order, then opens WhatsApp with the written order", async () => {
    const popup = { opener: {}, location: { href: "" }, close: vi.fn() };
    vi.stubGlobal("open", vi.fn().mockReturnValue(popup));
    const fetchMock = stubFetch(SAVED);

    const user = renderForm();
    await fillCustomer(user);
    expect(await screen.findByRole("radio", { name: "Lo antes posible" })).toHaveProperty("checked", true);
    expect(fetchMock).toHaveBeenCalledWith("/api/pickup-windows?punto=otay&platos=2", expect.anything());
    await user.click(submit());

    const [url, init] = orderCalls(fetchMock)[0];
    expect(url).toBe("/api/orders/whatsapp");
    expect(JSON.parse(init.body as string)).toMatchObject({
      nombre: "Mariana López",
      metodo: "recoleccion",
      punto: "otay",
      recoger: "asap",
      turnstileToken: "pass",
    });
    expect(popup.opener).toBeNull();
    const text = decodeURIComponent(new URL(popup.location.href).searchParams.get("text") ?? "");
    expect(popup.location.href).toMatch(/^https:\/\/wa\.me\/16196001137/);
    expect(text).toContain("Punto: Otay\nRecoger: Lo antes posible");
    expect(text).toContain("2 x Pollo + arroz + veggies · Regular");
    expect(text).toMatch(/^Hola Power Meals, quiero hacer el pedido #57\./);

    expect(screen.getByText("Guardamos tu pedido #57.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Ver el estado de tu pedido" }).getAttribute("href")).toBe("/pedido/success?order_ref=abc");
  });

  it("says when the times did not load and tries again on request", async () => {
    let failing = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(failing ? new Response(null, { status: 500 }) : Response.json(otayOptions(2)))),
    );
    const user = renderForm();
    await user.selectOptions(screen.getByLabelText("Punto de recolección"), "otay");
    expect(await screen.findByText("No pudimos cargar los horarios.")).toBeTruthy();
    expect(screen.queryByText(/Revisa tu conexión/)).toBeNull();

    failing = false;
    await user.click(screen.getByRole("button", { name: "Intentar de nuevo" }));
    expect(await screen.findByRole("radio", { name: "Lo antes posible" })).toBeTruthy();
    expect(screen.queryByText("No pudimos cargar los horarios.")).toBeNull();
  });

  it("keeps a guest from sending before Turnstile hands over a token, and asks for a new one after each send", async () => {
    vi.stubGlobal("open", vi.fn().mockReturnValue({ opener: {}, location: { href: "" }, close: vi.fn() }));
    const fetchMock = stubFetch(SAVED);
    const user = renderForm();
    await fillCustomer(user, { verify: false });
    await screen.findByRole("radio", { name: "Lo antes posible" });

    expect(submit()).toHaveProperty("disabled", true);
    await user.click(screen.getByRole("button", { name: "Verificar" }));
    expect(submit()).toHaveProperty("disabled", false);
    await user.click(submit());
    expect(orderCalls(fetchMock)).toHaveLength(1);
    expect(submit()).toHaveProperty("disabled", true);
  });

  it("sends a signed-in order without Turnstile", async () => {
    vi.stubGlobal("open", vi.fn().mockReturnValue({ opener: {}, location: { href: "" }, close: vi.fn() }));
    const fetchMock = stubFetch(SAVED);
    const user = renderForm(undefined, true);
    expect(screen.queryByRole("button", { name: "Verificar" })).toBeNull();
    await fillCustomer(user, { verify: false });
    await screen.findByRole("radio", { name: "Lo antes posible" });
    await user.click(submit());
    expect(JSON.parse(orderCalls(fetchMock)[0][1].body as string)).not.toHaveProperty("turnstileToken");
  });

  it("schedules a day and window and writes it in the message", async () => {
    const popup = { opener: {}, location: { href: "" }, close: vi.fn() };
    vi.stubGlobal("open", vi.fn().mockReturnValue(popup));
    const fetchMock = stubFetch(SAVED);

    const user = renderForm();
    await fillCustomer(user);
    await user.click(await screen.findByRole("radio", { name: "Programar" }));
    // Today's first window is two hours out.
    expect(screen.getByLabelText("Día")).toHaveProperty("value", "2026-11-30");
    expect(screen.getByRole("option", { name: "Hoy, lunes 30 de noviembre" })).toBeTruthy();
    await user.selectOptions(screen.getByLabelText("Día"), "2026-12-01");
    await user.selectOptions(screen.getByLabelText("Horario"), "12:00 – 13:00");
    await user.click(submit());

    expect(JSON.parse(orderCalls(fetchMock)[0][1].body as string).recoger).toBe("2026-12-01T20:00:00.000Z");
    const text = decodeURIComponent(new URL(popup.location.href).searchParams.get("text") ?? "");
    expect(text).toContain("Recoger: martes 1 de diciembre, 12:00 – 13:00");
  });

  it("preselects the first window when ASAP is not allowed, and says why", async () => {
    stubFetch({ ok: true }, otayOptions(8));
    const user = renderForm(toCartView([resolveLine(seedCatalog(), meal(), 8)!]));
    await fillCustomer(user);

    expect(await screen.findByRole("radio", { name: "Lo antes posible" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("radio", { name: "Programar" })).toHaveProperty("checked", true);
    expect(screen.getByText("Los pedidos de más de 6 platillos se programan con 24 horas de anticipación. Elige un horario.")).toBeTruthy();
    expect(screen.getByLabelText("Día")).toHaveProperty("value", "2026-12-01");
    expect(screen.getByLabelText("Horario")).toHaveProperty("value", "2026-12-01T21:00:00.000Z");
  });

  it("sends orders over 30 plates to WhatsApp instead", async () => {
    stubFetch({ ok: true }, otayOptions(31));
    const user = renderForm(toCartView([resolveLine(seedCatalog(), meal(), 20)!, resolveLine(seedCatalog(), meal({ base: "camote" }), 11)!]));
    await fillCustomer(user);

    expect(await screen.findByText(/Para pedidos de más de 30 platillos/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Escríbenos por WhatsApp" })).toBeTruthy();
    expect(screen.queryByRole("radio", { name: "Lo antes posible" })).toBeNull();
  });

  it("closes the blank tab and shows the server's field errors", async () => {
    const popup = { opener: {}, location: { href: "" }, close: vi.fn() };
    vi.stubGlobal("open", vi.fn().mockReturnValue(popup));
    stubFetch({ ok: false, errors: { punto: "Elige un punto disponible.", recoger: "Ese horario ya no está disponible. Elige otro." } });

    const user = renderForm();
    await fillCustomer(user);
    await screen.findByRole("radio", { name: "Lo antes posible" });
    await user.click(submit());

    expect(popup.close).toHaveBeenCalled();
    expect(await screen.findByText("Elige un punto disponible.")).toBeTruthy();
    expect(screen.getByText("Ese horario ya no está disponible. Elige otro.")).toBeTruthy();
  });
});
