import "server-only";
import type { ResolvedLine } from "@/lib/catalog/pricing";
import { kitchenHours, type WeekHours } from "@/lib/kitchens";
import { checkPickup, pickupOptions, type PickupCheck, type PickupOptions } from "./pickup-window";

const NO_HOURS: WeekHours = [null, null, null, null, null, null, null];

/** One plate per meal and unit; a package counts each of its meals. Matches CartView.mealCount. */
export function countPlates(lines: Pick<ResolvedLine, "quantity" | "meals">[]): number {
  return lines.reduce((sum, line) => sum + line.quantity * line.meals.length, 0);
}

/** The pickup options at this kitchen right now. A kitchen without hours offers nothing. */
export function kitchenPickupOptions(kitchenSlug: string, plates: number, now = new Date()): PickupOptions {
  return pickupOptions(kitchenHours(kitchenSlug) ?? NO_HOURS, plates, now);
}

/** Checks the customer's choice for these lines at this kitchen, as of now. */
export function checkOrderPickup(kitchenSlug: string, lines: Pick<ResolvedLine, "quantity" | "meals">[], choice: string, now = new Date()): PickupCheck {
  return checkPickup(kitchenPickupOptions(kitchenSlug, countPlates(lines), now), choice);
}
