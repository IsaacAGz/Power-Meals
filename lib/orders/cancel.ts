import "server-only";
import { and, asc, eq, lte } from "drizzle-orm";
import { getDb, schema, type Database } from "@/lib/db";
import { log } from "@/lib/log";

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** Cancels a locked, unpaid WhatsApp order: the order, its pending payment, and a status event. */
async function cancelLocked(tx: Tx, orderId: string, changedByUserId: string | null) {
  await tx.update(schema.orders).set({ status: "cancelled" }).where(eq(schema.orders.id, orderId));
  await tx
    .update(schema.payments)
    .set({ status: "failed" })
    .where(and(eq(schema.payments.orderId, orderId), eq(schema.payments.status, "pending")));
  await tx.insert(schema.orderStatusEvents).values({
    orderId,
    fromStatus: "ordered_whatsapp",
    toStatus: "cancelled",
    changedByUserId,
  });
}

export type CancelResult = { ok: true } | { ok: false; message: string };

/**
 * Kitchen staff cancel an unpaid WhatsApp order at their kitchen (the customer never paid, or asked to cancel).
 * Paid orders are not cancelled here: that needs a refund, arranged outside the app.
 */
export async function cancelUnpaidOrder(facilityId: string, staffUserId: string, orderId: string): Promise<CancelResult> {
  const result = await getDb().transaction(async (tx): Promise<CancelResult> => {
    const [order] = await tx
      .select({ status: schema.orders.status, kitchenFacilityId: schema.orders.kitchenFacilityId })
      .from(schema.orders)
      .where(eq(schema.orders.id, orderId))
      .for("update");
    if (!order || order.kitchenFacilityId !== facilityId) return { ok: false, message: "Este pedido no está en tu cocina." };
    if (order.status === "cancelled") return { ok: true };
    if (order.status !== "ordered_whatsapp") {
      return { ok: false, message: "Solo se cancelan pedidos sin pagar. Actualiza la lista." };
    }
    await cancelLocked(tx, orderId, staffUserId);
    return { ok: true };
  });
  if (result.ok) log.info("kitchen.order_cancelled", { orderId, facilityId });
  return result;
}

/**
 * Cancels unpaid WhatsApp orders whose payment is past due (orders.payment_due_at), oldest first, `limit` at a
 * time. Their window was already free for others; this takes them off the kitchen board. Run by
 * scripts/expire-orders.ts. Card orders (pending_payment) are left to Openpay's webhook.
 */
export async function expireUnpaidOrders(now = new Date(), limit = 100): Promise<number[]> {
  return getDb().transaction(async (tx) => {
    const due = await tx
      .select({ id: schema.orders.id, orderNumber: schema.orders.orderNumber })
      .from(schema.orders)
      .where(and(eq(schema.orders.status, "ordered_whatsapp"), lte(schema.orders.paymentDueAt, now)))
      .orderBy(asc(schema.orders.paymentDueAt))
      .limit(limit)
      .for("update", { skipLocked: true });
    for (const order of due) await cancelLocked(tx, order.id, null);
    return due.map((order) => order.orderNumber);
  });
}

