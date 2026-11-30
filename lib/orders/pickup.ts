import "server-only";
import type { ResolvedLine } from "@/lib/catalog/pricing";
import { getDb } from "@/lib/db";
import { kitchenHours, type WeekHours } from "@/lib/kitchens";
import { bookedPlates, type Executor } from "./capacity";
import { checkPickup, pickupOptions, type PickupCheck, type PickupOptions } from "./pickup-window";

const NO_HOURS: WeekHours = [null, null, null, null, null, null, null];

export type PickupKitchen = { kitchenSlug: string; kitchenFacilityId: string };

/** One plate per meal and unit; a package counts each of its meals. Matches CartView.mealCount. */
export function countPlates(lines: Pick<ResolvedLine, "quantity" | "meals">[]): number {
  return lines.reduce((sum, line) => sum + line.quantity * line.meals.length, 0);
}

/** The pickup options at this kitchen right now, leaving out windows without room. A kitchen without hours offers nothing. */
export async function kitchenPickupOptions(
  kitchen: PickupKitchen,
  plates: number,
  now = new Date(),
  db: Executor = getDb(),
): Promise<PickupOptions> {
  const hours = kitchenHours(kitchen.kitchenSlug) ?? NO_HOURS;
  return pickupOptions(hours, plates, now, await bookedPlates(db, kitchen.kitchenFacilityId, hours, now));
}

/**
 * Checks the customer's choice for these lines at this kitchen, as of now. Order creation checks again inside its
 * transaction, under the kitchen's lock (lib/orders/create.ts).
 */
export async function checkOrderPickup(
  kitchen: PickupKitchen,
  lines: Pick<ResolvedLine, "quantity" | "meals">[],
  choice: string,
  now = new Date(),
  db: Executor = getDb(),
): Promise<PickupCheck> {
  return checkPickup(await kitchenPickupOptions(kitchen, countPlates(lines), now, db), choice);
}
