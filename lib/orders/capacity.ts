import "server-only";
import { sql } from "drizzle-orm";
import type { Database } from "@/lib/db";
import type { WeekHours } from "@/lib/kitchens";
import { PICKUP_RULES, windowAt, type BookedPlates } from "./pickup-window";

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
export type Executor = Database | Tx;

/** How long a customer has to pay, from sending the order. */
export const PAYMENT_MINUTES = 2 * 60;
/** Payment is also due this long before the window starts, so the kitchen knows what to cook. */
export const PAYMENT_BEFORE_WINDOW_MINUTES = 60;

/** The earlier of sent + 2 h and window start − 1 h. */
export function paymentDueAt(sentAt: Date, window: { start: Date } | null | undefined): Date {
  const due = sentAt.getTime() + PAYMENT_MINUTES * 60_000;
  if (!window) return new Date(due);
  return new Date(Math.min(due, window.start.getTime() - PAYMENT_BEFORE_WINDOW_MINUTES * 60_000));
}

/**
 * Serializes order placement at one kitchen until the transaction ends, so two customers cannot both take a
 * window's last plates.
 */
export async function lockKitchen(tx: Tx, facilityId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`kitchen-capacity:${facilityId}`}))`);
}

/**
 * Plates taken at this kitchen, by window start, for windows from the current one on. Counted: paid orders and
 * later kitchen steps, and unpaid orders before their payment is due. An ASAP order counts against the window it
 * was sent in.
 */
export async function bookedPlates(db: Executor, facilityId: string, hours: WeekHours, now: Date): Promise<BookedPlates> {
  // A window lasts an hour, so an ASAP order older than that no longer shares one with anything offered.
  const since = new Date(now.getTime() - PICKUP_RULES.windowMinutes * 60_000);
  const { rows } = await db.execute<{ pickup_window_start: string | null; created_at: string; plates: number }>(sql`
    select o.pickup_window_start, o.created_at, coalesce(sum(li.quantity), 0)::int as plates
    from orders o
    join order_line_items li on li.order_id = o.id and li.kind in ('meal', 'package_slot')
    where o.kitchen_facility_id = ${facilityId}
      and (
        o.status in ('paid', 'confirmed', 'preparing', 'ready', 'completed')
        or (o.status in ('pending_payment', 'ordered_whatsapp') and o.payment_due_at > ${now.toISOString()})
      )
      and (
        o.pickup_window_start >= ${since.toISOString()}
        or (o.pickup_window_start is null and o.created_at >= ${since.toISOString()})
      )
    group by o.id`);

  const booked: BookedPlates = {};
  for (const row of rows) {
    const start = row.pickup_window_start
      ? new Date(row.pickup_window_start).toISOString()
      : windowAt(hours, new Date(row.created_at))?.start;
    if (start) booked[start] = (booked[start] ?? 0) + Number(row.plates);
  }
  return booked;
}
