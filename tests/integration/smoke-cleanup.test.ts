import { eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getDb, schema } from "@/lib/db";
import { advanceKitchenOrderStatus } from "@/lib/kitchen/transition";
import { cleanSmokeData, smokeDomain } from "@/lib/ops/smoke-cleanup";
import { getRedis } from "@/lib/redis";
import { createUser, signIn } from "../helpers/factory";
import { orderRow, placeWhatsAppOrder } from "../helpers/orders";

const DOMAIN = "smoke.powermeals.test";

async function smokeCustomerWithPaidOrder() {
  const user = await createUser({ email: `run1-cliente@${DOMAIN}` });
  const owner = await signIn(user.id);
  const order = await placeWhatsAppOrder({ owner, email: user.email });
  const staff = await createUser({ email: `cocina@${DOMAIN}`, staffAt: "otay" });
  expect((await advanceKitchenOrderStatus(order.kitchenFacilityId, staff.id, order.id, "ordered_whatsapp")).ok).toBe(true);
  return { user, owner, order, staff };
}

describe("smokeDomain", () => {
  it("accepts only a smoke. subdomain", () => {
    expect(smokeDomain(" @Smoke.PowerMealsTJ.com ")).toBe("smoke.powermealstj.com");
    for (const bad of [undefined, "", "powermealstj.com", "gmail.com", "smoke", "notsmoke.powermealstj.com", "%"]) {
      expect(() => smokeDomain(bad)).toThrow(/Refusing/);
    }
  });
});

describe("cleanSmokeData", () => {
  it("only counts without apply", async () => {
    const { user, order } = await smokeCustomerWithPaidOrder();
    expect(await cleanSmokeData(DOMAIN, { apply: false })).toEqual({ users: 1, orders: 1, sessions: 1 });
    expect(await orderRow(order.id)).toBeDefined();
    expect(await getRedis().exists(`user:sessions:${user.id}`)).toBe(1);
  });

  it("deletes smoke customers, their paid orders with every child row, and their sessions", async () => {
    // First: signing in rotates this test's one cookie jar, which would drop the smoke user's session.
    const real = await placeWhatsAppOrder({ email: "mariana@example.com" });
    const { user, owner, order, staff } = await smokeCustomerWithPaidOrder();

    expect(await cleanSmokeData(DOMAIN, { apply: true })).toEqual({ users: 1, orders: 1, sessions: 1 });

    const db = getDb();
    expect(await orderRow(order.id)).toBeUndefined();
    for (const table of [schema.payments, schema.orderNotifications, schema.kitchenDispatches, schema.orderStatusEvents]) {
      expect(await db.select().from(table).where(eq(table.orderId, order.id))).toEqual([]);
    }
    expect(await db.select().from(schema.users).where(eq(schema.users.id, user.id))).toEqual([]);
    expect(await getRedis().exists(`session:${owner.sessionId}`, `user:sessions:${user.id}`)).toBe(0);

    // Staff on the smoke domain and everyone else's orders stay.
    expect(await db.select().from(schema.users).where(inArray(schema.users.id, [staff.id]))).toHaveLength(1);
    expect(await orderRow(real.id)).toBeDefined();
  });
});
