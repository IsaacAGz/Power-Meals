import "server-only";

import { getPool } from "@/lib/db";
import { getRedis } from "@/lib/redis";

export type SmokeCleanup = { users: number; orders: number; sessions: number };

/**
 * Smoke-test accounts live on their own email subdomain (smoke.powermealstj.com), so a real customer can never
 * match. The domain must start with "smoke." to keep a typo from naming the real one.
 */
export function smokeDomain(domain: string | undefined): string {
  const value = (domain ?? "").trim().toLowerCase().replace(/^@/, "");
  if (!/^smoke\.[a-z0-9.-]+\.[a-z]{2,}$/.test(value)) {
    throw new Error(`Refusing to clean "${domain ?? ""}": the domain must look like smoke.example.com`);
  }
  return value;
}

/**
 * Deletes the users on `domain` and every order placed with that email or by those users (lines, status events,
 * outbox rows and payments go with them), then their Redis sessions. With apply false it only counts.
 */
export async function cleanSmokeData(domain: string, { apply }: { apply: boolean }): Promise<SmokeCleanup> {
  const pattern = `%@${smokeDomain(domain).replace(/[\\%_]/g, "\\$&")}`;
  const client = await getPool().connect();
  try {
    await client.query("begin");
    const users = await client.query<{ id: string }>(
      "select id from users where lower(email) like $1 and role = 'customer'",
      [pattern],
    );
    const userIds = users.rows.map((row) => row.id);
    const orders = await client.query<{ id: string }>(
      "select id from orders where lower(customer_email) like $1 or user_id = any($2::uuid[])",
      [pattern, userIds],
    );
    const orderIds = orders.rows.map((row) => row.id);

    if (apply) {
      // payments and openpay_webhook_events do not cascade from orders; the rest do.
      await client.query("delete from openpay_webhook_events where order_id = any($1::uuid[])", [orderIds]);
      await client.query("delete from payments where order_id = any($1::uuid[])", [orderIds]);
      await client.query("delete from orders where id = any($1::uuid[])", [orderIds]);
      await client.query("delete from users where id = any($1::uuid[])", [userIds]);
    }
    await client.query(apply ? "commit" : "rollback");

    let sessions = 0;
    const redis = getRedis();
    for (const userId of userIds) {
      const sessionIds = await redis.smembers(`user:sessions:${userId}`);
      sessions += sessionIds.length;
      if (apply) await redis.del(`user:sessions:${userId}`, ...sessionIds.map((id) => `session:${id}`));
    }
    return { users: userIds.length, orders: orderIds.length, sessions };
  } catch (error) {
    await client.query("rollback").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
