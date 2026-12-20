import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getDb, schema } from "@/lib/db";
import { sendKitchenTicket } from "@/lib/kitchen/dispatch";
import { getKitchenBoard, getKitchenTicket } from "@/lib/kitchen/orders";
import { advanceKitchenOrderStatus } from "@/lib/kitchen/transition";
import { cancelUnpaidOrder, expireUnpaidOrders } from "@/lib/orders/cancel";
import { sendOrderNotification } from "@/lib/orders/notify";
import { getPublicReceipt } from "@/lib/orders/public-receipt";
import { KITCHENS_OPEN, pinClock } from "../helpers/clock";
import { createUser, facilityId } from "../helpers/factory";
import { sentEmails } from "../helpers/outbox";
import { orderRow, outboxFor, placeWhatsAppOrder } from "../helpers/orders";

const published: unknown[] = [];
vi.mock("@/lib/sqs", () => ({
  isKitchenQueueConfigured: () => Boolean(process.env.SQS_QUEUE_URL),
  publishKitchenTicket: async (ticket: unknown) => {
    published.push(ticket);
    return `msg-${published.length}`;
  },
}));

afterEach(() => {
  published.length = 0;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function staffAt(slug: string) {
  return createUser({ staffAt: slug, email: `cocina-${slug}@powermeals.test` });
}

describe("advanceKitchenOrderStatus", () => {
  it("marks a WhatsApp order paid once, with one ticket and one message in the same commit", async () => {
    const order = await placeWhatsAppOrder({ punto: "otay" });
    const staff = await staffAt("otay");

    const result = await advanceKitchenOrderStatus(order.kitchenFacilityId, staff.id, order.id, "ordered_whatsapp");
    expect(result).toEqual({ ok: true, status: "paid", becamePaid: true });

    const row = await orderRow(order.id);
    expect(row.status).toBe("paid");
    expect(row.paidAt).toBeInstanceOf(Date);
    const { payments, events, dispatches, notifications } = await outboxFor(order.id);
    expect(payments).toMatchObject([{ status: "succeeded" }]);
    expect(events.at(-1)).toMatchObject({ fromStatus: "ordered_whatsapp", toStatus: "paid", changedByUserId: staff.id });
    // No SQS_QUEUE_URL: stored as skipped so turning the queue on later does not print it.
    expect(dispatches).toMatchObject([{ status: "skipped", lastError: "SQS_QUEUE_URL is not set" }]);
    expect(notifications).toMatchObject([{ channel: "email", destination: "mariana@example.com", status: "pending" }]);
  });

  it("treats a double click as a no-op instead of a second payment", async () => {
    const order = await placeWhatsAppOrder();
    const staff = await staffAt("otay");
    await advanceKitchenOrderStatus(order.kitchenFacilityId, staff.id, order.id, "ordered_whatsapp");
    const again = await advanceKitchenOrderStatus(order.kitchenFacilityId, staff.id, order.id, "ordered_whatsapp");

    expect(again).toEqual({ ok: true, status: "paid", becamePaid: false });
    const { dispatches, notifications, events } = await outboxFor(order.id);
    expect(dispatches).toHaveLength(1);
    expect(notifications).toHaveLength(1);
    expect(events).toHaveLength(2);
  });

  it("refuses an order from another kitchen", async () => {
    const order = await placeWhatsAppOrder({ punto: "otay" });
    const staff = await staffAt("zona-rio");
    const result = await advanceKitchenOrderStatus(await facilityId("zona-rio"), staff.id, order.id, "ordered_whatsapp");
    expect(result).toEqual({ ok: false, message: "Este pedido no está en tu cocina." });
    expect((await orderRow(order.id)).status).toBe("ordered_whatsapp");
  });

  it("refuses a stale step and a malformed id", async () => {
    const order = await placeWhatsAppOrder();
    const staff = await staffAt("otay");
    expect(await advanceKitchenOrderStatus(order.kitchenFacilityId, staff.id, order.id, "preparing")).toMatchObject({ ok: false });
    expect(await advanceKitchenOrderStatus(order.kitchenFacilityId, staff.id, "not-a-uuid", "ordered_whatsapp")).toMatchObject({
      ok: false,
    });
    expect(await advanceKitchenOrderStatus(order.kitchenFacilityId, staff.id, order.id, "completed")).toMatchObject({ ok: false });
  });

  it("walks to completed without sending or printing again", async () => {
    const order = await placeWhatsAppOrder();
    const staff = await staffAt("otay");
    for (const from of ["ordered_whatsapp", "paid", "preparing", "ready"] as const) {
      expect(await advanceKitchenOrderStatus(order.kitchenFacilityId, staff.id, order.id, from)).toMatchObject({ ok: true });
    }
    expect((await orderRow(order.id)).status).toBe("completed");
    const { dispatches, notifications, events } = await outboxFor(order.id);
    expect(dispatches).toHaveLength(1);
    expect(notifications).toHaveLength(1);
    expect(events.map((event) => event.toStatus)).toEqual(["ordered_whatsapp", "paid", "preparing", "ready", "completed"]);
  });

  it("queues and publishes the ticket when SQS is configured", async () => {
    vi.stubEnv("SQS_QUEUE_URL", "https://sqs.test/power-meals-kitchen");
    const order = await placeWhatsAppOrder();
    const staff = await staffAt("otay");
    await advanceKitchenOrderStatus(order.kitchenFacilityId, staff.id, order.id, "ordered_whatsapp");

    expect(await sendKitchenTicket(order.id)).toBe("sent");
    expect(await sendKitchenTicket(order.id)).toBe("not_pending");
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({ orderId: order.id, facilityName: "Otay", paymentMethod: "whatsapp" });
    const { dispatches } = await outboxFor(order.id);
    expect(dispatches).toMatchObject([{ status: "sent", attempts: 1, sqsMessageId: "msg-1" }]);
  });
});

describe("paid-order notification", () => {
  it("emails the receipt link once", async () => {
    const order = await placeWhatsAppOrder();
    const staff = await staffAt("otay");
    await advanceKitchenOrderStatus(order.kitchenFacilityId, staff.id, order.id, "ordered_whatsapp");

    expect(await sendOrderNotification(order.id)).toBe("sent");
    expect(await sendOrderNotification(order.id)).toBe("not_pending");
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0]).toMatchObject({ to: "mariana@example.com", subject: `Pedido #${order.orderNumber} pagado` });
    expect(sentEmails[0].text).toContain(`/pedido/success?order_ref=${order.publicOrderRef}`);
    expect(sentEmails[0].text).toContain("Recoger: Lo antes posible\n");
  });

  it("puts the pickup window in the email", async () => {
    const window = { start: new Date("2026-12-01T20:00:00Z"), end: new Date("2026-12-01T21:00:00Z") };
    const order = await placeWhatsAppOrder({ pickupWindow: window });
    const staff = await staffAt("otay");
    await advanceKitchenOrderStatus(order.kitchenFacilityId, staff.id, order.id, "ordered_whatsapp");

    expect(await sendOrderNotification(order.id)).toBe("sent");
    expect(sentEmails[0].text).toBe(
      `Tu pedido #${order.orderNumber} está pagado.\n\nRecoger: martes 1 de diciembre, 12:00 – 13:00\n\n` +
        `Sigue el estado de tu pedido aquí:\nhttp://localhost:3000/pedido/success?order_ref=${order.publicOrderRef}\n\nPower Meals\n`,
    );
  });

  it("uses WhatsApp when the order has no email, and skips it while WhatsApp is off", async () => {
    const order = await placeWhatsAppOrder({ email: "" });
    const staff = await staffAt("otay");
    await advanceKitchenOrderStatus(order.kitchenFacilityId, staff.id, order.id, "ordered_whatsapp");
    const { notifications } = await outboxFor(order.id);
    expect(notifications).toMatchObject([{ channel: "whatsapp", destination: "664 123 4567", status: "skipped" }]);
    expect(await sendOrderNotification(order.id)).toBe("not_pending");
  });

  it("sends the WhatsApp template when configured and keeps a failed send pending", async () => {
    vi.stubEnv("WHATSAPP_TOKEN", "token");
    vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "123");
    vi.stubEnv("WHATSAPP_TEMPLATE_NAME", "pedido_pagado");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ error: { message: "Meta is down" } }, { status: 500 }))
      .mockResolvedValueOnce(Response.json({ messages: [{ id: "wamid" }] }));
    vi.stubGlobal("fetch", fetchMock);

    const order = await placeWhatsAppOrder({ email: "" });
    const staff = await staffAt("otay");
    await advanceKitchenOrderStatus(order.kitchenFacilityId, staff.id, order.id, "ordered_whatsapp");

    expect(await sendOrderNotification(order.id)).toBe("pending");
    expect((await outboxFor(order.id)).notifications).toMatchObject([{ status: "pending", attempts: 1, lastError: "Meta is down" }]);
    expect(await sendOrderNotification(order.id)).toBe("sent");

    const body = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(body.to).toBe("526641234567");
    expect(body.template.components[0].parameters.map((p: { text: string }) => p.text)).toEqual([
      "Mariana",
      String(order.orderNumber),
      `http://localhost:3000/pedido/success?order_ref=${order.publicOrderRef}`,
    ]);
  });

  it.each([
    ["a window order", { start: new Date("2026-12-01T20:00:00Z"), end: new Date("2026-12-01T21:00:00Z") }, "martes 1 de diciembre, 12:00 – 13:00"],
    ["an ASAP order", undefined, "Lo antes posible"],
  ])("sends the pickup time with pedido_pagado_recoger for %s", async (_label, pickupWindow, pickup) => {
    vi.stubEnv("WHATSAPP_TOKEN", "token");
    vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "123");
    vi.stubEnv("WHATSAPP_TEMPLATE_NAME", "pedido_pagado_recoger");
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ messages: [{ id: "wamid" }] }));
    vi.stubGlobal("fetch", fetchMock);

    const order = await placeWhatsAppOrder({ email: "", pickupWindow });
    const staff = await staffAt("otay");
    await advanceKitchenOrderStatus(order.kitchenFacilityId, staff.id, order.id, "ordered_whatsapp");

    expect(await sendOrderNotification(order.id)).toBe("sent");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.template.name).toBe("pedido_pagado_recoger");
    expect(body.template.components[0].parameters.map((p: { text: string }) => p.text)).toEqual([
      "Mariana",
      String(order.orderNumber),
      pickup,
      `http://localhost:3000/pedido/success?order_ref=${order.publicOrderRef}`,
    ]);
  });
});

describe("getKitchenBoard and getKitchenTicket", () => {
  it("shows only this kitchen's orders, with the phone for staff", async () => {
    const otay = await placeWhatsAppOrder({ punto: "otay" });
    await placeWhatsAppOrder({ punto: "zona-rio" });

    const board = await getKitchenBoard(await facilityId("otay"));
    expect(board.facilityName).toBe("Otay");
    expect(board.orders.map((order) => order.id)).toEqual([otay.id]);
    expect(board.orders[0]).toMatchObject({ customerPhone: "664 123 4567", status: "ordered_whatsapp", place: "Otay" });
    expect(board.counts.ordered_whatsapp).toBe(1);
  });

  it("keeps pending_payment and cancelled orders off the board", async () => {
    const order = await placeWhatsAppOrder();
    await getDb().update(schema.orders).set({ status: "cancelled" }).where(eq(schema.orders.id, order.id));
    expect((await getKitchenBoard(order.kitchenFacilityId)).orders).toEqual([]);
  });

  it("sorts active orders by pickup time, counting an ASAP order from when it was placed", async () => {
    const at = (minutes: number) => new Date(Date.now() + minutes * 60_000);
    const tomorrow = await placeWhatsAppOrder({ pickupWindow: { start: at(24 * 60), end: at(25 * 60) } });
    const asap = await placeWhatsAppOrder();
    const soonWindow = { start: at(30), end: at(90) };
    const soon = await placeWhatsAppOrder({ pickupWindow: soonWindow });

    const board = await getKitchenBoard(asap.kitchenFacilityId);
    expect(board.orders.map((order) => order.id)).toEqual([asap.id, soon.id, tomorrow.id]);
    expect(board.orders[0]).toMatchObject({ pickupStart: null, pickupEnd: null });
    expect(board.orders[1]).toMatchObject({ pickupStart: soonWindow.start.toISOString(), pickupEnd: soonWindow.end.toISOString() });
  });

  it("puts the pickup time on the ticket and the receipt", async () => {
    const window = { start: new Date("2026-12-01T20:00:00Z"), end: new Date("2026-12-01T21:00:00Z") };
    const scheduled = await placeWhatsAppOrder({ pickupWindow: window });
    const asap = await placeWhatsAppOrder();

    expect((await getKitchenTicket(scheduled.id))?.pickup).toBe("mar 1 dic, 12:00 – 13:00");
    expect((await getKitchenTicket(asap.id))?.pickup).toBe("Lo antes posible");
    expect((await getPublicReceipt(scheduled.publicOrderRef))?.fulfillment.pickup).toBe("martes 1 de diciembre, 12:00 – 13:00");
    expect((await getPublicReceipt(asap.publicOrderRef))?.fulfillment.pickup).toBe("Lo antes posible");
  });

  it("builds the printed ticket with each line's grams and salsa", async () => {
    const order = await placeWhatsAppOrder();
    const ticket = await getKitchenTicket(order.id);
    expect(ticket).toMatchObject({ orderId: order.id, orderNumber: order.orderNumber, totalCents: 2 * 13_900, place: "Otay" });
    expect(ticket?.lines[0]).toMatchObject({ quantity: 2, name: "Pollo + arroz + veggies · Regular" });
    expect(ticket?.lines[0].detail).toMatch(/130 g/);
    expect(ticket?.lines[0].detail).toMatch(/Salsa roja/i);
  });
});

describe("unpaid WhatsApp orders", () => {
  it("are cancelled by their own kitchen's staff only, and only while unpaid", async () => {
    const order = await placeWhatsAppOrder({ punto: "otay" });
    const paid = await placeWhatsAppOrder({ punto: "otay" });
    const otay = await staffAt("otay");
    const other = await staffAt("zona-rio");
    const otayId = await facilityId("otay");
    await advanceKitchenOrderStatus(otayId, otay.id, paid.id, "ordered_whatsapp");

    expect(await cancelUnpaidOrder(await facilityId("zona-rio"), other.id, order.id)).toEqual({
      ok: false,
      message: "Este pedido no está en tu cocina.",
    });
    expect(await cancelUnpaidOrder(otayId, otay.id, paid.id)).toEqual({
      ok: false,
      message: "Solo se cancelan pedidos sin pagar. Actualiza la lista.",
    });
    expect(await cancelUnpaidOrder(otayId, otay.id, order.id)).toEqual({ ok: true });
    expect(await cancelUnpaidOrder(otayId, otay.id, order.id)).toEqual({ ok: true }); // a second click

    expect((await orderRow(order.id)).status).toBe("cancelled");
    const { payments, events } = await outboxFor(order.id);
    expect(payments).toMatchObject([{ status: "failed" }]);
    expect(events.filter((event) => event.toStatus === "cancelled")).toMatchObject([
      { fromStatus: "ordered_whatsapp", changedByUserId: otay.id },
    ]);
    expect((await getKitchenBoard(otayId)).orders.map((row) => row.id)).toEqual([paid.id]);
    expect(await getPublicReceipt((await orderRow(order.id)).publicOrderRef)).toMatchObject({
      status: "failed",
      origin: "whatsapp",
    });
  });

  it("are cancelled by the expiry job once their payment is due, and show the deadline until then", async () => {
    pinClock();
    const asap = await placeWhatsAppOrder();
    const window = { start: new Date("2026-11-30T23:00:00Z"), end: new Date("2026-12-01T00:00:00Z") }; // 15:00
    const scheduled = await placeWhatsAppOrder({ pickupWindow: window });
    const paid = await placeWhatsAppOrder();
    const otayId = await facilityId("otay");
    await advanceKitchenOrderStatus(otayId, (await staffAt("otay")).id, paid.id, "ordered_whatsapp");

    const board = await getKitchenBoard(otayId);
    const due = Object.fromEntries(board.orders.map((row) => [row.id, row.paymentDueAt]));
    expect(due).toEqual({
      [asap.id]: "2026-11-30T22:10:00.000Z",
      [scheduled.id]: "2026-11-30T22:00:00.000Z",
      [paid.id]: null,
    });

    expect(await expireUnpaidOrders(new Date(KITCHENS_OPEN.getTime() + 60 * 60_000))).toEqual([]);
    expect(await expireUnpaidOrders(new Date("2026-11-30T22:05:00Z"))).toEqual([scheduled.orderNumber]);
    expect(await expireUnpaidOrders(new Date("2026-11-30T22:10:00Z"))).toEqual([asap.orderNumber]);

    expect((await orderRow(scheduled.id)).status).toBe("cancelled");
    expect((await orderRow(asap.id)).status).toBe("cancelled");
    expect((await orderRow(paid.id)).status).toBe("paid");
    const { events } = await outboxFor(asap.id);
    expect(events.find((event) => event.toStatus === "cancelled")).toMatchObject({ changedByUserId: null });
  });
});
