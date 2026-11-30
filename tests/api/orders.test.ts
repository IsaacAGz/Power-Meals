import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it } from "vitest";
import { GET as getCart, POST as addCart, PUT as setCart } from "@/app/api/cart/route";
import { POST as checkout } from "@/app/api/checkout/route";
import { GET as kitchenOrders } from "@/app/api/kitchen/orders/route";
import { GET as publicStatus } from "@/app/api/orders/public-status/route";
import { POST as whatsAppOrder } from "@/app/api/orders/whatsapp/route";
import { GET as pickupWindows } from "@/app/api/pickup-windows/route";
import type { CartView } from "@/lib/cart/view";
import { getPricedCart } from "@/lib/cart";
import { guestOrdersKey, whatsAppOrderKey } from "@/lib/cart/keys";
import { getDb, schema } from "@/lib/db";
import type { KitchenBoard } from "@/lib/kitchen/types";
import { kitchenHours } from "@/lib/kitchens";
import { cancelUnpaidOrder } from "@/lib/orders/cancel";
import { readCheckoutInput } from "@/lib/orders/checkout-input";
import { createWhatsAppOrder, PickupUnavailableError } from "@/lib/orders/create";
import { resolveFulfillment } from "@/lib/orders/fulfillment";
import { pickupDayKey, pickupOptions, type PickupOptions, type PickupWindow } from "@/lib/orders/pickup-window";
import { getRedis } from "@/lib/redis";
import { meal } from "../fixtures/catalog";
import { KITCHENS_OPEN, pinClock } from "../helpers/clock";
import { sessionCookie } from "../helpers/cookies";
import { addToCart, createUser, facilityId, guest, json, pickupBody, post, signIn } from "../helpers/factory";
import { placeWhatsAppOrder } from "../helpers/orders";

describe("/api/cart", () => {
  it("adds, sets, and reads a guest cart with server prices", async () => {
    const added = await json<CartView>(await addCart(post("/api/cart", { item: meal(), quantity: 2 })));
    expect(added).toMatchObject({ totalCents: 2 * 13_900, mealCount: 2 });
    expect(sessionCookie()).toBeDefined();

    const set = await setCart(new Request(post("/api/cart", { item: meal(), quantity: 5 }), { method: "PUT" }));
    expect((await json<CartView>(set)).lines[0].quantity).toBe(5);
    expect((await json<CartView>(await getCart())).totalCents).toBe(5 * 13_900);
  });

  it("rejects a malformed item, an unsold combination, and a cross-site request", async () => {
    expect((await addCart(post("/api/cart", { item: { kind: "dish" }, quantity: 1 }))).status).toBe(400);
    const unsold = await addCart(post("/api/cart", { item: meal({ base: "ensalada", style: "double_carb" }), quantity: 1 }));
    expect(unsold.status).toBe(400);
    expect(await json(unsold)).toEqual({ message: "Esta combinación no está disponible." });
    expect((await addCart(post("/api/cart", { item: meal(), quantity: 1 }, { origin: "https://evil.com" }))).status).toBe(403);
  });
});

describe("POST /api/orders/whatsapp", () => {
  // ASAP is only allowed while the kitchen is open.
  beforeEach(() => pinClock());

  it("saves a signed-in order as ordered_whatsapp", async () => {
    const user = await createUser();
    const owner = await signIn(user.id);
    await addToCart(owner, meal(), 1);

    const response = await whatsAppOrder(post("/api/orders/whatsapp", pickupBody({ punto: "zona-rio" })));
    const saved = await json(response);
    expect(saved).toEqual({ ok: true, saved: true, orderNumber: expect.any(Number), receiptPath: expect.stringMatching(/^\/pedido\/success\?order_ref=/) });
    const orders = await getDb().select().from(schema.orders).where(eq(schema.orders.userId, user.id));
    expect(orders).toMatchObject([{ status: "ordered_whatsapp", customerEmail: user.email, totalCents: 13_900 }]);
  });

  it("saves a guest order after Turnstile, clears the guest cart, and remembers the order on the session", async () => {
    const visitor = await guest();
    await addToCart(visitor, meal(), 1);
    const response = await whatsAppOrder(post("/api/orders/whatsapp", pickupBody({ turnstileToken: "pass" })));
    const saved = await json<{ orderNumber: number; receiptPath: string }>(response);
    expect(saved).toMatchObject({ ok: true, saved: true });

    const [order] = await getDb().select().from(schema.orders);
    expect(order).toMatchObject({ orderNumber: saved.orderNumber, userId: null, customerEmail: "", status: "ordered_whatsapp", paidAt: null });
    expect(saved.receiptPath).toBe(`/pedido/success?order_ref=${order.publicOrderRef}`);
    expect(await getPricedCart(visitor)).toEqual([]);
    expect(await getRedis().smembers(guestOrdersKey(visitor.sessionId))).toEqual([order.id]);
    expect(await getRedis().exists(whatsAppOrderKey(visitor.sessionId))).toBe(0);
  });

  it("stores nothing for a guest without a passing Turnstile token", async () => {
    const visitor = await guest();
    await addToCart(visitor, meal(), 1);
    for (const body of [pickupBody(), pickupBody({ turnstileToken: "fail" })]) {
      const response = await whatsAppOrder(post("/api/orders/whatsapp", body));
      expect(response.status).toBe(400);
      expect(await json(response)).toEqual({ ok: false, message: "Confirma que no eres un robot e intenta de nuevo." });
    }
    expect(await getDb().select().from(schema.orders)).toEqual([]);
    expect(await getPricedCart(visitor)).toHaveLength(1);
  });

  it("allows 3 guest orders an hour per IP and per phone", async () => {
    const visitor = await guest();
    const send = async (ip: string, telefono: string) => {
      await addToCart(visitor, meal(), 1);
      const response = await whatsAppOrder(
        post("/api/orders/whatsapp", pickupBody({ turnstileToken: "pass", telefono }), { "x-real-ip": ip }),
      );
      return response.status;
    };

    for (let i = 0; i < 3; i += 1) expect(await send("10.0.0.1", `664 000 000${i}`)).toBe(200);
    expect(await send("10.0.0.1", "664 000 0009")).toBe(429); // same IP
    for (let i = 0; i < 2; i += 1) expect(await send(`10.0.1.${i}`, "664 111 2222")).toBe(200);
    expect(await send("10.0.2.1", "664-111-2222")).toBe(200);
    expect(await send("10.0.3.1", "(664) 111 2222")).toBe(429); // same phone, written differently
    expect(await getDb().select().from(schema.orders)).toHaveLength(6);
  });

  it("does not ask a signed-in customer for Turnstile or count toward the guest limits", async () => {
    const owner = await signIn((await createUser()).id);
    for (let i = 0; i < 4; i += 1) {
      await addToCart(owner, meal(), 1);
      expect((await whatsAppOrder(post("/api/orders/whatsapp", pickupBody()))).status).toBe(200);
    }
  });

  it("rejects delivery, an empty cart, and an unknown pickup point", async () => {
    const owner = await signIn((await createUser()).id);
    expect((await whatsAppOrder(post("/api/orders/whatsapp", pickupBody()))).status).toBe(400);

    await addToCart(owner, meal(), 1);
    const delivery = await whatsAppOrder(post("/api/orders/whatsapp", pickupBody({ metodo: "entrega", zona: "otay", direccion: "Calle 1" })));
    expect(delivery.status).toBe(400);
    expect((await whatsAppOrder(post("/api/orders/whatsapp", pickupBody({ punto: "playas" })))).status).toBe(400);
    expect(await getDb().select().from(schema.orders)).toEqual([]);
  });
});

describe("pickup windows", () => {
  beforeEach(() => pinClock());

  const otay = (plates: number, now = KITCHENS_OPEN) => pickupOptions(kitchenHours("otay")!, plates, now);
  const ordersOf = (userId: string) => getDb().select().from(schema.orders).where(eq(schema.orders.userId, userId));

  it("lists the choices for a point and plate count", async () => {
    const response = await pickupWindows(new NextRequest("http://localhost:3000/api/pickup-windows?punto=otay&platos=2"));
    expect(response.headers.get("cache-control")).toBe("no-store");
    const options = await json<PickupOptions>(response);
    expect(options).toEqual(otay(2));
    expect(options).toMatchObject({ asap: true, today: "2026-11-30" });

    expect((await pickupWindows(new NextRequest("http://localhost:3000/api/pickup-windows?punto=playas&platos=2"))).status).toBe(404);
    expect((await pickupWindows(new NextRequest("http://localhost:3000/api/pickup-windows?punto=otay&platos=0"))).status).toBe(400);
  });

  it("stores the chosen window on a signed-in order", async () => {
    const user = await createUser();
    await addToCart(await signIn(user.id), meal(), 2);
    const window = otay(2).windows[2];

    const response = await whatsAppOrder(post("/api/orders/whatsapp", pickupBody({ recoger: window.start })));
    expect(await json(response)).toMatchObject({ ok: true, saved: true });
    expect(await ordersOf(user.id)).toMatchObject([{ pickupWindowStart: new Date(window.start), pickupWindowEnd: new Date(window.end) }]);
  });

  it("stores an ASAP order without a window, also when no choice is posted", async () => {
    const user = await createUser();
    await addToCart(await signIn(user.id), meal(), 1);
    expect((await whatsAppOrder(post("/api/orders/whatsapp", pickupBody()))).status).toBe(200);
    expect(await ordersOf(user.id)).toMatchObject([{ pickupWindowStart: null, pickupWindowEnd: null }]);
  });

  it("rejects a choice the server would not offer, and stores nothing", async () => {
    const user = await createUser();
    const owner = await signIn(user.id);
    await addToCart(owner, meal(), 2);
    const rejected = async (body: Record<string, unknown>) => {
      const response = await whatsAppOrder(post("/api/orders/whatsapp", pickupBody(body)));
      expect(response.status).toBe(400);
      return ((await json(response)).errors as Record<string, string>).recoger;
    };

    // 13:00 today is less than two hours away; 11:30 is not a window start; Sunday Otay is closed.
    for (const recoger of ["2026-11-30T21:00:00.000Z", "2026-12-01T19:30:00.000Z", "2026-12-06T20:00:00.000Z"]) {
      expect(await rejected({ recoger })).toBe("Ese horario ya no está disponible. Elige otro.");
    }
    expect(await rejected({ recoger: "mañana" })).toBe("Elige cuándo recoges.");

    pinClock(new Date("2026-12-01T06:00:00Z")); // Monday 22:00 in Tijuana
    expect(await rejected({ recoger: "asap" })).toBe("La cocina está cerrada en este momento. Elige un horario.");

    pinClock();
    await addToCart(owner, meal(), 5); // 7 plates
    expect(await rejected({ recoger: "asap" })).toMatch(/24 horas/);
    expect(await ordersOf(user.id)).toEqual([]);
  });

  it("stores a guest's window", async () => {
    const visitor = await guest();
    await addToCart(visitor, meal(), 2);
    const window = otay(2).windows[0];
    const response = await whatsAppOrder(post("/api/orders/whatsapp", pickupBody({ recoger: window.start, turnstileToken: "pass" })));
    expect(response.status).toBe(200);
    expect(await getDb().select().from(schema.orders)).toMatchObject([
      { userId: null, pickupWindowStart: new Date(window.start), pickupWindowEnd: new Date(window.end) },
    ]);
  });
});

describe("window capacity (30 plates per kitchen and window)", () => {
  beforeEach(() => pinClock());

  const optionsFor = async (platos: number) =>
    json<PickupOptions>(await pickupWindows(new NextRequest(`http://localhost:3000/api/pickup-windows?punto=otay&platos=${platos}`)));
  const starts = (options: PickupOptions) => options.windows.map((window) => window.start);

  /** Orders at Otay in `window` (null: ASAP), placed without the capacity check, 20 plates at most each. */
  async function book(plates: number, window: PickupWindow | null) {
    const orders = [];
    for (let left = plates; left > 0; left -= 20) {
      const pickupWindow = window && { start: new Date(window.start), end: new Date(window.end) };
      orders.push(await placeWhatsAppOrder({ plates: Math.min(20, left), pickupWindow }));
    }
    return orders;
  }

  it("hides a full window, refuses an order for it, and frees it when an order is cancelled", async () => {
    const window = (await optionsFor(1)).windows[0];
    const [, nine] = await book(29, window);
    expect(starts(await optionsFor(1))).toContain(window.start);
    expect(starts(await optionsFor(2))).not.toContain(window.start);

    const user = await createUser();
    await addToCart(await signIn(user.id), meal(), 2);
    const refused = await whatsAppOrder(post("/api/orders/whatsapp", pickupBody({ recoger: window.start })));
    expect(refused.status).toBe(400);
    expect(await json(refused)).toEqual({ ok: false, errors: { recoger: "Ese horario ya no está disponible. Elige otro." } });

    const staff = await createUser({ staffAt: "otay", email: "cocina@powermeals.test" });
    expect(await cancelUnpaidOrder(await facilityId("otay"), staff.id, nine.id)).toEqual({ ok: true });
    expect(starts(await optionsFor(6))).toContain(window.start);
    expect((await whatsAppOrder(post("/api/orders/whatsapp", pickupBody({ recoger: window.start })))).status).toBe(200);
  });

  it("stops counting an unpaid order once its payment is due, but keeps counting paid ones", async () => {
    const tomorrow = (await optionsFor(1)).windows.find((window) => pickupDayKey(window.start) === "2026-12-01")!;
    const paid = await book(25, tomorrow);
    const [unpaid] = await book(5, tomorrow);
    for (const order of paid) {
      await getDb().update(schema.orders).set({ status: "paid", paidAt: new Date() }).where(eq(schema.orders.id, order.id));
    }
    expect(await getDb().select({ due: schema.orders.paymentDueAt }).from(schema.orders).where(eq(schema.orders.id, unpaid.id))).toEqual([
      { due: new Date(KITCHENS_OPEN.getTime() + 2 * 60 * 60_000) },
    ]);
    expect(starts(await optionsFor(1))).not.toContain(tomorrow.start);

    pinClock(new Date(KITCHENS_OPEN.getTime() + 2 * 60 * 60_000 + 60_000));
    expect(starts(await optionsFor(5))).toContain(tomorrow.start);
    expect(starts(await optionsFor(6))).not.toContain(tomorrow.start);
  });

  it("counts ASAP orders against the window they were sent in", async () => {
    await book(29, null);
    expect(await optionsFor(1)).toMatchObject({ asap: true, asapFull: false });
    expect(await optionsFor(2)).toMatchObject({ asap: false, asapFull: true });

    const user = await createUser();
    await addToCart(await signIn(user.id), meal(), 2);
    const refused = await whatsAppOrder(post("/api/orders/whatsapp", pickupBody({ recoger: "asap" })));
    expect(await json(refused)).toEqual({
      ok: false,
      errors: { recoger: "La cocina tiene muchos pedidos en esta hora. Elige un horario." },
    });

    // An hour later the next window has started and is empty.
    pinClock(new Date(KITCHENS_OPEN.getTime() + 60 * 60_000));
    expect(await optionsFor(2)).toMatchObject({ asap: true });
  });

  it("gives a window's last plates to one of two orders placed at the same moment", async () => {
    const window = (await optionsFor(1)).windows[0];
    await book(26, window);

    const target = (await resolveFulfillment(readCheckoutInput(pickupBody())))!;
    const place = async () => {
      const owner = await signIn((await createUser()).id);
      await addToCart(owner, meal(), 3);
      const lines = await getPricedCart(owner);
      return createWhatsAppOrder({
        userId: owner.userId,
        customer: { name: "Mariana", email: "", phone: "6641234567" },
        fulfillment: target.fulfillment,
        kitchenFacilityId: target.kitchenFacilityId,
        notes: null,
        lines,
        pickup: { choice: window.start, kitchenSlug: "otay" },
      });
    };
    const results = await Promise.allSettled([place(), place()]);
    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    const rejected = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
    expect(rejected.reason).toBeInstanceOf(PickupUnavailableError);
  });
});

describe("POST /api/checkout", () => {
  it("is unavailable while Openpay is off", async () => {
    const owner = await signIn((await createUser()).id);
    await addToCart(owner, meal(), 1);
    const response = await checkout(post("/api/checkout", pickupBody({ correo: "a@b.mx" })));
    expect(response.status).toBe(503);
    expect(await getDb().select().from(schema.orders)).toEqual([]);
  });
});

describe("GET /api/orders/public-status", () => {
  const statusRequest = (ref: string) =>
    new NextRequest(`http://localhost:3000/api/orders/public-status?order_ref=${encodeURIComponent(ref)}`, {
      headers: { "x-real-ip": "10.0.0.2" },
    });

  it("returns the public status without customer details", async () => {
    const order = await placeWhatsAppOrder();
    const response = await publicStatus(statusRequest(order.publicOrderRef));
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await json(response)).toEqual({ status: "whatsapp", origin: "whatsapp", paidAt: null });
  });

  it("answers 404 for a malformed or unknown ref", async () => {
    expect((await publicStatus(statusRequest("short"))).status).toBe(404);
    expect((await publicStatus(statusRequest("a".repeat(43)))).status).toBe(404);
  });
});

describe("GET /api/kitchen/orders", () => {
  it("redirects anonymous visitors to sign in", async () => {
    await expect(kitchenOrders()).rejects.toMatchObject({ digest: expect.stringContaining("NEXT_REDIRECT") });
  });

  it("is not found for customers", async () => {
    await signIn((await createUser()).id);
    await expect(kitchenOrders()).rejects.toMatchObject({ digest: expect.stringContaining("NEXT_HTTP_ERROR_FALLBACK;404") });
  });

  it("returns only the staff member's kitchen", async () => {
    const otay = await placeWhatsAppOrder({ punto: "otay" });
    await placeWhatsAppOrder({ punto: "plaza-monarca" });
    await signIn((await createUser({ staffAt: "otay", email: "cocina@powermeals.test" })).id);

    const response = await kitchenOrders();
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const board = await json<KitchenBoard>(response);
    expect(board.facilityName).toBe("Otay");
    expect(board.orders.map((order) => order.id)).toEqual([otay.id]);
  });
});
