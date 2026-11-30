"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { requireKitchenStaff } from "@/lib/auth/dal";
import { cancelUnpaidOrder, type CancelResult } from "@/lib/orders/cancel";
import { sendOrderNotification } from "@/lib/orders/notify";
import { sendKitchenTicket } from "./dispatch";
import { advanceKitchenOrderStatus, type TransitionResult } from "./transition";
import { KITCHEN_STATUSES, type KitchenStatus } from "./types";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isKitchenStatus(value: string): value is KitchenStatus {
  return (KITCHEN_STATUSES as readonly string[]).includes(value);
}

export async function advanceKitchenOrder(orderId: string, fromStatus: string): Promise<TransitionResult> {
  const user = await requireKitchenStaff("/kitchen/dashboard");
  if (!isKitchenStatus(fromStatus)) return { ok: false, message: "Ese cambio no está permitido." };

  const result = await advanceKitchenOrderStatus(user.kitchenFacilityId, user.id, orderId, fromStatus);
  if (!result.ok) return result;

  if (result.becamePaid) {
    after(() => sendKitchenTicket(orderId));
    after(() => sendOrderNotification(orderId));
  }
  revalidatePath("/kitchen/dashboard");
  revalidatePath("/historial");
  return { ok: true, status: result.status };
}

/** Cancels an unpaid WhatsApp order at the staff member's kitchen. */
export async function cancelKitchenOrder(orderId: string): Promise<CancelResult> {
  const user = await requireKitchenStaff("/kitchen/dashboard");
  if (!UUID_PATTERN.test(orderId)) return { ok: false, message: "Ese cambio no está permitido." };
  const result = await cancelUnpaidOrder(user.kitchenFacilityId, user.id, orderId);
  if (result.ok) {
    revalidatePath("/kitchen/dashboard");
    revalidatePath("/historial");
  }
  return result;
}
