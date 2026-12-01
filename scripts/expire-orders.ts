import { log } from "../lib/log";
import { expireUnpaidOrders } from "../lib/orders/cancel";
import { runJob } from "./run-job";

/**
 * Run by deploy/systemd/power-meals-expire.timer: cancels unpaid WhatsApp orders whose payment is past due, so they
 * leave the kitchen board. Their window stopped counting toward capacity at the same moment.
 */
void runJob("orders.expire", process.env.HEARTBEAT_EXPIRE_URL, async () => {
  const cancelled = await expireUnpaidOrders();
  if (cancelled.length > 0) log.info("orders.expired", { count: cancelled.length, orderNumbers: cancelled });
  return { ok: true, summary: { cancelled: cancelled.length } };
});
