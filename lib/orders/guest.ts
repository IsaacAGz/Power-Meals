import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { guestOrdersKey } from "@/lib/cart/keys";
import { getDb, schema } from "@/lib/db";
import { log } from "@/lib/log";
import { getRedis } from "@/lib/redis";
import { sessionTtlSeconds } from "@/lib/session";
import { claimWhatsAppOrder } from "./whatsapp";

/** Remembers an order this browser session placed as a guest, for as long as the session lives. */
export async function rememberGuestOrder(sessionId: string, orderId: string) {
  const key = guestOrdersKey(sessionId);
  await getRedis().multi().sadd(key, orderId).expire(key, sessionTtlSeconds()).exec();
}

/**
 * Moves the orders this session placed as a guest onto the account that just signed in. An order sent without an
 * email takes the account's, so its paid-order message goes there. Orders already owned by someone stay as they are.
 */
export async function attachGuestOrders(sessionId: string, userId: string): Promise<number> {
  const redis = getRedis();
  const key = guestOrdersKey(sessionId);
  const orderIds = await redis.smembers(key);
  if (orderIds.length === 0) return 0;

  const [user] = await getDb().select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, userId)).limit(1);
  if (!user) return 0;

  const attached = await getDb()
    .update(schema.orders)
    .set({
      userId,
      customerEmail: sql`case when ${schema.orders.customerEmail} = '' then ${user.email} else ${schema.orders.customerEmail} end`,
    })
    .where(and(inArray(schema.orders.id, orderIds), isNull(schema.orders.userId)))
    .returning({ id: schema.orders.id });
  await redis.del(key);
  if (attached.length > 0) log.info("whatsapp.guest_orders_attached", { userId, orders: attached.length });
  return attached.length;
}

/**
 * Everything a sign-in on this browser picks up from its guest session: orders it placed, and a snapshot left by a
 * release before guest orders were saved on send (removed in phase 5 of docs/plans/pickup-scheduling.md).
 */
export async function claimGuestOrders(sessionId: string, userId: string) {
  await attachGuestOrders(sessionId, userId);
  await claimWhatsAppOrder(sessionId, userId);
}
